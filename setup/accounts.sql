-- Admin → Accounts tab: girls who made an account on galcode.in.
-- Only signed-in galcode team members (is_admin) get any rows back.
-- Tickets = completed bookings made with the same email.
create or replace function public.admin_accounts()
returns table(id uuid, email text, full_name text, phone text, avatar_url text, created_at timestamptz, last_sign_in_at timestamptz, tickets bigint)
language sql stable security definer set search_path = public as $$
  select u.id, u.email::text, u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'phone', u.raw_user_meta_data->>'avatar_url', u.created_at, u.last_sign_in_at,
         (select count(*) from public.bookings b where b.status = 'complete' and lower(b.email) = lower(u.email))
  from auth.users u
  where public.is_admin()
    and (u.raw_user_meta_data->>'gc' = 'visitor' or u.raw_app_meta_data->>'provider' = 'google')
    and lower(u.email) not in (select lower(a.email) from public.admins a)
  order by u.created_at desc
$$;
revoke all on function public.admin_accounts() from public, anon;
grant execute on function public.admin_accounts() to authenticated;
