-- R1.6: app_budget_reserve returned true on an id conflict without holding any budget, so a reused id could authorise a model call for free.
-- A true result now always means this id holds this amount, in this workspace, right now:
--   new id                                  budget check, then the hold is inserted
--   retry of the same open reservation      true, nothing added, even when the budget is fully committed (the hold is already counted)
--   any other use of an existing id         refused: another workspace, a different amount, or already settled, released or expired
create or replace function app_budget_reserve(p_ws uuid, p_id uuid, p_amount numeric, p_ttl_s int default 120) returns boolean
language plpgsql security definer set search_path = public as $$
declare b numeric; spent numeric; held numeric; existing budget_reservations%rowtype; inserted int;
begin
  perform app_budget_assert(p_ws);
  perform pg_advisory_xact_lock(hashtextextended(p_ws::text, 4242));
  perform app_budget_sweep(p_ws);
  select * into existing from budget_reservations where id = p_id;
  if found then
    if existing.workspace_id = p_ws and existing.amount_eur = p_amount and existing.settled_at is null then return true; end if;
    raise exception 'budget reservation id conflict' using errcode = '23505';
  end if;
  select monthly_budget_eur into b from workspaces where id = p_ws;
  if b is null then raise exception 'unknown workspace'; end if;
  select coalesce(sum(cost_eur), 0) into spent from cost_events where workspace_id = p_ws and created_at >= date_trunc('month', now());
  select coalesce(sum(amount_eur), 0) into held from budget_reservations where workspace_id = p_ws and settled_at is null;
  if spent + held + p_amount > b then return false; end if;
  insert into budget_reservations(id, workspace_id, amount_eur, expires_at) values (p_id, p_ws, p_amount, now() + make_interval(secs => p_ttl_s))
    on conflict (id) do nothing;
  -- The advisory lock is per workspace, so another workspace can win this id between the lookup and the insert.
  get diagnostics inserted = row_count;
  if inserted <> 1 then raise exception 'budget reservation id conflict' using errcode = '23505'; end if;
  return true;
end $$;
