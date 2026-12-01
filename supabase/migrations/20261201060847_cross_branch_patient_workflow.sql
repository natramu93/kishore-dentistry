-- A chart stays with its registered center. Only explicitly authorized creation
-- workflows may deposit a new financial or clinical record at a different center.
set local lock_timeout = '5s';
set local statement_timeout = '45s';

create function crm.assert_shared_patient_staff(p_actor uuid, p_lead_id uuid)
returns void language plpgsql stable security invoker set search_path = '' as $function$
begin
  if not exists (
    select 1 from crm.profiles p
    where p.id = p_actor and p.is_active
      and (p.role = 'admin' or (p.role in ('operations','front_office','clinical_head')
        and exists (select 1 from crm.user_branches ub where ub.user_id = p.id)))
  ) then raise exception 'Patient history access required' using errcode = '42501'; end if;
  if not exists (select 1 from crm.leads l where l.id = p_lead_id and l.deleted_at is null) then
    raise exception 'Patient not found' using errcode = 'P0002';
  end if;
end
$function$;

create function crm.assert_cross_branch_creation(p_actor uuid, p_lead_id uuid, p_branch_id uuid)
returns void language plpgsql stable security invoker set search_path = '' as $function$
begin
  perform crm.assert_shared_patient_staff(p_actor,p_lead_id);
  if not exists (select 1 from crm.branches b where b.id = p_branch_id and b.is_active)
    or exists (select 1 from crm.leads l where l.id = p_lead_id and l.branch_id = p_branch_id) then
    raise exception 'Choose the active branch providing this service' using errcode = '22023';
  end if;
  if not exists (select 1 from crm.profiles p where p.id = p_actor and p.role = 'admin')
    and not exists (select 1 from crm.user_branches ub where ub.user_id = p_actor and ub.branch_id = p_branch_id) then
    raise exception 'You cannot create records for the selected branch' using errcode = '42501';
  end if;
