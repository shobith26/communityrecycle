create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  is_recycler boolean := metadata ->> 'account_type' = 'recycler';
begin
  insert into public.profiles (id, display_name, phone, role)
  values (
    new.id,
    coalesce(nullif(trim(metadata ->> 'display_name'), ''), split_part(coalesce(new.email, ''), '@', 1), 'User'),
    coalesce(trim(metadata ->> 'phone'), ''),
    case when is_recycler then 'recycler' else 'user' end
  )
  on conflict (id) do update set
    display_name = excluded.display_name,
    phone = excluded.phone,
    role = excluded.role;

  if is_recycler then
    insert into public.recycler_applications (
      user_id,
      organization_name,
      business_type,
      service_area,
      contact_phone,
      status,
      reviewed_at
    )
    values (
      new.id,
      trim(metadata ->> 'organization_name'),
      metadata ->> 'business_type',
      trim(metadata ->> 'service_area'),
      trim(metadata ->> 'phone'),
      'approved',
      now()
    )
    on conflict (user_id) do update set
      organization_name = excluded.organization_name,
      business_type = excluded.business_type,
      service_area = excluded.service_area,
      contact_phone = excluded.contact_phone,
      status = 'approved',
      reviewed_at = now();
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

update public.profiles as profiles
set role = 'recycler'
from auth.users as users
where profiles.id = users.id
  and users.raw_user_meta_data ->> 'account_type' = 'recycler';

update public.recycler_applications as applications
set status = 'approved',
    reviewed_at = coalesce(applications.reviewed_at, now())
from auth.users as users
where applications.user_id = users.id
  and users.raw_user_meta_data ->> 'account_type' = 'recycler';

insert into public.recycler_applications (
  user_id,
  organization_name,
  business_type,
  service_area,
  contact_phone,
  status,
  reviewed_at
)
select
  users.id,
  trim(users.raw_user_meta_data ->> 'organization_name'),
  users.raw_user_meta_data ->> 'business_type',
  trim(users.raw_user_meta_data ->> 'service_area'),
  trim(users.raw_user_meta_data ->> 'phone'),
  'approved',
  now()
from auth.users as users
join public.profiles as profiles on profiles.id = users.id
where users.raw_user_meta_data ->> 'account_type' = 'recycler'
  and length(trim(coalesce(users.raw_user_meta_data ->> 'organization_name', ''))) between 2 and 120
  and users.raw_user_meta_data ->> 'business_type' in ('individual', 'business', 'nonprofit')
  and length(trim(coalesce(users.raw_user_meta_data ->> 'service_area', ''))) between 2 and 120
  and length(regexp_replace(coalesce(users.raw_user_meta_data ->> 'phone', ''), '[^0-9]', '', 'g')) between 7 and 15
on conflict (user_id) do update set
  status = 'approved',
  reviewed_at = coalesce(recycler_applications.reviewed_at, now());
