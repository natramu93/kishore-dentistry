begin;
select '1..1';

do $test$
declare
  v_admin uuid := 'c3800000-0000-4000-8000-000000000001';
  v_ops uuid := 'c3800000-0000-4000-8000-000000000002';
  v_care_front uuid := 'c3800000-0000-4000-8000-000000000003';
  v_home_front uuid := 'c3800000-0000-4000-8000-000000000004';
  v_care_peer uuid := 'c3800000-0000-4000-8000-000000000005';
  v_home uuid; v_care uuid; v_empty uuid; v_patient uuid; v_catalog uuid;
  v_home_invoice crm.invoices%rowtype;
  v_care_invoice crm.invoices%rowtype;
  v_void_invoice crm.invoices%rowtype;
  v_archive_invoice crm.invoices%rowtype;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_day date := v_today - 1;
  v_from timestamptz := v_day::timestamp at time zone 'Asia/Kolkata';
  v_to timestamptz := v_today::timestamp at time zone 'Asia/Kolkata';
  v_next_day timestamptz := (v_today + 1)::timestamp at time zone 'Asia/Kolkata';
  v_expected_home jsonb; v_expected_care jsonb; v_expected_empty jsonb;
  v_report jsonb;
begin
  insert into auth.users(id,email,raw_user_meta_data) values
    (v_admin,'center-report-admin@example.test','{"full_name":"Report Admin"}'),
    (v_ops,'center-report-ops@example.test','{"full_name":"Report Operations"}'),
    (v_care_front,'center-report-care@example.test','{"full_name":"Care Reception"}'),
    (v_home_front,'center-report-home@example.test','{"full_name":"Home Reception"}'),
    (v_care_peer,'center-report-peer@example.test','{"full_name":"Other Care Reception"}');
  update crm.profiles set role = 'admin', is_active = true where id = v_admin;
  update crm.profiles set role = 'operations', is_active = true where id = v_ops;
  update crm.profiles set role = 'front_office', is_active = true where id in (v_care_front,v_home_front,v_care_peer);
  insert into crm.branches(name,code) values ('Collections Home','CH38') returning id into v_home;
  insert into crm.branches(name,code) values ('Collections Care','CC38') returning id into v_care;
  insert into crm.branches(name,code) values ('Collections Empty','CE38') returning id into v_empty;
  insert into crm.user_branches(user_id,branch_id) values (v_ops,v_care),(v_care_front,v_care),(v_care_peer,v_care),(v_home_front,v_home);
  insert into crm.leads(branch_id,name,mobile,status,created_by,assignee_id)
    values (v_home,'Synthetic Collections Patient','9000000038','open',v_admin,v_home_front) returning id into v_patient;
  insert into crm.treatment_types(branch_id,name,default_cost)
    values (v_care,'Synthetic restoration',200) returning id into v_catalog;

  execute 'set local role service_role';
  select * into v_home_invoice from crm.create_consultation_invoice(v_patient,100,null,v_admin,'Dr. Synthetic','None');
  select * into v_care_invoice from crm.create_cross_branch_invoice(v_patient,v_care,v_care_front,v_today,
    'Dr. Synthetic','None',0,0,null,null,null,
    jsonb_build_array(jsonb_build_object('treatment_type_id',v_catalog,'quantity',1,'unit_price',200)));
  select * into v_void_invoice from crm.create_consultation_invoice(v_patient,100,null,v_admin,'Dr. Synthetic','None');
  select * into v_archive_invoice from crm.create_consultation_invoice(v_patient,100,null,v_admin,'Dr. Synthetic','None');

  perform crm.record_invoice_payment_batch_with_date(v_home_invoice.id,
    '[{"amount":30.50,"method":"cash"},{"amount":40.25,"method":"upi"}]',gen_random_uuid(),v_admin,v_day);
  perform crm.record_invoice_payment_batch_with_date(v_care_invoice.id,
    '[{"amount":60,"method":"upi"},{"amount":80,"method":"neft"}]',gen_random_uuid(),v_admin,v_day);
  perform crm.record_invoice_payment_batch_with_date(v_care_invoice.id,
    '[{"amount":20,"method":"card"}]',gen_random_uuid(),v_admin,v_today);
  perform crm.record_invoice_payment_batch_with_date(v_void_invoice.id,
    '[{"amount":100,"method":"card"}]',gen_random_uuid(),v_admin,v_day);
  perform crm.record_invoice_payment_batch_with_date(v_archive_invoice.id,
    '[{"amount":100,"method":"card"}]',gen_random_uuid(),v_admin,v_day);
  perform crm.void_invoice(v_void_invoice.id,v_admin,'Synthetic void',
    (select version from crm.invoices where id = v_void_invoice.id),false);
  perform crm.void_invoice(v_archive_invoice.id,v_admin,'Synthetic archive',
    (select version from crm.invoices where id = v_archive_invoice.id),true);

  v_expected_home := jsonb_build_object('branch_id',v_home,'branch_name','Collections Home','receipts',
    jsonb_build_array(jsonb_build_object('day',v_day,'method','cash','amount',30.50),
                      jsonb_build_object('day',v_day,'method','upi','amount',40.25)));
  v_expected_care := jsonb_build_object('branch_id',v_care,'branch_name','Collections Care','receipts',
    jsonb_build_array(jsonb_build_object('day',v_day,'method','neft','amount',80),
                      jsonb_build_object('day',v_day,'method','upi','amount',60)));
  v_expected_empty := jsonb_build_object('branch_id',v_empty,'branch_name','Collections Empty','receipts','[]'::jsonb);

  select jsonb_agg(c order by c->>'branch_name')
    into v_report
    from jsonb_array_elements(crm.get_report_payment_collections_by_center(v_admin,v_from,v_to)) c
    where (c->>'branch_id')::uuid in (v_home,v_care,v_empty);
  if v_report is distinct from jsonb_build_array(v_expected_care,v_expected_empty,v_expected_home) then
    raise exception 'receipts did not reconcile to their issuing center and clinic date: %', v_report;
  end if;
  if crm.get_report_payment_collections_by_center(v_admin,v_from,v_to,v_home)
      is distinct from jsonb_build_array(v_expected_home)
     or crm.get_report_payment_collections_by_center(v_ops,v_from,v_to)
      is distinct from jsonb_build_array(v_expected_care) then
    raise exception 'explicit center or assigned-center scope failed';
  end if;
  v_report := crm.get_finance_details(v_ops,jsonb_build_object(
    'from',v_day,'to',v_day,'branch',v_care,'method','upi'
  ),'reports','receipts',1,100);
  if (v_report->>'amount')::numeric is distinct from 60::numeric
     or jsonb_array_length(v_report->'rows') is distinct from 1
     or (v_report->'rows'->0->>'invoice_id')::uuid is distinct from v_care_invoice.id then
    raise exception 'receipt drill-down does not match the center and method subtotal';
  end if;
  v_report := crm.get_invoice_activity(v_care_front,jsonb_build_object(
    'from',v_day,'to',v_day,'branch',v_care
  ),1,25,'created',true);
  if (v_report->>'total')::int is distinct from 1
     or (v_report->'invoices'->0->>'id')::uuid is distinct from v_care_invoice.id
     or (v_report->'collections'->>'amount')::numeric is distinct from 140::numeric then
    raise exception 'backdated receipts did not include the cross-center invoice in the issuing center invoice list';
  end if;
  if (select sum(amount) from crm.get_daily_payment_collections(v_care_front,v_from,v_to)) is distinct from 140::numeric
     or (select sum(amount) from crm.get_daily_payment_collections(v_home_front,v_from,v_to)) is distinct from 70.75::numeric
     or exists(select 1 from crm.get_daily_payment_collections(v_care_peer,v_from,v_to)) then
    raise exception 'dashboard receipt totals did not follow issuing center and front-desk visibility';
  end if;
  if (crm.get_report_invoice_values(v_ops,v_to,v_next_day,v_care,null)->>'subtotal')::numeric is distinct from 200::numeric
     or (crm.get_report_invoice_values(v_admin,v_to,v_next_day,v_home,null)->>'subtotal')::numeric is distinct from 100::numeric then
    raise exception 'invoice values did not follow issuing center and invoice date';
  end if;
  begin
    perform crm.get_report_payment_collections_by_center(v_ops,v_from,v_to,v_home);
    raise exception 'operations user could report on an unassigned center';
  exception when insufficient_privilege then null;
  end;
  begin
    perform crm.get_report_payment_collections_by_center(gen_random_uuid(),v_from,v_to);
    raise exception 'unknown actor could run the report';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';
  if has_function_privilege('anon','crm.get_report_payment_collections_by_center(uuid,timestamptz,timestamptz,uuid)','execute')
     or has_function_privilege('authenticated','crm.get_report_payment_collections_by_center(uuid,timestamptz,timestamptz,uuid)','execute') then
    raise exception 'report exposed to direct client execution';
  end if;
end
$test$;

select 'ok 1 - payment method revenue follows the billing center, receipt date and report permissions';
rollback;
