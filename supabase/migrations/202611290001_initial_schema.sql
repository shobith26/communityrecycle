create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  phone text not null,
  role text not null default 'user' check (role in ('user', 'recycler')),
  created_at timestamptz not null default now()
);

create table if not exists public.material_prices (
  material text primary key check (material in ('plastic', 'paper', 'metal', 'glass', 'ewaste')),
  rate_per_kg numeric(10, 2) not null check (rate_per_kg >= 0),
  updated_by uuid references public.profiles (id),
  updated_at timestamptz not null default now()
);

create table if not exists public.pickups (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id),
  recycler_id uuid references public.profiles (id),
  waste_type text not null check (waste_type in ('plastic', 'paper', 'metal', 'glass', 'ewaste')),
  weight numeric(10, 2) not null check (weight > 0),
  pickup_date date not null,
  address text not null check (length(trim(address)) > 0),
  notes text not null default '',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status = 'pending' or recycler_id is not null)
);

create unique index if not exists pickups_one_active_per_owner
  on public.pickups (owner_id)
  where status in ('pending', 'accepted');

create table if not exists public.user_locations (
  owner_id uuid primary key references public.profiles (id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  pickup_id uuid not null references public.pickups (id) on delete cascade,
  sender_id uuid not null references public.profiles (id),
  body text not null check (length(trim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  pickup_id uuid references public.pickups (id) on delete set null,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create or replace function public.current_user_is_recycler()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'recycler'
  );
$$;

revoke all on function public.current_user_is_recycler() from public;
grant execute on function public.current_user_is_recycler() to authenticated;

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, phone, role)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1)),
    coalesce(trim(new.raw_user_meta_data ->> 'phone'), ''),
    'user'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_pickups_updated_at on public.pickups;
create trigger set_pickups_updated_at
  before update on public.pickups
  for each row execute function public.set_updated_at();

drop trigger if exists set_prices_updated_at on public.material_prices;
create trigger set_prices_updated_at
  before update on public.material_prices
  for each row execute function public.set_updated_at();

drop trigger if exists set_locations_updated_at on public.user_locations;
create trigger set_locations_updated_at
  before update on public.user_locations
  for each row execute function public.set_updated_at();

create or replace function public.validate_pickup_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = old.status then
    return new;
  end if;

  if not public.current_user_is_recycler()
     or new.recycler_id is distinct from (select auth.uid()) then
    raise exception 'Only an assigned recycler can change pickup status.';
  end if;

  if old.status = 'pending' and new.status in ('accepted', 'cancelled') then
    return new;
  end if;

  if old.status = 'accepted'
     and old.recycler_id = (select auth.uid())
     and new.status in ('completed', 'cancelled') then
    return new;
  end if;

  raise exception 'Invalid pickup status transition.';
end;
$$;

drop trigger if exists validate_pickup_status_change on public.pickups;
create trigger validate_pickup_status_change
  before update of status on public.pickups
  for each row execute function public.validate_pickup_status_change();

create or replace function public.notify_pickup_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications (recipient_id, pickup_id, title, body)
    values (new.owner_id, new.id, 'Pickup booked', 'Your pickup request was submitted.');

    insert into public.notifications (recipient_id, pickup_id, title, body)
    select id, new.id, 'New pickup request', 'A user submitted a pickup request.'
    from public.profiles
    where role = 'recycler';
  elsif new.status is distinct from old.status then
    insert into public.notifications (recipient_id, pickup_id, title, body)
    values (
      new.owner_id,
      new.id,
      'Pickup ' || new.status,
      'Your pickup request status is now ' || new.status || '.'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists notify_pickup_changes on public.pickups;
create trigger notify_pickup_changes
  after insert or update of status on public.pickups
  for each row execute function public.notify_pickup_changes();

alter table public.profiles enable row level security;
alter table public.material_prices enable row level security;
alter table public.pickups enable row level security;
alter table public.user_locations enable row level security;
alter table public.messages enable row level security;
alter table public.notifications enable row level security;

drop policy if exists "Profiles visible to owner and assigned recyclers" on public.profiles;
create policy "Profiles visible to owner and assigned recyclers"
  on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or (
      (select public.current_user_is_recycler())
      and exists (select 1 from public.pickups where owner_id = profiles.id)
    )
  );

