-- Keep the previous RPC available while older app revisions are still running.
-- Return grouped JSON so large reports aren't capped by PostgREST's row limit.
create function crm.get_report_payment_collections_by_center(
  p_actor uuid, p_from timestamptz, p_to timestamptz,
  p_branch_id uuid default null
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $function$
declare
  v_role text;
  v_result jsonb;
begin
  select role::text into v_role from crm.profiles where id = p_actor and is_active;
  if v_role is null or v_role not in ('admin', 'operations', 'clinical_head') then
    raise exception 'reports access required' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from
     or p_to - p_from > interval '367 days' then
    raise exception 'report date range is invalid' using errcode = '22023';
  end if;
  if p_branch_id is not null and v_role <> 'admin' and not exists (
    select 1 from crm.user_branches ub
    where ub.user_id = p_actor and ub.branch_id = p_branch_id
  ) then
    raise exception 'branch access required' using errcode = '42501';
  end if;

  with scoped_centers as (
    select b.id, b.name, b.is_active
    from crm.branches b
    where (p_branch_id is null or b.id = p_branch_id)
      and (v_role = 'admin' or exists (
        select 1 from crm.user_branches ub
        where ub.user_id = p_actor and ub.branch_id = b.id
      ))
  ), daily_receipts as (
    select i.branch_id, (ip.received_at at time zone 'Asia/Kolkata')::date as day,
      ip.payment_method::text as method, sum(ip.amount) as amount
    from crm.invoice_payments ip
    join crm.invoices i on i.id = ip.invoice_id
    join scoped_centers b on b.id = i.branch_id
    where ip.received_at >= p_from and ip.received_at < p_to
      and i.deleted_at is null and i.status <> 'cancelled'
    group by 1, 2, 3
  ), center_receipts as (
    select branch_id, jsonb_agg(
      jsonb_build_object('day', day, 'method', method, 'amount', amount)
      order by day, method
    ) as receipts
    from daily_receipts
    group by branch_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'branch_id', b.id, 'branch_name', b.name, 'receipts', coalesce(r.receipts, '[]'::jsonb)
  ) order by b.name, b.id), '[]'::jsonb)
  into v_result
  from scoped_centers b
  left join center_receipts r on r.branch_id = b.id
  where b.is_active or r.branch_id is not null or b.id = p_branch_id;

  return v_result;
end
$function$;

revoke all on function crm.get_report_payment_collections_by_center(uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function crm.get_report_payment_collections_by_center(uuid, timestamptz, timestamptz, uuid)
  to service_role;

notify pgrst, 'reload schema';
