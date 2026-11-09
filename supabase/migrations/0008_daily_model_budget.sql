-- R2.1: a hard per-day ceiling on model spend, checked under the same per-workspace lock as the monthly budget.
-- Open reservations count against it, so concurrent calls cannot jointly exceed the cap.
-- The day is the UTC day. Amounts are in the same unit as the rest of the ledger.
create or replace function app_budget_reserve_daily(p_ws uuid, p_id uuid, p_amount numeric, p_daily_cap numeric, p_ttl_s int default 120) returns boolean
language plpgsql security definer set search_path = public as $$
declare spent numeric; held numeric;
begin
  perform app_budget_assert(p_ws);
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 4242));
  perform app_budget_sweep(p_ws);
  -- a retry of an existing reservation is already counted: app_budget_reserve decides whether it is valid
  if not exists (select 1 from budget_reservations where id = p_id) then
    select coalesce(sum(cost_eur), 0) into spent from cost_events
      where workspace_id = p_ws and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
    select coalesce(sum(amount_eur), 0) into held from budget_reservations where workspace_id = p_ws and settled_at is null;
    if spent + held + p_amount > p_daily_cap then return false; end if;
  end if;
  return app_budget_reserve(p_ws, p_id, p_amount, p_ttl_s);
end $$;
revoke execute on function app_budget_reserve_daily(uuid, uuid, numeric, numeric, int) from public, anon;
grant execute on function app_budget_reserve_daily(uuid, uuid, numeric, numeric, int) to authenticated, aaf_service;