end
$function$;
revoke all on function crm.assert_shared_patient_staff(uuid,uuid), crm.assert_cross_branch_creation(uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function crm.assert_shared_patient_staff(uuid,uuid), crm.assert_cross_branch_creation(uuid,uuid,uuid) to service_role;

create or replace function crm.copy_branch_from_lead() returns trigger
language plpgsql set search_path = '' as $function$
declare v_home_branch uuid; v_deleted_at timestamptz;
begin
  select l.branch_id,l.deleted_at into v_home_branch,v_deleted_at from crm.leads l where l.id = new.lead_id;
  if not found then raise exception 'Patient not found' using errcode = '23503'; end if;
  if v_deleted_at is not null and tg_table_name <> 'lead_activity' then
    raise exception 'Patient is archived' using errcode = '55000';
  end if;
  if tg_table_name = 'invoices' and new.branch_id::text = current_setting('crm.cross_branch_invoice_center',true) then
    return new;
  end if;
  if tg_table_name = 'treatments' and new.branch_id::text = current_setting('crm.cross_branch_visit_center',true) then
    return new;
  end if;
  new.branch_id := v_home_branch;
  return new;
end
$function$;

-- Patch only the parent/center guards; the existing integrity triggers still
-- check appointment, doctor, treatment, and invoice relationships.
do $migration$
declare v_func regprocedure; v_source text; v_anchor text; v_flag text;
begin
  for v_func,v_anchor,v_flag in
    select * from (values
      ('crm.validate_invoice_integrity()'::regprocedure,'if new.branch_id is distinct from v_lead_branch then','crm.cross_branch_invoice_center'),
      ('crm.validate_treatment_integrity()'::regprocedure,'if new.branch_id is distinct from v_lead_branch then','crm.cross_branch_visit_center'),
      ('crm.enforce_medical_history_scope()'::regprocedure,'or v_lead.branch_id is distinct from new.branch_id then','crm.cross_branch_visit_center')
    ) as patches(function_id,anchor,flag)
  loop
    v_source := pg_get_functiondef(v_func);
    if cardinality(string_to_array(v_source,v_anchor)) <> 2 then raise exception 'Unexpected center guard: %',v_func; end if;
    if v_func = 'crm.enforce_medical_history_scope()'::regprocedure then
      execute replace(v_source,v_anchor,format('or (v_lead.branch_id is distinct from new.branch_id and new.branch_id::text is distinct from current_setting(%L,true)) then',v_flag));
    else
      execute replace(v_source,v_anchor,format('if new.branch_id is distinct from v_lead_branch and new.branch_id::text is distinct from current_setting(%L,true) then',v_flag));
    end if;
  end loop;
end
$migration$;

create function crm.create_cross_branch_invoice(
  p_lead_id uuid, p_branch_id uuid, p_actor uuid, p_invoice_date date,
  p_consulting_doctor_name text, p_referring_doctor_name text,
  p_tax_rate numeric, p_discount_amount numeric, p_discount_given_by text,
  p_mention text, p_notes text, p_items jsonb
) returns crm.invoices language plpgsql security invoker set search_path='' as $function$
declare v_invoice crm.invoices%rowtype; v_subtotal numeric; v_tax numeric;
begin
  perform crm.assert_cross_branch_creation(p_actor,p_lead_id,p_branch_id);
  perform 1 from crm.leads l where l.id = p_lead_id and l.deleted_at is null for share;
  if not found then raise exception 'Patient not found' using errcode = 'P0002'; end if;
  if p_invoice_date is null or p_invoice_date not between date '0001-01-01' and date '9999-12-31'
     or char_length(coalesce(p_consulting_doctor_name,'')) > 200
     or char_length(coalesce(p_referring_doctor_name,'')) > 200
     or p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 or p_tax_rate <> round(p_tax_rate,2)
     or p_discount_amount is null or p_discount_amount < 0 or p_discount_amount <> round(p_discount_amount,2)
     or char_length(coalesce(p_discount_given_by,'')) > 200 or char_length(coalesce(p_mention,'')) > 1000
     or char_length(coalesce(p_notes,'')) > 4000 then
    raise exception 'Invoice details are invalid' using errcode='22023';
  end if;
  v_subtotal := crm.coded_invoice_items_subtotal(p_items);
  if p_discount_amount > v_subtotal then raise exception 'Discount cannot exceed subtotal' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(p_items) e
    where e->>'treatment_id' is not null or e->>'treatment_type_id' is null) then
    raise exception 'Use treatments from the billing branch catalog only' using errcode='22023';
  end if;
  v_tax := round((v_subtotal-p_discount_amount)*p_tax_rate/100,2);
  perform set_config('crm.cross_branch_invoice_center',p_branch_id::text,true);
  insert into crm.invoices(invoice_number,lead_id,branch_id,status,subtotal,tax_rate,tax_amount,total,
    discount_amount,discount_given_by,mention,notes,created_by,code_enforced,invoice_date,consulting_doctor_name,referring_doctor_name)
  values(crm.next_invoice_number(p_branch_id),p_lead_id,p_branch_id,'draft',v_subtotal,p_tax_rate,v_tax,v_subtotal-p_discount_amount+v_tax,
    p_discount_amount,nullif(btrim(p_discount_given_by),''),nullif(btrim(p_mention),''),nullif(btrim(p_notes),''),
    p_actor,true,p_invoice_date,nullif(btrim(p_consulting_doctor_name),''),nullif(btrim(p_referring_doctor_name),''))
  returning * into v_invoice;
  perform set_config('crm.cross_branch_invoice_center','',true);
  perform crm.insert_invoice_lines(v_invoice.id,p_items,true);
  perform crm.assert_coded_invoice_ready(v_invoice.id);
  insert into crm.lead_activity(lead_id,actor_id,type,detail) values(p_lead_id,p_actor,'invoice',
    jsonb_build_object('event','invoice_created','invoice_id',v_invoice.id,'invoice_number',v_invoice.invoice_number,
      'billing_branch_id',p_branch_id,'total',v_invoice.total,'invoice_date',v_invoice.invoice_date));
  insert into crm.audit_log(entity_type,entity_id,action,actor_id,new_data)
    values('invoice',v_invoice.id,'created',p_actor,to_jsonb(v_invoice));
  return v_invoice;
