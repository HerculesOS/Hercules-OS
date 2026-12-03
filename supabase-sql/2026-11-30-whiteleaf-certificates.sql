-- Review and test locally; run manually in production only after approval.
-- No certificate artwork, customer data, qualification claims or validity periods are seeded.
begin;
alter table public.certificates alter column expiry_date drop not null;
alter table public.certificate_templates add column if not exists pdf_design text not null default 'generic' check(pdf_design in ('generic','whiteleaf-v1'));
alter table public.certificate_templates add column if not exists qualification_text text;
alter table public.certificates add column if not exists pdf_design text not null default 'generic' check(pdf_design in ('generic','whiteleaf-v1'));
alter table public.certificates add column if not exists qualification_text text;
notify pgrst,'reload schema';
commit;
