begin;

create table public.pocketpilot_ledgers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision integer not null check (revision > 0),
  ledger jsonb not null check (
    jsonb_typeof(ledger) = 'object'
    and coalesce(jsonb_typeof(ledger -> 'history') = 'array', false)
    and ledger ? 'currentCycle'
    and octet_length(ledger::text) <= 2097152
  ),
  operation_id uuid not null,
  updated_at timestamptz not null default now()
);

alter table public.pocketpilot_ledgers enable row level security;
revoke all on public.pocketpilot_ledgers from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.pocketpilot_ledgers to authenticated;
create policy read_own_ledger on public.pocketpilot_ledgers
  for select to authenticated using ((select auth.uid()) = user_id);

create function public.pocketpilot_save_ledger(
  expected_owner uuid, expected_revision integer, operation uuid, snapshot jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  saved public.pocketpilot_ledgers;
begin
  if owner_id is null or owner_id is distinct from expected_owner then
    raise exception 'Authentication does not match the ledger owner' using errcode = '42501';
  end if;
  if expected_revision is null or expected_revision < 0 or operation is null then
    raise exception 'Invalid synchronization request' using errcode = '22023';
  end if;
  if expected_revision = 0 then
    insert into public.pocketpilot_ledgers (user_id, revision, ledger, operation_id)
      values (owner_id, 1, snapshot, operation)
      on conflict (user_id) do nothing returning * into saved;
  else
    update public.pocketpilot_ledgers
      set ledger = snapshot, revision = revision + 1, operation_id = operation,
          updated_at = now()
      where user_id = owner_id and revision = expected_revision and operation_id <> operation
      returning * into saved;
  end if;
  if saved.user_id is null then
    select * into saved from public.pocketpilot_ledgers where user_id = owner_id;
    if saved.operation_id is distinct from operation or saved.ledger is distinct from snapshot then
      return jsonb_build_object('conflict', true);
    end if;
  end if;
  return jsonb_build_object('revision', saved.revision, 'updated_at', saved.updated_at);
end;
$$;

revoke all on function public.pocketpilot_save_ledger(uuid, integer, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.pocketpilot_save_ledger(uuid, integer, uuid, jsonb) to authenticated;
commit;
