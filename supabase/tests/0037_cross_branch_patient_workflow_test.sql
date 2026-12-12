begin;
select '1..1';
do $test$
declare
  v_admin uuid := gen_random_uuid(); v_front uuid := gen_random_uuid(); v_home_front uuid := gen_random_uuid();
  v_unassigned uuid := gen_random_uuid(); v_doctor_profile uuid := gen_random_uuid();
  v_home uuid; v_care uuid; v_unrelated uuid; v_patient uuid; v_doctor uuid; v_catalog uuid; v_appointment uuid;
  v_home_invoice crm.invoices%rowtype; v_care_invoice crm.invoices%rowtype; v_visit crm.case_sheets%rowtype;
  v_billing_rows jsonb;
  v_items jsonb; v_treatments jsonb;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_review_at timestamptz := now() - interval '2 days';
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (v_admin,'cross-admin@example.test','{"full_name":"Test Admin"}'),
    (v_front,'cross-front@example.test','{"full_name":"Test Front Desk"}'),
    (v_home_front,'cross-home@example.test','{"full_name":"Test Home Front Desk"}'),
    (v_unassigned,'cross-unallocated@example.test','{"full_name":"Test Unallocated Staff"}'),
    (v_doctor_profile,'cross-doctor@example.test','{"full_name":"Test Doctor"}');
  update crm.profiles set role = 'admin', is_active=true where id = v_admin;
  update crm.profiles set role = 'front_office', is_active=true where id in (v_front,v_home_front);
  update crm.profiles set role = 'operations', is_active=true where id = v_unassigned;
  update crm.profiles set role = 'doctor', is_active=true where id = v_doctor_profile;
  insert into crm.branches(name,code) values ('Synthetic Home','XH7') returning id into v_home;
  insert into crm.branches(name,code) values ('Synthetic Treating Center','XT7') returning id into v_care;
  insert into crm.branches(name,code) values ('Synthetic Unrelated Center','XU7') returning id into v_unrelated;
  insert into crm.user_branches(user_id,branch_id) values(v_front,v_care),(v_home_front,v_home),(v_doctor_profile,v_care);
  insert into crm.leads(branch_id,name,mobile,assignee_id,status)
    values(v_home,'Synthetic Shared Patient','9000000057',v_home_front,'appointment_booked') returning id into v_patient;
  insert into crm.appointments(lead_id,branch_id,scheduled_at)
    values(v_patient,v_home,now() + interval '1 day') returning id into v_appointment;
  insert into crm.doctors(branch_id,full_name,profile_id) values(v_care,'Dr. Synthetic',v_doctor_profile) returning id into v_doctor;
  insert into crm.treatment_types(branch_id,name,default_cost)
    values(v_care,'Synthetic restoration',200) returning id into v_catalog;
  v_items := jsonb_build_array(jsonb_build_object('treatment_type_id',v_catalog,'quantity',1,'unit_price',200));
  v_treatments := '[{"treatment_code":"K04.0","status":"completed","site_scope":"tooth","tooth_number":"36","tooth_numbers":["36"],"surfaces":["occlusal"],"quantity":1,"unit_price":0}]';

  execute 'set local role service_role';
  select * into v_home_invoice from crm.create_consultation_invoice(v_patient,100,null,v_home_front,'Dr. Home','None');
  select * into v_care_invoice from crm.create_cross_branch_invoice(v_patient,v_care,v_front,v_today,
    'Dr. Synthetic','None',0,0,null,null,null,v_items);
  if v_care_invoice.branch_id <> v_care or v_care_invoice.invoice_number not like 'XT7-%'
    or v_care_invoice.issuer_name not like '%Synthetic Treating Center%' then
    raise exception 'Invoice did not use the issuing center, numbering or letterhead';
  end if;
  select * into v_visit from crm.finalize_cross_branch_visit(v_patient,v_care,v_doctor,now(),
    'Test complaint','Test findings',null,null,'reviewed_none',true,'{}',null,'[]',v_treatments,'[]',v_front);
  if v_visit.branch_id <> v_care or v_visit.appointment_id is not null or
    not exists(select 1 from crm.treatments t where t.case_sheet_id=v_visit.id and t.branch_id=v_care and t.lead_id=v_patient) or
    not exists(select 1 from crm.leads l where l.id=v_patient and l.branch_id=v_home and l.status='appointment_booked') or
    not exists(select 1 from crm.appointments a where a.id=v_appointment and a.branch_id=v_home and a.status='scheduled') then
    raise exception 'Cross-center treatment changed the registered patient or booking, or used the wrong care center';
  end if;
  select * into v_visit from crm.finalize_cross_branch_visit(v_patient,v_care,v_doctor,v_review_at,
    'Clinical review','Healing checked',null,null,'reviewed_none',true,'{}',null,'[]',
    jsonb_build_array(((v_treatments->0) - 'treatment_code') || jsonb_build_object('notes','Healing checked')),'[]',v_front);
  if v_visit.visit_at is distinct from v_review_at or v_visit.branch_id <> v_care or v_visit.appointment_id is not null
    or not exists(select 1 from crm.treatments t where t.case_sheet_id=v_visit.id and t.branch_id=v_care
      and t.treatment_code is null and t.performed_at=v_review_at) then
    raise exception 'Backdated uncoded review was not saved at the treating center';
  end if;
  v_billing_rows := crm.get_invoice_activity(v_front,jsonb_build_object('patient',v_patient),1,25,'created',true);
  if (v_billing_rows->>'total')::int <> 2
    or (select balance_due from crm.get_patient_invoice_summary(v_patient,v_front)) <> 300
    or (select overall_due from crm.get_invoice_patient_balance(v_home_invoice.id,v_front)) <> 300 then
    raise exception 'Shared patient billing history did not include both centers';
  end if;
  if (crm.get_invoice_activity(v_front,'{}',1,25,'created',true)->>'total')::int <> 1 then
    raise exception 'Global invoice list escaped its issuing-center scope';
  end if;
  begin
    perform crm.create_cross_branch_invoice(v_patient,v_unrelated,v_front,v_today,'Test','None',0,0,null,null,null,v_items);
    raise exception 'Non-member was allowed to create a bill at another branch';
  exception when insufficient_privilege then null; end;
  begin
    perform crm.get_patient_invoice_summary(v_patient,v_doctor_profile);
    raise exception 'Doctor unexpectedly has billing access';
  exception when insufficient_privilege then null; end;
  begin
    perform crm.get_patient_invoice_summary(v_patient,v_unassigned);
    raise exception 'Unallocated staff unexpectedly has shared access';
  exception when insufficient_privilege then null; end;
  begin
    perform crm.record_invoice_payment(v_home_invoice.id,10,'cash',null,null,v_front);
    raise exception 'Visiting branch modified the home invoice';
  exception when insufficient_privilege then null; end;
  begin
    perform crm.record_invoice_payment(v_care_invoice.id,10,'cash',null,null,v_home_front);
    raise exception 'Home branch modified an invoice from another branch';
  exception when insufficient_privilege then null; end;
  if has_function_privilege('authenticated','crm.assert_shared_patient_staff(uuid,uuid)','execute')
     or has_function_privilege('anon','crm.create_cross_branch_invoice(uuid,uuid,uuid,date,text,text,numeric,numeric,text,text,text,jsonb)','execute') then
    raise exception 'Cross-branch functions are accessible to browser roles';
  end if;
end
$test$;
select 'ok 1 - shared history is read-only and new records keep their own center';
rollback;
