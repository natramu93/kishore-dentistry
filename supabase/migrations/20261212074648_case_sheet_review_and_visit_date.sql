-- Reviews may omit the dental code, but remain signed clinical entries, not
-- a source of coded invoice lines. Appointment and audit timestamps stay separate.
alter table crm.treatments drop constraint treatments_coded_shape_check,
  add constraint treatments_coded_shape_check check (
    case_sheet_id is null or (
      (treatment_code is not null or (nullif(btrim(notes), '') is not null and cost = 0)) and
      treatment_name is not null and length(btrim(treatment_name)) between 1 and 300 and
      clinical_status is not null and clinical_status in ('planned', 'completed') and
      site_scope in ('not_applicable', 'full_mouth', 'arch', 'quadrant', 'tooth', 'multi_tooth') and
      quantity is not null and quantity > 0 and signed_at is not null and signed_by is not null and
      (clinical_status = 'planned' or performed_at is not null) and
      (site_scope <> 'multi_tooth' or cardinality(tooth_numbers) >= 2)
    )
  ) not valid;

-- Keep the installed workflow signatures and later safety/scope changes.
-- Every replacement must match exactly once, or the migration rolls back.
do $migration$
declare
  v_rpc regprocedure;
  v_source text;
  v_patch text[];
begin
  for v_rpc in select unnest(array[
    'crm.enforce_case_sheet_creation()'::regprocedure,
    'crm.enforce_coded_treatment()'::regprocedure,
    'crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure,
    'crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure,
    'crm.protect_finalized_clinical_record()'::regprocedure
  ]) loop
    v_source := pg_get_functiondef(v_rpc);
    for v_patch in select x.patch from (
      values
      ('crm.enforce_case_sheet_creation()'::regprocedure, array[
        '  new.visit_at := now();',
        $new$  if new.visit_at is null or not isfinite(new.visit_at) or new.visit_at > clock_timestamp() then
    raise exception 'Visit date and time cannot be in the future' using errcode = '22023';
  end if;$new$]),
      ('crm.enforce_coded_treatment()'::regprocedure, array[
        'if new.case_sheet_id is null or new.treatment_code is null then',
        'if new.case_sheet_id is null then']),
      ('crm.enforce_coded_treatment()'::regprocedure, array[
        $old$  select * into v_code from crm.treatment_codes where code = new.treatment_code;
  if not found or lower(v_code.status) <> 'active' then
    raise exception 'treatment code % is missing or inactive', new.treatment_code
      using errcode = '23514';
  end if;$old$,
        $new$  if new.treatment_code is not null then
    select * into v_code from crm.treatment_codes where code = new.treatment_code;
    if not found or lower(v_code.status) <> 'active' then
      raise exception 'treatment code % is missing or inactive', new.treatment_code using errcode = '23514';
    end if;
  elsif nullif(btrim(new.notes), '') is null then
    raise exception 'A clinical note is required when the dental code is omitted' using errcode = '22023';
  end if;$new$]),
      ('crm.enforce_coded_treatment()'::regprocedure, array[
        '  new.treatment_name := v_code.name;',
        $new$  new.treatment_name := coalesce(v_code.name, 'Clinical review');$new$]),
      ('crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure, array[
        $old$  if not isfinite(p_visit_at) then
    raise exception 'visit time must be finite'
      using errcode = '22023';
  end if;
  -- The enforce_case_sheet_creation trigger records the server-side save time.
  -- Use the transaction timestamp for legacy treatment-time validation and do
  -- not compare it with the appointment's scheduled_at value.
  p_visit_at := now();$old$,
        $new$  if not isfinite(p_visit_at) or p_visit_at > now() then
    raise exception 'Visit date and time cannot be in the future' using errcode = '22023';
  end if;$new$]),
      ('crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure, array[
        $old$or jsonb_typeof(v_item->'treatment_code') is distinct from 'string'$old$,
        $new$or coalesce(jsonb_typeof(v_item->'treatment_code'), 'null') not in ('string','null')$new$]),
      ('crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure, array[
        $old$v_code := btrim(v_item->>'treatment_code');$old$,
        $new$v_code := nullif(btrim(v_item->>'treatment_code'), '');$new$]),
      ('crm.finalize_case_sheet(uuid,uuid,uuid,timestamptz,text,text,text,text,text,jsonb,uuid)'::regprocedure, array[
        'each treatment line requires code, status, scope, and numeric quantity',
        'each treatment line requires status, scope, and numeric quantity; dental code can be omitted']),
      ('crm.protect_finalized_clinical_record()'::regprocedure, array[
        $old$      if old.finalized_at is null
         or clock_timestamp() > old.finalized_at + interval '24 hours' then
        raise exception 'case-sheet amendment window has expired'
          using errcode = '55000';
      end if;$old$,
        $new$      if old.finalized_at is null then
        raise exception 'only finalized case sheets may be amended' using errcode = '55000';
      end if;$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        '  v_line integer := 0;',
        $new$  v_line integer := 0;
  v_requested_visit_at timestamptz := nullif(current_setting('crm.amending_visit_at', true), '')::timestamptz;
  v_previous_visit_at timestamptz;$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        $old$  update crm.case_sheets set
    chief_complaint$old$,
        $new$  v_previous_visit_at := v_sheet.visit_at;
  if v_requested_visit_at is not null and (not isfinite(v_requested_visit_at) or v_requested_visit_at > now()) then
    raise exception 'Visit date and time cannot be in the future' using errcode = '22023';
  end if;
  -- The form does not expose fractional seconds. Saving an unchanged visit
  -- time must not rewrite older, server-stamped clinical records.
  if date_trunc('second', v_requested_visit_at) = date_trunc('second', v_previous_visit_at) then
    v_requested_visit_at := v_previous_visit_at;
  end if;
  update crm.case_sheets set
    visit_at = coalesce(v_requested_visit_at, visit_at),
    chief_complaint$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        $old$  -- Invoice-linked rows stay fully frozen to preserve bill history.$old$,
        $new$  -- Move timestamps derived from the visit, not explicitly recorded
  -- treatment times or snapshots already copied to invoices.
  if v_sheet.visit_at is distinct from v_previous_visit_at then
    update crm.treatments t set
      treated_at = case when t.treated_at = v_previous_visit_at then v_sheet.visit_at else t.treated_at end,
      performed_at = case when t.performed_at = v_previous_visit_at then v_sheet.visit_at else t.performed_at end
    where t.case_sheet_id = v_sheet.id
      and (t.treated_at = v_previous_visit_at or t.performed_at = v_previous_visit_at);
  end if;

  -- Invoice-linked clinical details stay frozen to preserve bill history.$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        $old$or jsonb_typeof(v_item->'treatment_code') is distinct from 'string'$old$,
        $new$or coalesce(jsonb_typeof(v_item->'treatment_code'), 'null') not in ('string','null')$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        $old$    v_code_text := btrim(v_item->>'treatment_code');$old$,
        $new$    v_code_text := nullif(btrim(v_item->>'treatment_code'), '');$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        $old$    if not found then
      raise exception 'Select an active approved dental code for each editable treatment'
        using errcode = '23514';
    end if;$old$,
        $new$    if v_code_text is not null and not found then
      raise exception 'Select an active approved dental code' using errcode = '23514';
    elsif v_code_text is null and nullif(btrim(v_item->>'notes'), '') is null then
      raise exception 'A clinical note is required when the dental code is omitted' using errcode = '22023';
    end if;$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        '        treatment_name = v_code.name,',
        $new$        treatment_name = coalesce(v_code.name, 'Clinical review'),$new$]),
      ('crm.amend_clinical_visit(uuid,integer,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)'::regprocedure, array[
        '    ) on conflict (case_sheet_id, tooth_number) do update set',
        $new$    ) on conflict (case_sheet_id, tooth_number) do update set
      assessed_at = excluded.assessed_at,$new$])
    ) as x(rpc,patch) where x.rpc = v_rpc loop
      if cardinality(string_to_array(v_source, v_patch[1])) <> 2 then
        raise exception 'Unexpected clinical migration anchor in %: %', v_rpc, v_patch[1];
      end if;
      v_source := replace(v_source, v_patch[1], v_patch[2]);
    end loop;
    execute v_source;
  end loop;
