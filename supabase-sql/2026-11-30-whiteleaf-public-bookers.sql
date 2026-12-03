-- Run after Phase 1 tenant security. No booker details are inferred or seeded.
begin;
alter table public.booking_delegates add column if not exists booker_name text;
alter table public.booking_delegates add column if not exists booker_email text;
alter table public.booking_delegates add column if not exists booker_phone text;
notify pgrst,'reload schema';
commit;
