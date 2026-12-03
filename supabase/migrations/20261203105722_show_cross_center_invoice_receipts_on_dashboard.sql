-- Use the issuing invoice's center for collections and match the front-desk
-- invoice list: a cross-center bill belongs to the staff member who raised it,
-- not to the patient chart's assignee. This does not grant payment write access.
create or replace function crm.get_daily_payment_collections(
  p_actor uuid, p_day_start timestamptz, p_day_end timestamptz
)
returns table(payment_method text, amount numeric)
language plpgsql stable security invoker set search_path = ''
as $function$
declare v_role text;
begin
  select role::text into v_role from crm.profiles where id = p_actor and is_active;
  if v_role is null or v_role not in ('admin','operations','front_office','clinical_head') then
    raise exception 'dashboard access required' using errcode = '42501';
  end if;
  if p_day_start is null or p_day_end is null or p_day_end <= p_day_start
     or p_day_end - p_day_start > interval '2 days' then
    raise exception 'dashboard day range is invalid' using errcode = '22023';
  end if;
  return query
  select ip.payment_method::text, sum(ip.amount)::numeric
  from crm.invoice_payments ip
  join crm.invoices i on i.id = ip.invoice_id
  join crm.leads l on l.id = i.lead_id
  where ip.received_at >= p_day_start and ip.received_at < p_day_end
    and i.deleted_at is null and i.status <> 'cancelled'
    and (v_role = 'admin' or exists (
      select 1 from crm.user_branches ub where ub.user_id = p_actor and ub.branch_id = i.branch_id
    ))
    and (v_role <> 'front_office' or l.assignee_id = p_actor or l.assignee_id is null
      or (i.branch_id <> l.branch_id and i.created_by = p_actor))
  group by ip.payment_method;
end
$function$;

revoke all on function crm.get_daily_payment_collections(uuid,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function crm.get_daily_payment_collections(uuid,timestamptz,timestamptz) to service_role;
