begin;
select '1..1';

do $test$
declare
  v_admin uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_branch uuid;
  v_lead uuid;
  v_doctor uuid;
  v_appointment uuid;
  v_schedule timestamptz := now() + interval '2 days';
  v_visit timestamptz := '2026-01-08 07:00:00.123+00';
  v_correction timestamptz := '2026-01-07 09:15:00+00';
  v_signed_at timestamptz;
  v_sheet crm.case_sheets%rowtype;
  v_line_id uuid;
  v_assessments jsonb := '[{"tooth_number":"16","tooth_state":"sound","clinical_findings":"Healing reviewed","conditions":[],"surfaces":[]}]';
  v_line jsonb := '{"treatment_code":null,"status":"completed","site_scope":"multi_tooth","tooth_number":"16","tooth_numbers":["16","26"],"surfaces":[],"quantity":1,"unit_price":0,"notes":"Healing reviewed on both teeth"}';
  v_rpc regprocedure := 'crm.amend_clinical_visit_with_date(uuid,integer,timestamptz,text,text,text,text,text,text,boolean,text[],text,jsonb,jsonb,jsonb,uuid)';
begin
  if has_function_privilege('anon',v_rpc,'execute') or has_function_privilege('authenticated',v_rpc,'execute')
     or not has_function_privilege('service_role',v_rpc,'execute') then
    raise exception 'unexpected permissions on visit date amendment';
  end if;

  insert into auth.users(id,email,raw_user_meta_data) values
    (v_admin,v_admin::text || '@review.example.test','{"full_name":"Review Admin"}'),
    (v_outsider,v_outsider::text || '@review.example.test','{"full_name":"Out of Scope"}');
  update crm.profiles set role='admin',is_active=true where id=v_admin;
  update crm.profiles set role='front_office',is_active=true where id=v_outsider;
  insert into crm.branches(name,code) values('Clinical Review Test Center','R40') returning id into v_branch;
  insert into crm.doctors(branch_id,full_name) values(v_branch,'Review Dentist') returning id into v_doctor;
  insert into crm.leads(branch_id,name,mobile,status,created_by)
    values(v_branch,'Review Test Patient','9000000401','appointment_booked',v_admin) returning id into v_lead;
  insert into crm.appointments(lead_id,branch_id,doctor_id,scheduled_at,status,created_by)
    values(v_lead,v_branch,v_doctor,v_schedule,'scheduled',v_admin) returning id into v_appointment;

  set local role service_role;
  begin
    perform crm.finalize_clinical_visit(v_lead,v_appointment,v_doctor,v_visit,
      'Review','Healing reviewed',null,null,'reviewed_none',true,'{}',null,v_assessments,
      jsonb_build_array(v_line-'notes'),'[]',v_admin);
    raise exception 'empty, uncoded treatment was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform crm.finalize_clinical_visit(v_lead,v_appointment,v_doctor,now()+interval '1 day',
      'Review','Healing reviewed',null,null,'reviewed_none',true,'{}',null,v_assessments,
      jsonb_build_array(v_line),'[]',v_admin);
    raise exception 'future visit date was accepted';
  exception when invalid_parameter_value then null;
  end;
  select * into v_sheet from crm.finalize_clinical_visit(v_lead,v_appointment,v_doctor,v_visit,
    'Review','Healing reviewed',null,null,'reviewed_none',true,'{}',null,v_assessments,
    jsonb_build_array(v_line),'[]',v_admin);
  if v_sheet.visit_at is distinct from v_visit or v_sheet.finalized_at is distinct from now() then
    raise exception 'incorrect saved visit or signature date';
  end if;
  select id into strict v_line_id from crm.treatments where case_sheet_id=v_sheet.id and treatment_code is null
    and treatment_name='Clinical review' and tooth_numbers=array['16','26'] and treated_at=v_visit and performed_at=v_visit;
  v_line := v_line || jsonb_build_object('treatment_id',v_line_id);

  reset role;
  alter table crm.case_sheets disable trigger protect_case_sheet_update_delete;
  v_signed_at := now() - interval '30 days';
  update crm.case_sheets set created_at=v_signed_at,finalized_at=v_signed_at where id=v_sheet.id;
  alter table crm.case_sheets enable trigger protect_case_sheet_update_delete;
  set local role service_role;
  begin
    perform crm.amend_clinical_visit_with_date(v_sheet.id,v_sheet.version,v_correction,'Wrong branch actor',
      'Review','Healing reviewed',null,null,'reviewed_none',true,'{}',null,v_assessments,jsonb_build_array(v_line),'[]',v_outsider);
    raise exception 'out-of-scope actor could change the date';
  exception when insufficient_privilege then null;
  end;
  select * into v_sheet from crm.amend_clinical_visit_with_date(v_sheet.id,v_sheet.version,v_correction,'Correct the original visit date',
    'Review','Healing confirmed',null,null,'reviewed_none',true,'{}',null,v_assessments,jsonb_build_array(v_line),'[]',v_admin);
  if v_sheet.version <> 2 or v_sheet.visit_at is distinct from v_correction
     or v_sheet.finalized_at is distinct from v_signed_at or v_sheet.signed_by is distinct from v_admin
     or (select scheduled_at from crm.appointments where id=v_appointment) is distinct from v_schedule
     or not exists(select 1 from crm.treatments where id=v_line_id and treatment_code is null
       and notes=v_line->>'notes' and tooth_numbers=array['16','26'] and treated_at=v_correction and performed_at=v_correction)
     or not exists(select 1 from crm.tooth_assessments where case_sheet_id=v_sheet.id and tooth_number='16' and assessed_at=v_correction)
     or not exists(select 1 from crm.case_sheet_amendments where case_sheet_id=v_sheet.id and revision=2
       and (old_data->'case_sheet'->>'visit_at')::timestamptz=v_visit
       and (new_data->'case_sheet'->>'visit_at')::timestamptz=v_correction) then
    raise exception 'date amendment lost clinical data, changed appointment/signature, or failed to audit';
  end if;
end
$test$;

select 'ok 1 - uncoded reviews and date corrections preserve signed history and appointment schedules';
rollback;
