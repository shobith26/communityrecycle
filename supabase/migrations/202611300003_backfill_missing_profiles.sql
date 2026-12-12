insert into public.profiles (id, display_name, phone, role)
select
  users.id,
  coalesce(
    nullif(trim(users.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(coalesce(users.email, ''), '@', 1), ''),
    'User'
  ),
  coalesce(trim(users.raw_user_meta_data ->> 'phone'), ''),
  'user'
from auth.users as users
left join public.profiles as profiles on profiles.id = users.id
where profiles.id is null
on conflict (id) do nothing;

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
