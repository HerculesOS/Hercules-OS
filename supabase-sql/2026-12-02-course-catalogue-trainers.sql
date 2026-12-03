-- REVIEW / ISOLATED TEST ONLY. Run after the six pending Whiteleaf migrations.
-- No source/customer rows, qualifications, identities or emails are seeded.
begin;
alter table public.course_templates add column if not exists default_price numeric;
alter table public.course_templates add column if not exists default_duration text;
alter table public.course_templates add column if not exists certificate_validity_years integer;
alter table public.course_templates add column if not exists timezone text not null default 'Europe/London';
alter table public.course_templates add column if not exists capacity integer check(capacity >= 0);
alter table public.course_templates add column if not exists source_status text;
alter table public.course_templates add column if not exists catalogue_status text not null default 'unknown' check(catalogue_status in('active','archived','unknown'));
alter table public.course_templates add column if not exists certificate_text_1 text;
alter table public.course_templates add column if not exists certificate_text_2 text;
alter table public.trainers add column if not exists source_status text;
alter table public.trainers add column if not exists catalogue_status text not null default 'unknown' check(catalogue_status in('active','inactive','unknown'));
-- Existing tenant-scoped CRUD/RLS remains unchanged. No login accounts are created.
notify pgrst,'reload schema';
commit;