end
$migration$;

-- Legacy clients still calling the old eligibility endpoint get the same
-- signed-record check, without the removed time limit.
create or replace function crm.case_sheet_amendment_window_open(p_case_sheet_id uuid)
returns boolean language sql stable set search_path = ''
as $function$
  select exists(select 1 from crm.case_sheets where id = p_case_sheet_id and finalized_at is not null)
$function$;

create function crm.amend_clinical_visit_with_date(
  p_case_sheet_id uuid, p_expected_version integer, p_visit_at timestamptz, p_reason text,
  p_chief_complaint text, p_findings text, p_diagnosis text, p_plan text,
  p_medical_history_review_status text, p_medical_history_confirmed boolean,
  p_medical_history_conditions text[], p_medical_history_description text,
  p_tooth_assessments jsonb, p_treatments jsonb, p_prescriptions jsonb, p_actor uuid
) returns crm.case_sheets
language plpgsql security invoker set search_path = ''
as $function$
declare v_sheet crm.case_sheets%rowtype;
begin
  if p_visit_at is null or not isfinite(p_visit_at) or p_visit_at > now() then
    raise exception 'Visit date and time cannot be in the future' using errcode = '22023';
  end if;
  perform set_config('crm.amending_visit_at', p_visit_at::text, true);
  v_sheet := crm.amend_clinical_visit(p_case_sheet_id,p_expected_version,p_reason,
    p_chief_complaint,p_findings,p_diagnosis,p_plan,p_medical_history_review_status,
    p_medical_history_confirmed,p_medical_history_conditions,p_medical_history_description,
    p_tooth_assessments,p_treatments,p_prescriptions,p_actor);
  perform set_config('crm.amending_visit_at', '', true);
  return v_sheet;
end
$function$;
revoke all on function crm.amend_clinical_visit_with_date(uuid,integer,timestamptz,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid) from public, anon, authenticated;
grant execute on function crm.amend_clinical_visit_with_date(uuid,integer,timestamptz,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid) to service_role;
notify pgrst, 'reload schema';
