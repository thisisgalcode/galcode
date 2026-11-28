-- Spots per event, shown on galcode.in/events as "12/15 booked".
-- Both are typed in by hand in admin (Events → edit → Tickets).
alter table public.events add column if not exists spots_total integer;
alter table public.events add column if not exists spots_booked integer;
