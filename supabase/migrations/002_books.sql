begin;

-- Retain revision checks and block older clients from overwriting a workspace at a newer revision.
create function public.pocketpilot_guard_books() returns trigger
language plpgsql set search_path = ''
as $$
declare
  previous jsonb;
  incoming jsonb := new.ledger -> 'workspace';
  live_ids jsonb;
  old_live_ids jsonb;
  deleted_ids jsonb;
begin
  if tg_op = 'UPDATE' then previous := old.ledger -> 'workspace'; end if;
  if incoming is null and previous is null then return new; end if;
  if jsonb_typeof(incoming) is distinct from 'object' or
     jsonb_typeof(incoming -> 'bookId') is distinct from 'string' or
     jsonb_typeof(incoming -> 'archives') is distinct from 'array' or
     jsonb_typeof(incoming -> 'deletedBookIds') is distinct from 'array' or
     jsonb_typeof(incoming -> 'members') is distinct from 'array' or
     jsonb_typeof(incoming -> 'paymentMethods') is distinct from 'array' or
     coalesce(incoming ->> 'mode', '') not in ('individual', 'family') then
    raise exception 'A PocketPilot workspace requires the current app version' using errcode = '23514';
  end if;
  deleted_ids := incoming -> 'deletedBookIds';
  live_ids := jsonb_build_array(incoming -> 'bookId') ||
    coalesce((select jsonb_agg(entry -> 'id') from jsonb_array_elements(incoming -> 'archives') entry), '[]'::jsonb);
  if exists (
    select from jsonb_array_elements(live_ids || deleted_ids) as item(id)
    group by id having count(*) > 1 or jsonb_typeof(id) is distinct from 'string'
  ) then
    raise exception 'Repeated, invalid, or cleared PocketPilot book' using errcode = '23514';
  end if;
  if previous is not null then
    old_live_ids := jsonb_build_array(previous -> 'bookId') ||
      coalesce((select jsonb_agg(entry -> 'id') from jsonb_array_elements(previous -> 'archives') entry), '[]'::jsonb);
    if not (deleted_ids @> (previous -> 'deletedBookIds')) or
       not ((live_ids || deleted_ids) @> old_live_ids) then
      raise exception 'PocketPilot book history or deletion markers would be lost' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.pocketpilot_guard_books() from public, anon, authenticated;
create trigger pocketpilot_books_guard before insert or update on public.pocketpilot_ledgers
for each row execute function public.pocketpilot_guard_books();

create function public.pocketpilot_save_workspace(
  expected_owner uuid, expected_revision integer, operation uuid, snapshot jsonb
) returns jsonb
language sql set search_path = ''
as $$
  select public.pocketpilot_save_ledger(expected_owner, expected_revision, operation, snapshot)
$$;

revoke all on function public.pocketpilot_save_workspace(uuid, integer, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.pocketpilot_save_workspace(uuid, integer, uuid, jsonb) to authenticated;

commit;