drop policy if exists "Prices visible to signed-in users" on public.material_prices;
create policy "Prices visible to signed-in users"
  on public.material_prices for select to authenticated
  using (true);

drop policy if exists "Recyclers add prices" on public.material_prices;
create policy "Recyclers add prices"
  on public.material_prices for insert to authenticated
  with check ((select public.current_user_is_recycler()) and updated_by = (select auth.uid()));

drop policy if exists "Recyclers update prices" on public.material_prices;
create policy "Recyclers update prices"
  on public.material_prices for update to authenticated
  using ((select public.current_user_is_recycler()))
  with check ((select public.current_user_is_recycler()) and updated_by = (select auth.uid()));

drop policy if exists "Owners and recyclers view pickups" on public.pickups;
create policy "Owners and recyclers view pickups"
  on public.pickups for select to authenticated
  using (owner_id = (select auth.uid()) or (select public.current_user_is_recycler()));

drop policy if exists "Users create their own pending pickups" on public.pickups;
create policy "Users create their own pending pickups"
  on public.pickups for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and not (select public.current_user_is_recycler())
    and status = 'pending'
    and recycler_id is null
  );

drop policy if exists "Recyclers manage pickup status" on public.pickups;
create policy "Recyclers manage pickup status"
  on public.pickups for update to authenticated
  using ((select public.current_user_is_recycler()))
  with check (
    (select public.current_user_is_recycler())
    and recycler_id = (select auth.uid())
  );

drop policy if exists "Owners and recyclers view locations" on public.user_locations;
create policy "Owners and recyclers view locations"
  on public.user_locations for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (
      (select public.current_user_is_recycler())
      and exists (
        select 1 from public.pickups
        where owner_id = user_locations.owner_id
          and status in ('pending', 'accepted')
      )
    )
  );

drop policy if exists "Users share their own location" on public.user_locations;
create policy "Users share their own location"
  on public.user_locations for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and not (select public.current_user_is_recycler())
  );

drop policy if exists "Users update their own location" on public.user_locations;
create policy "Users update their own location"
  on public.user_locations for update to authenticated
  using (
    owner_id = (select auth.uid())
    and not (select public.current_user_is_recycler())
  )
  with check (
    owner_id = (select auth.uid())
    and not (select public.current_user_is_recycler())
  );

drop policy if exists "Pickup participants read messages" on public.messages;
create policy "Pickup participants read messages"
  on public.messages for select to authenticated
  using (
    exists (
      select 1
      from public.pickups
      where pickups.id = messages.pickup_id
        and (pickups.owner_id = (select auth.uid()) or (select public.current_user_is_recycler()))
    )
  );

drop policy if exists "Pickup participants send messages" on public.messages;
create policy "Pickup participants send messages"
  on public.messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and exists (
      select 1
      from public.pickups
      where pickups.id = messages.pickup_id
        and (pickups.owner_id = (select auth.uid()) or (select public.current_user_is_recycler()))
    )
  );

drop policy if exists "Users read their notifications" on public.notifications;
create policy "Users read their notifications"
  on public.notifications for select to authenticated
  using (recipient_id = (select auth.uid()));

drop policy if exists "Users mark their notifications read" on public.notifications;
create policy "Users mark their notifications read"
  on public.notifications for update to authenticated
  using (recipient_id = (select auth.uid()))
  with check (recipient_id = (select auth.uid()));

grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant select on public.material_prices to authenticated;
grant insert, update on public.material_prices to authenticated;
grant select, insert on public.pickups to authenticated;
grant update (status, recycler_id, updated_at) on public.pickups to authenticated;
grant select, insert on public.user_locations to authenticated;
grant update (owner_id, latitude, longitude, updated_at) on public.user_locations to authenticated;
grant select, insert on public.messages to authenticated;
grant select, update (read_at) on public.notifications to authenticated;

do $$
declare
  table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['pickups', 'material_prices', 'user_locations', 'messages', 'notifications']
    loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = table_name
      ) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end;
$$;
