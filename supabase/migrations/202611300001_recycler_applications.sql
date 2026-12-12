create table if not exists public.recycler_applications (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  organization_name text not null
    check (length(trim(organization_name)) between 2 and 120),
  business_type text not null
    check (business_type in ('individual', 'business', 'nonprofit')),
  service_area text not null
    check (length(trim(service_area)) between 2 and 120),
  contact_phone text not null
    check (length(regexp_replace(contact_phone, '[^0-9]', '', 'g')) between 7 and 15),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.recycler_applications enable row level security;

drop policy if exists "Applicants view their own recycler application"
  on public.recycler_applications;
create policy "Applicants view their own recycler application"
  on public.recycler_applications
  for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.recycler_applications to authenticated;

create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  insert into public.profiles (id, display_name, phone, role)
  values (
    new.id,
    coalesce(nullif(trim(metadata ->> 'display_name'), ''), split_part(new.email, '@', 1)),
    coalesce(trim(metadata ->> 'phone'), ''),
    'user'
  )
  on conflict (id) do nothing;

  if metadata ->> 'account_type' = 'recycler' then
    insert into public.recycler_applications (
      user_id,
      organization_name,
      business_type,
      service_area,
      contact_phone
    )
    values (
      new.id,
      trim(metadata ->> 'organization_name'),
      metadata ->> 'business_type',
      trim(metadata ->> 'service_area'),
      trim(metadata ->> 'phone')
    )
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

insert into public.recycler_applications (
  user_id,
  organization_name,
  business_type,
  service_area,
  contact_phone
)
select
  users.id,
  trim(users.raw_user_meta_data ->> 'organization_name'),
  users.raw_user_meta_data ->> 'business_type',
  trim(users.raw_user_meta_data ->> 'service_area'),
  trim(users.raw_user_meta_data ->> 'phone')
from auth.users as users
join public.profiles as profiles on profiles.id = users.id
where users.raw_user_meta_data ->> 'account_type' = 'recycler'
  and profiles.role = 'user'
  and length(trim(coalesce(users.raw_user_meta_data ->> 'organization_name', ''))) between 2 and 120
  and users.raw_user_meta_data ->> 'business_type' in ('individual', 'business', 'nonprofit')
  and length(trim(coalesce(users.raw_user_meta_data ->> 'service_area', ''))) between 2 and 120
  and length(regexp_replace(coalesce(users.raw_user_meta_data ->> 'phone', ''), '[^0-9]', '', 'g')) between 7 and 15
on conflict (user_id) do nothing;
