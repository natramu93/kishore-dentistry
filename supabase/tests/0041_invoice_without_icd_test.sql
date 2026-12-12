begin;
select '1..1';

do $test$
declare
  v_admin uuid := gen_random_uuid();
  v_front uuid := gen_random_uuid();
  v_ops uuid := gen_random_uuid();
  v_home uuid; v_visiting uuid; v_patient uuid; v_other_patient uuid;
  v_doctor uuid; v_visiting_doctor uuid; v_appointment uuid; v_catalog uuid;
  v_home_sheet crm.case_sheets%rowtype; v_visit_sheet crm.case_sheets%rowtype;
  v_review_id uuid; v_pending_id uuid; v_visiting_review_id uuid;
  v_invoice crm.invoices%rowtype; v_visiting_bill crm.invoices%rowtype;
  v_item jsonb; v_items jsonb; v_visiting_item jsonb;
  v_review jsonb := '{"status":"completed","site_scope":"multi_tooth","tooth_number":"16","tooth_numbers":["16","26"],"surfaces":[],"quantity":1,"unit_price":0,"notes":"Private clinical findings must not appear on the invoice"}';
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into auth.users(id,email,raw_user_meta_data)
  select id,id::text || '@bill-no-icd.example.test','{"full_name":"Invoice Test Staff"}'
    from unnest(array[v_admin,v_front,v_ops]) id;
  update crm.profiles set role='admin',is_active=true where id=v_admin;
  update crm.profiles set role='front_office',is_active=true where id=v_front;
  update crm.profiles set role='operations',is_active=true where id=v_ops;
  insert into crm.branches(name,code) values('Invoice Home Center','NR41') returning id into v_home;
  insert into crm.branches(name,code) values('Invoice Visiting Center','NV41') returning id into v_visiting;
  insert into crm.user_branches(user_id,branch_id) values(v_front,v_home),(v_ops,v_visiting);
  insert into crm.doctors(branch_id,full_name) values(v_home,'Dr. Review') returning id into v_doctor;
  insert into crm.doctors(branch_id,full_name) values(v_visiting,'Dr. Visiting') returning id into v_visiting_doctor;
  insert into crm.leads(branch_id,name,mobile,status,created_by,assignee_id)
    values(v_home,'Review Patient','9000000411','appointment_booked',v_admin,v_front) returning id into v_patient;
  insert into crm.leads(branch_id,name,mobile,created_by,assignee_id)
    values(v_home,'Different Patient','9000000412',v_admin,v_front) returning id into v_other_patient;
  insert into crm.appointments(lead_id,branch_id,doctor_id,scheduled_at,status,created_by)
    values(v_patient,v_home,v_doctor,now(),'scheduled',v_admin) returning id into v_appointment;
  insert into crm.treatment_types(branch_id,name,default_cost) values(v_home,'Catalog Service',100) returning id into v_catalog;

  set local role service_role;
  select * into v_home_sheet from crm.finalize_clinical_visit(v_patient,v_appointment,v_doctor,now(),
    'Review','Reviewed',null,null,'reviewed_none',true,'{}',null,'[]',
    jsonb_build_array(v_review,v_review || '{"status":"planned"}'),'[]',v_front);
  select * into v_visit_sheet from crm.finalize_cross_branch_visit(v_patient,v_visiting,v_visiting_doctor,now(),
    'Review','Reviewed',null,null,'reviewed_none',true,'{}',null,'[]',jsonb_build_array(v_review),'[]',v_ops);
  select id into strict v_review_id from crm.treatments where case_sheet_id=v_home_sheet.id and clinical_status='completed';
  select id into strict v_pending_id from crm.treatments where case_sheet_id=v_home_sheet.id and clinical_status='planned';
  select id into strict v_visiting_review_id from crm.treatments where case_sheet_id=v_visit_sheet.id;
  v_item := jsonb_build_object('treatment_id',v_review_id,'quantity',2,'unit_price',125);
  v_visiting_item := jsonb_build_object('treatment_id',v_visiting_review_id,'quantity',2,'unit_price',75);
  v_items := jsonb_build_array(v_item,jsonb_build_object('treatment_type_id',v_catalog,'quantity',1,'unit_price',100));

  begin
    perform crm.create_patient_invoice(v_patient,0,0,null,null,null,jsonb_build_array(
      v_item || jsonb_build_object('treatment_id',v_pending_id)),v_front,v_today,'Dr. Review','No referring doctor');
    raise exception 'pending care was linked to a new invoice';
  exception when check_violation then null;
  end;
  begin
    perform crm.create_patient_invoice(v_other_patient,0,0,null,null,null,jsonb_build_array(v_item),v_front,v_today,'Dr. Review','No referring doctor');
    raise exception 'the invoice linked a review for the wrong patient';
  exception when check_violation then null;
  end;
  begin
    perform crm.create_cross_branch_invoice(v_patient,v_visiting,v_ops,v_today,'Dr. Visiting','No referring doctor',0,0,null,null,null,jsonb_build_array(v_item));
    raise exception 'the invoice linked a clinical record from the wrong center';
  exception when check_violation then null;
  end;

  select * into v_invoice from crm.create_patient_invoice(v_patient,0,0,null,null,null,v_items,v_front,v_today,'Dr. Review','No referring doctor');
  if v_invoice.total <> 350 or v_invoice.branch_id <> v_home or not v_invoice.code_enforced or
     not exists(select 1 from crm.invoice_items where invoice_id=v_invoice.id and treatment_id=v_review_id
       and treatment_code is null and description='Clinical review' and tooth_numbers=array['16','26'] and amount=250
       and case_sheet_id=v_home_sheet.id) then
    raise exception 'uncoded review has an incorrect bill, scope, teeth, or patient-facing description';
  end if;
  begin
    perform crm.create_patient_invoice(v_patient,0,0,null,null,null,jsonb_build_array(v_item),v_front,v_today,'Dr. Review','No referring doctor');
    raise exception 'the same review was billed twice on active invoices';
  exception when unique_violation then null;
  end;
  select * into v_invoice from crm.update_invoice_with_date(v_invoice.id,0,'Price correction',
    jsonb_set(v_items,'{0,unit_price}','150'),v_front,v_invoice.version,0,null,null,v_today);
  perform crm.record_invoice_payment(v_invoice.id,400,'upi',null,null,v_front);
  if not exists(select 1 from crm.invoices where id=v_invoice.id and total=400 and status='paid') or
     not exists(select 1 from crm.invoice_payments where invoice_id=v_invoice.id and amount=400 and payment_method='upi') then
    raise exception 'an uncoded invoice could not be edited and paid normally';
  end if;

  select * into v_visiting_bill from crm.create_cross_branch_invoice(v_patient,v_visiting,v_ops,v_today,'Dr. Visiting',
    'No referring doctor',0,0,null,null,null,jsonb_build_array(v_visiting_item));
  if v_visiting_bill.branch_id <> v_visiting or v_visiting_bill.total <> 150 or
     not exists(select 1 from crm.invoice_items where invoice_id=v_visiting_bill.id and treatment_id=v_visiting_review_id
       and case_sheet_id=v_visit_sheet.id and treatment_code is null) then
    raise exception 'the visiting center could not invoice its own uncoded review';
  end if;
end
$test$;

select 'ok 1 - reviews can be billed, edited and paid without ICD codes, with patient and center checks';
rollback;