end
$function$;
revoke all on function crm.create_cross_branch_invoice(uuid,uuid,uuid,date,text,text,numeric,numeric,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function crm.create_cross_branch_invoice(uuid,uuid,uuid,date,text,text,numeric,numeric,text,text,text,jsonb) to service_role;

-- Other-center care is an unscheduled clinical visit, not a fake appointment.
alter table crm.case_sheets alter column appointment_id drop not null;
alter table crm.tooth_assessments alter column appointment_id drop not null;
alter table crm.prescription_items alter column appointment_id drop not null;

do $migration$
declare
  v_source text := pg_get_functiondef('crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure);
  v_start text := '  select * into v_appointment from crm.appointments';
  v_end text := '  perform set_config(''crm.actor_id'', p_actor::text, true);';
  v_membership_anchor text := '  if v_actor.role::text <> ''admin'' and not exists (';
  v_replace_from text;
begin
  foreach v_replace_from in array array[
    '  v_performed_at timestamptz;',
    'or p_appointment_id is null',
    v_membership_anchor,
    '  update crm.leads set status = ''visited_treated'' where id = p_lead_id;',
    v_start, v_end
  ] loop
    if cardinality(string_to_array(v_source,v_replace_from)) <> 2 then
      raise exception 'Unexpected case-sheet finalizer anchor: %',v_replace_from;
    end if;
  end loop;
  v_source := replace(v_source,'v_lead.branch_id','v_center_id');
  v_source := replace(v_source,'  v_performed_at timestamptz;', $body$  v_performed_at timestamptz;
  v_cross_center uuid := nullif(current_setting('crm.cross_branch_visit_center',true),'')::uuid;
  v_center_id uuid;$body$);
  v_source := replace(v_source,'or p_appointment_id is null','or (p_appointment_id is null and v_cross_center is null)');
  v_source := replace(v_source,v_membership_anchor, $body$  v_center_id := coalesce(v_cross_center,v_lead.branch_id);
  if v_cross_center is not null then
    perform crm.assert_cross_branch_creation(p_actor,p_lead_id,v_cross_center);
    if p_appointment_id is not null then
      raise exception 'Other-center visits cannot edit a booking' using errcode='42501';
    end if;
  end if;
$body$ || v_membership_anchor);
  v_source := replace(v_source,'  if v_actor.role::text = ''front_office''', '  if v_cross_center is null and v_actor.role::text = ''front_office''');
  v_source := replace(v_source,v_start,E'  if v_cross_center is null then\n' || v_start);
  v_source := replace(v_source,v_end,E'  end if;\n\n' || v_end);
  v_source := replace(v_source,'  update crm.leads set status = ''visited_treated'' where id = p_lead_id;',
    E'  if v_cross_center is null then\n    update crm.leads set status = ''visited_treated'' where id = p_lead_id;\n  end if;');
  execute v_source;
end
$migration$;

create function crm.finalize_cross_branch_visit(
  p_lead_id uuid, p_branch_id uuid, p_doctor_id uuid, p_visit_at timestamptz,
  p_chief_complaint text, p_findings text, p_diagnosis text, p_plan text,
  p_medical_history_review_status text, p_medical_history_confirmed boolean,
  p_medical_history_conditions text[], p_medical_history_description text,
  p_tooth_assessments jsonb, p_treatments jsonb, p_prescriptions jsonb, p_actor uuid
) returns crm.case_sheets language plpgsql security invoker set search_path='' as $function$
declare v_sheet crm.case_sheets%rowtype;
begin
  perform crm.assert_cross_branch_creation(p_actor,p_lead_id,p_branch_id);
  if jsonb_typeof(p_treatments) is distinct from 'array' or jsonb_array_length(p_treatments) = 0 then
    raise exception 'Add at least one treatment for this visit' using errcode='22023';
  end if;
  perform set_config('crm.cross_branch_visit_center',p_branch_id::text,true);
  v_sheet := crm.finalize_clinical_visit(p_lead_id,null,p_doctor_id,p_visit_at,p_chief_complaint,p_findings,p_diagnosis,p_plan,
    p_medical_history_review_status,p_medical_history_confirmed,p_medical_history_conditions,p_medical_history_description,
    p_tooth_assessments,p_treatments,p_prescriptions,p_actor);
  perform set_config('crm.cross_branch_visit_center','',true);
  return v_sheet;
end
$function$;
revoke all on function crm.finalize_cross_branch_visit(uuid,uuid,uuid,timestamptz,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)
  from public,anon,authenticated;
grant execute on function crm.finalize_cross_branch_visit(uuid,uuid,uuid,timestamptz,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)
  to service_role;

-- Widen only patient-linked lookups. Reports and the unfiltered invoice grid
-- remain scoped to the issuing branch.
do $migration$
declare v_source text; v_start text; v_end text; v_first integer; v_last integer;
begin
  v_source := pg_get_functiondef('crm.get_patient_invoice_summary(uuid,uuid)'::regprocedure);
  v_start := '  select * into v_actor';
  v_end := '  return query';
  v_first := strpos(v_source,v_start);
  v_last := strpos(v_source,v_end);
  if v_first = 0 or v_last <= v_first
    or cardinality(string_to_array(v_source,' and i.branch_id=v_lead.branch_id')) <> 2 then
    raise exception 'Unexpected patient invoice summary definition';
  end if;
  v_source := overlay(v_source placing E'  perform crm.assert_shared_patient_staff(p_actor,p_lead_id);\n' from v_first for v_last-v_first);
  execute replace(v_source,' and i.branch_id=v_lead.branch_id','');

  v_source := pg_get_functiondef('crm.get_invoice_patient_balance(uuid,uuid)'::regprocedure);
  v_start := '  select * into v_lead';
  v_end := '  return query';
  v_first := strpos(v_source,v_start);
  v_last := strpos(v_source,v_end);
  if v_first = 0 or v_last <= v_first
    or cardinality(string_to_array(v_source,' and i.branch_id=v_invoice.branch_id')) <> 2 then
    raise exception 'Unexpected patient invoice balance definition';
  end if;
  v_source := overlay(v_source placing E'  perform crm.assert_shared_patient_staff(p_actor,v_invoice.lead_id);\n' from v_first for v_last-v_first);
  execute replace(v_source,' and i.branch_id=v_invoice.branch_id','');

  v_source := pg_get_functiondef('crm.finance_invoice_scope(uuid,jsonb,text)'::regprocedure);
  v_start := '  return query select i.* from crm.invoices i join crm.leads l on l.id=i.lead_id and l.branch_id=i.branch_id';
  if cardinality(string_to_array(v_source,v_start)) <> 2
    or cardinality(string_to_array(v_source,'v_role<>''front_office'' or l.assignee_id=p_actor or l.assignee_id is null')) <> 2
    or cardinality(string_to_array(v_source,'v_role=''admin'' or exists(select 1 from crm.user_branches where user_id=p_actor and branch_id=i.branch_id)')) <> 2 then
    raise exception 'Unexpected invoice list scope definition';
  end if;
  v_source := replace(v_source,v_start,$body$  if v_patient is not null and p_basis='activity' then
    perform crm.assert_shared_patient_staff(p_actor,v_patient);
  end if;
  return query select i.* from crm.invoices i join crm.leads l on l.id=i.lead_id$body$);
  v_source := replace(v_source,'v_role<>''front_office'' or l.assignee_id=p_actor or l.assignee_id is null',
    '(v_patient is not null and p_basis=''activity'') or v_role<>''front_office'' or l.assignee_id=p_actor or l.assignee_id is null or (l.branch_id<>i.branch_id and i.created_by=p_actor)');
  execute replace(v_source,
    'v_role=''admin'' or exists(select 1 from crm.user_branches where user_id=p_actor and branch_id=i.branch_id)',
    '(v_patient is not null and p_basis=''activity'') or v_role=''admin'' or exists(select 1 from crm.user_branches where user_id=p_actor and branch_id=i.branch_id)');

  v_source := pg_get_functiondef('crm.get_invoice_activity(uuid,jsonb,integer,integer,text,boolean)'::regprocedure);
  v_start := '''title'',l.title,''mobile''';
  if cardinality(string_to_array(v_source,v_start)) <> 2 then raise exception 'Unexpected patient details in invoice list'; end if;
  execute replace(v_source,v_start,'''title'',l.title,''branch_id'',l.branch_id,''mobile''');
end
$migration$;

-- Front-office and operations use the regular write flows for their own
-- patients, but only an admin may change a cross-center invoice after creation.
create function crm.assert_existing_branch_invoice(p_actor uuid,p_invoice_id uuid)
returns void language plpgsql stable security invoker set search_path='' as $function$
begin
  if exists (select 1 from crm.invoices i join crm.leads l on l.id=i.lead_id
    where i.id=p_invoice_id and i.branch_id<>l.branch_id)
    and not exists (select 1 from crm.profiles p where p.id=p_actor and p.is_active and p.role='admin') then
    raise exception 'Cross-center invoices are read-only after creation' using errcode='42501';
  end if;
end
$function$;
revoke all on function crm.assert_existing_branch_invoice(uuid,uuid) from public,anon,authenticated;
grant execute on function crm.assert_existing_branch_invoice(uuid,uuid) to service_role;

do $migration$
declare v_func regprocedure; v_source text; v_anchor text;
begin
  for v_func in select unnest(array[
      'crm.delete_invoice(uuid,uuid,text,bigint)'::regprocedure,
      'crm.record_invoice_payment(uuid,numeric,crm.invoice_payment_method,text,text,uuid)'::regprocedure,
      'crm.record_invoice_payment_batch_with_date(uuid,jsonb,uuid,uuid,date)'::regprocedure,
      'crm.record_invoice_payment_with_discount(uuid,jsonb,uuid,uuid,date,numeric,text,text,bigint)'::regprocedure,
      'crm.transition_invoice_status(uuid,crm.invoice_status,uuid,bigint)'::regprocedure,
      'crm.update_invoice_payment_with_date(uuid,uuid,numeric,crm.invoice_payment_method,text,text,bigint,uuid,date)'::regprocedure,
      'crm.update_invoice_with_date(uuid,numeric,text,jsonb,uuid,bigint,numeric,text,text,date)'::regprocedure
    ])
  loop
    v_source := pg_get_functiondef(v_func);
    v_anchor := '  perform crm.assert_invoice_write_access(';
    if cardinality(string_to_array(v_source,v_anchor)) <> 2 then
      raise exception 'Unexpected invoice write guard: %',v_func;
    end if;
    execute replace(v_source,v_anchor,E'  perform crm.assert_existing_branch_invoice(p_actor,p_invoice_id);\n' || v_anchor);
  end loop;
end
$migration$;

notify pgrst,'reload schema';
