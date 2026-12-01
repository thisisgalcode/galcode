-- galcode invite-only events
-- Run once in Supabase -> SQL Editor. Safe to run again.
--
--  * events.invite_only      the "Invite only" switch in admin -> Events
--  * invite_applications     applications from the event page form (name, number, email, Instagram, why)
--  * invite_rules            the auto-approve words and the "hold for me" words (one row)
--
-- Visitors never touch these tables directly: applying and checking go through /api/invites
-- (server, service key). Only signed-in galcode team members (is_admin) can read or change them.

alter table public.events add column if not exists invite_only boolean not null default false;

create table if not exists public.invite_applications (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.events(id) on delete cascade,
  name        text not null,
  phone       text not null,                 -- +91XXXXXXXXXX
  email       text not null,
  instagram   text not null default '',
  why         text not null default '',
  status      text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  auto        boolean not null default false, -- approved by the word rules
  matched     text[] not null default '{}',   -- approve words found in her answer
  flags       text[] not null default '{}',   -- "hold for me" words found in her answer
  token       uuid not null default gen_random_uuid() unique, -- her private "view event details" link
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  emailed_at  timestamptz,
  unique (event_id, phone)
);

create index if not exists invite_apps_phone_idx on public.invite_applications (phone);
create index if not exists invite_apps_created_idx on public.invite_applications (created_at desc);

grant select, update, delete on public.invite_applications to authenticated;
alter table public.invite_applications enable row level security;
drop policy if exists "admins manage invite applications" on public.invite_applications;
create policy "admins manage invite applications" on public.invite_applications
  for all using (public.is_admin()) with check (public.is_admin());

create table if not exists public.invite_rules (
  id             int primary key default 1 check (id = 1),
  auto_approve   boolean not null default true,
  approve_words  text[] not null default '{}',
  hold_words     text[] not null default '{}',
  updated_at     timestamptz not null default now()
);
insert into public.invite_rules (id) values (1) on conflict (id) do nothing;

grant select, insert, update on public.invite_rules to authenticated;
alter table public.invite_rules enable row level security;
drop policy if exists "admins manage invite rules" on public.invite_rules;
create policy "admins manage invite rules" on public.invite_rules
  for all using (public.is_admin()) with check (public.is_admin());
