-- Synthetic test schema ONLY. Never run against a live Supabase project.
create role anon;
create role authenticated;
create role service_role bypassrls;
create role supabase_admin;
create role supabase_auth_admin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claim.role',true),'') $$;
grant usage on schema public,auth to anon,authenticated,service_role;
create table auth.users(id uuid primary key default gen_random_uuid(),email text,raw_user_meta_data jsonb default '{}');
create table public.organisations(id uuid primary key default gen_random_uuid(),name text not null,
  email text,phone text,address text,public_slug text unique,public_request_slug text unique,invoice_payment_details text,
  timezone text default 'Europe/London',date_format text default 'DD/MM/YYYY',time_format text default '24h',
  auto_expire_certificates boolean default false,send_certificate_expiry_reminders boolean default false,certificate_expiry_reminder_days integer default 60);
create table public.profiles(id uuid primary key references auth.users(id),organisation_id uuid references public.organisations(id),full_name text,role text);
create table public.clients(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,company text,name text not null,email text,phone text,address text,notes text);
create table public.trainers(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,name text,email text,phone text,notes text);
create table public.course_templates(id uuid primary key default gen_random_uuid(),organisation_id uuid,name text,code text,default_price numeric,default_duration text,certificate_validity_years integer,duration_days integer default 1,default_start_time time,default_end_time time,notes text);
create table public.certificate_templates(id uuid primary key default gen_random_uuid(),organisation_id uuid,course_template_id uuid,name text,validity_years integer default 3,certificate_title text,certificate_body text,footer_text text,signature_name text,signature_title text,is_default boolean default false);
create table public.joining_instruction_templates(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,name text not null,subject text not null,body text not null,is_default boolean default false,archived_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
create table public.bookings(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,client_id uuid,trainer_id uuid,certificate_template_id uuid,joining_instruction_template_id uuid,
  joining_instruction_subject text,joining_instruction_body text,joining_instructions_sent_at timestamptz,
  course_name text,course_delivery_type text,client_name text,location text,date date,end_date date,start_time time,end_time time,
  booking_contact_name text,booking_contact_email text,booking_contact_phone text,price numeric,notes text,status text default 'scheduled',created_at timestamptz default now());
create table public.booking_sessions(id uuid primary key default gen_random_uuid(),organisation_id uuid,booking_id uuid references public.bookings(id) on delete cascade,session_date date not null,start_time time,end_time time,sort_order integer,unique(booking_id,sort_order));
create table public.delegates(id uuid primary key default gen_random_uuid(),organisation_id uuid,client_id uuid,booking_id uuid,full_name text,email text,phone text,notes text);
create table public.invoices(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,booking_id uuid,client_id uuid,delegate_id uuid,invoice_target_type text,recipient_name text,recipient_email text,client_name text,
  invoice_number text,amount numeric,vat_rate numeric,vat_amount numeric,total_amount numeric,due_date date,po_number text,status text default 'draft',secured_at timestamptz,sent_at timestamptz,paid_at timestamptz,created_at timestamptz default now(),unique(organisation_id,invoice_number));
create table public.booking_delegates(id uuid primary key default gen_random_uuid(),organisation_id uuid,booking_id uuid,delegate_id uuid,invoice_id uuid,unit_price numeric not null,invoice_line_description text,
  attendance_status text default 'not_marked',result_status text default 'not_assessed',attendance_notes text,register_marked_at timestamptz,unique(booking_id,delegate_id));
create table public.certificates(id uuid primary key default gen_random_uuid(),organisation_id uuid,user_id uuid,booking_id uuid,delegate_id uuid,certificate_template_id uuid,learner_name text,course_name text,certificate_number text,verification_id uuid default gen_random_uuid(),
  issue_date date,expiry_date date,status text default 'valid',certificate_emailed_at timestamptz,expiry_reminder_sent_at timestamptz,
  certificate_title text,certificate_body text,certificate_footer text,signature_name text,signature_title text,created_at timestamptz default now());
create table public.email_templates(id uuid primary key default gen_random_uuid(),organisation_id uuid,template_key text,subject text,body text);
create table public.training_requests(id uuid primary key default gen_random_uuid(),organisation_id uuid,company_name text,contact_name text,email text,phone text,course_name text,preferred_date date,learner_count integer,location text,notes text,status text default 'new',booking_id uuid,client_id uuid,created_at timestamptz default now());
create unique index certificates_verification_id_unique on public.certificates(verification_id) where verification_id is not null;
do $$ declare t record; begin for t in select tablename from pg_tables where schemaname='public' loop
  execute format('alter table public.%I enable row level security',t.tablename);
  execute format('grant all on public.%I to public,anon,authenticated,service_role',t.tablename);
end loop; end $$;
-- Production bodies/settings/grants confirmed by the owner, 2 December 2026.
create function public.verify_certificate(v_verification_id uuid) returns table(learner_name text,course_name text,issue_date date,expiry_date date,status text,certificate_number text)
  language sql security definer as $$
SELECT certificates.learner_name, certificates.course_name,
certificates.issue_date, certificates.expiry_date,
certificates.status, certificates.certificate_number
FROM certificates
WHERE certificates.verification_id = v_verification_id
LIMIT 1;
$$;
create function public.get_public_organisation_by_slug(p_slug text) returns table(id uuid,name text,public_slug text)
  language sql security definer set search_path=public as $$
SELECT organisations.id, organisations.name, organisations.public_slug
FROM organisations
WHERE organisations.public_slug = p_slug
LIMIT 1;
$$;
alter function public.verify_certificate(uuid) owner to postgres;
alter function public.get_public_organisation_by_slug(text) owner to postgres;
grant execute on function public.verify_certificate(uuid),public.get_public_organisation_by_slug(text) to public,anon,authenticated,service_role,postgres;
