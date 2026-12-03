-- Whiteleaf Phase 1. REVIEW FIRST; run manually only after approval.
-- No emails are sent or automation enabled by this migration.
-- Existing secured snapshots describe current data, not historical PDFs.
-- Run the companion READ-ONLY preflight first. Requires the existing invoice,
-- public delegate pricing and booking session schema. Deploy together with the
-- matching Phase 1 application; see PHASE1-ROLLOUT.md for the maintenance window.
begin;

alter table public.organisations
  add column if not exists automatic_emails_enabled boolean not null default false;

-- RLS row ownership alone cannot protect one sensitive column when users have
-- table-level UPDATE grants. Guard both UPDATE and INSERT, even for org owners.
-- Only a trusted service-role JWT or a direct admin SQL session may opt in.
create or replace function public.whiteleaf_protect_automation_opt_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changing_flag boolean;
  trusted_operator boolean;
begin
  if tg_op = 'INSERT' then
    changing_flag := new.automatic_emails_enabled;
  else
    changing_flag := new.automatic_emails_enabled is distinct from old.automatic_emails_enabled;
  end if;
  trusted_operator := coalesce(auth.role() = 'service_role', false)
    or (session_user in ('postgres', 'supabase_admin')
      and auth.uid() is null and auth.role() is null);
  if changing_flag and not trusted_operator then
    raise exception 'Automatic email opt-in can only be changed by a trusted server or database administrator'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.whiteleaf_protect_automation_opt_in()
  from public, anon, authenticated;
drop trigger if exists whiteleaf_protect_automation_opt_in on public.organisations;
create trigger whiteleaf_protect_automation_opt_in
  before insert or update on public.organisations
  for each row execute function public.whiteleaf_protect_automation_opt_in();

-- Only trusted server code may claim/update recipient deliveries. Application
-- code must also require AUTOMATIC_EMAILS_ENABLED=true for scheduled sends.
-- Delivery keys identify type + source record + recipient + resend generation.
-- Unique insert claims, conditional status updates and provider idempotency keys
-- must be implemented before scheduled sending is enabled. Never blindly retry
-- an uncertain provider result or reclaim an expired lease; reconcile first.
create table if not exists public.email_deliveries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  delivery_key text not null unique,
  email_type text not null check (email_type in (
    'booking_confirmation', 'booking_reminder', 'joining_instructions',
    'invoice_email', 'certificate_email', 'certificate_expiry_reminder'
  )),
  record_id uuid not null,
  recipient_email text not null check (
    recipient_email = lower(btrim(recipient_email)) and recipient_email <> ''
  ),
  status text not null default 'pending' check (
    status in ('pending', 'sending', 'sent', 'failed', 'uncertain')
  ),
  provider_idempotency_key uuid not null default gen_random_uuid() unique,
  provider_message_id text,
  claim_token uuid,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_deliveries_sent_timestamp check (
    (status = 'sent' and sent_at is not null)
    or (status <> 'sent' and sent_at is null)
  )
);

create index if not exists email_deliveries_record_idx
  on public.email_deliveries (organisation_id, email_type, record_id);
alter table public.email_deliveries enable row level security;
revoke all on table public.email_deliveries from public, anon, authenticated;
grant select, insert, update on table public.email_deliveries to service_role;

alter table public.invoices add column if not exists secured_snapshot jsonb;

create or replace function public.whiteleaf_invoice_snapshot(p_invoice public.invoices)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  organisation_row jsonb;
  booking_row jsonb;
  client_row jsonb;
  delegate_row jsonb;
  invoice_lines jsonb;
  course_sessions jsonb;
  session_source text := 'booking_sessions';
begin
  select jsonb_build_object(
    'id', o.id, 'name', o.name, 'email', o.email, 'phone', o.phone,
    'address', to_jsonb(o)->'address',
    'invoice_payment_details', to_jsonb(o)->'invoice_payment_details',
    'date_format', to_jsonb(o)->'date_format',
    'time_format', to_jsonb(o)->'time_format',
    'timezone', to_jsonb(o)->'timezone'
  ) into organisation_row from public.organisations o
  where o.id = p_invoice.organisation_id;
  if organisation_row is null then
    raise exception 'Invoice organisation not found';
  end if;

  if p_invoice.booking_id is not null then
    select jsonb_build_object(
      'id', b.id, 'course_name', b.course_name,
      'course_delivery_type', b.course_delivery_type,
      'client_name', b.client_name, 'location', b.location,
      'date', b.date, 'end_date', b.end_date,
      'start_time', b.start_time, 'end_time', b.end_time
    ) into booking_row from public.bookings b
    where b.id = p_invoice.booking_id and b.organisation_id = p_invoice.organisation_id;
    if booking_row is null then
      raise exception 'Invoice booking must belong to the same organisation';
    end if;
    if exists (
      select 1 from public.booking_sessions s where s.booking_id = p_invoice.booking_id
        and s.organisation_id is distinct from p_invoice.organisation_id
    ) then
      raise exception 'Invoice course sessions must belong to the same organisation';
    end if;
    select jsonb_agg(jsonb_build_object(
      'session_date', s.session_date, 'start_time', s.start_time,
      'end_time', s.end_time, 'sort_order', s.sort_order
    ) order by s.session_date, s.start_time nulls last, s.sort_order)
    into course_sessions from public.booking_sessions s
    where s.booking_id = p_invoice.booking_id
      and s.organisation_id = p_invoice.organisation_id;
    if course_sessions is null then
      -- Old bookings have no session rows; preserve their legacy date range.
      session_source := 'legacy_date_range';
      select coalesce(jsonb_agg(jsonb_build_object(
        'session_date', day_value::date,
        'start_time', booking_row->'start_time', 'end_time', booking_row->'end_time',
        'sort_order', day_number
      ) order by day_value), '[]'::jsonb)
      into course_sessions
      from generate_series(
        (booking_row->>'date')::timestamp,
        coalesce(booking_row->>'end_date', booking_row->>'date')::timestamp,
        interval '1 day'
      ) with ordinality as days(day_value, day_number);
    end if;
  end if;
  if p_invoice.client_id is not null or
    (coalesce(p_invoice.invoice_target_type, 'booking') in ('booking', 'booking_client') and p_invoice.booking_id is not null) then
    select jsonb_build_object(
      'id', c.id, 'company', c.company, 'name', c.name,
      'email', c.email, 'phone', c.phone, 'address', c.address
    ) into client_row from public.clients c
    where c.id = coalesce(p_invoice.client_id,
      (select b.client_id from public.bookings b where b.id = p_invoice.booking_id
        and b.organisation_id = p_invoice.organisation_id))
      and c.organisation_id = p_invoice.organisation_id;
    if client_row is null and p_invoice.client_id is not null then
      raise exception 'Invoice client must belong to the same organisation';
    end if;
  end if;
  if p_invoice.delegate_id is not null then
    select jsonb_build_object(
      'id', d.id, 'full_name', d.full_name, 'email', d.email,
      'phone', d.phone, 'client_id', d.client_id
    ) into delegate_row from public.delegates d
    where d.id = p_invoice.delegate_id and d.organisation_id = p_invoice.organisation_id;
    if delegate_row is null then
      raise exception 'Invoice delegate must belong to the same organisation';
    end if;
  end if;

  if exists (
    select 1 from public.booking_delegates bd
    left join public.delegates d on d.id = bd.delegate_id
    where bd.invoice_id = p_invoice.id
      and (bd.organisation_id is distinct from p_invoice.organisation_id
        or (bd.delegate_id is not null and d.organisation_id is distinct from p_invoice.organisation_id)
        or bd.booking_id is distinct from p_invoice.booking_id)
  ) then
    raise exception 'Invoice lines must belong to the invoice booking and organisation';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'booking_delegate_id', bd.id, 'booking_id', bd.booking_id,
    'delegate_id', bd.delegate_id, 'learner_name', d.full_name,
    'description', coalesce(nullif(btrim(bd.invoice_line_description), ''),
      concat_ws(' - ', coalesce(nullif(d.full_name, ''), 'Unnamed Delegate'), booking_row->>'course_name')),
    'amount', bd.unit_price
  ) order by bd.id), '[]'::jsonb)
  into invoice_lines from public.booking_delegates bd
  left join public.delegates d on d.id = bd.delegate_id
  where bd.invoice_id = p_invoice.id;

  return jsonb_build_object(
    'version', 2, 'captured_at', now(), 'currency', 'GBP',
    'invoice', jsonb_build_object(
      'id', p_invoice.id, 'organisation_id', p_invoice.organisation_id,
      'invoice_number', p_invoice.invoice_number, 'created_at', p_invoice.created_at,
      'booking_id', p_invoice.booking_id, 'client_id', p_invoice.client_id,
      'delegate_id', p_invoice.delegate_id, 'invoice_target_type', p_invoice.invoice_target_type,
      'recipient_name', p_invoice.recipient_name, 'recipient_email', p_invoice.recipient_email,
      'client_name', p_invoice.client_name, 'amount', p_invoice.amount,
      'vat_rate', p_invoice.vat_rate, 'vat_amount', p_invoice.vat_amount,
      'total_amount', p_invoice.total_amount, 'due_date', p_invoice.due_date,
      'po_number', p_invoice.po_number, 'secured_at', p_invoice.secured_at,
      'status_at_securing', p_invoice.status
    ),
    'organisation', organisation_row, 'booking', booking_row,
    'client', client_row, 'delegate', delegate_row, 'line_items', invoice_lines,
    'course_sessions', coalesce(course_sessions, '[]'::jsonb),
    'session_source', case when p_invoice.booking_id is null then 'none' else session_source end
  );
end;
$$;
revoke all on function public.whiteleaf_invoice_snapshot(public.invoices)
  from public, anon, authenticated;

-- Snapshot current locked data only; historical documents cannot be recovered.
-- Invalid cross-organisation references abort this transaction for review.
-- Legacy paid invoices must remain locked even after a payment correction.
update public.invoices
set secured_at = coalesce(paid_at, created_at, now())
where status = 'paid' and secured_at is null;

update public.invoices i
set secured_snapshot = public.whiteleaf_invoice_snapshot(i)
where (i.secured_at is not null or i.status = 'paid') and i.secured_snapshot is null;

create or replace function public.whiteleaf_protect_secured_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.secured_at is not null or old.status = 'paid' then
      raise exception 'Secured or paid invoices cannot be deleted';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (old.secured_at is not null or old.status = 'paid') then
    if new.secured_at is null and old.secured_at is not null then
      raise exception 'A secured invoice cannot be unlocked';
    end if;
    if old.status = 'paid' and new.status is distinct from 'paid' then
      if auth.uid() is null or not exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.organisation_id = old.organisation_id
      ) then
        raise exception 'Payment correction requires an authenticated organisation member'
          using errcode = '42501';
      end if;
      if new.paid_at is not null
        or new.sent_at is distinct from old.sent_at
        or new.status::text is distinct from (case when old.sent_at is not null then 'sent' else 'draft' end) then
        raise exception 'Correct payment by clearing paid_at and restoring the original unpaid/sent state';
      end if;
    end if;
    if new.status = 'draft' and old.status not in ('draft', 'paid') then
      raise exception 'A secured invoice cannot be returned to draft';
    end if;
    -- Current Mark paid UI supplies a new lock timestamp; retain the original.
    new.secured_at := old.secured_at;
    if (to_jsonb(new) - array['status', 'paid_at', 'sent_at', 'updated_at'])
      is distinct from
      (to_jsonb(old) - array['status', 'paid_at', 'sent_at', 'updated_at']) then
      raise exception 'Secured invoice details and snapshot cannot be changed';
    end if;
    return new;
  end if;
  if new.secured_at is not null or new.status = 'paid' then
    new.secured_at := coalesce(new.secured_at, now());
    new.secured_snapshot := public.whiteleaf_invoice_snapshot(new);
  else
    new.secured_snapshot := null;
  end if;
  return new;
end;
$$;
revoke all on function public.whiteleaf_protect_secured_invoice()
  from public, anon, authenticated;
drop trigger if exists whiteleaf_protect_secured_invoice on public.invoices;
create trigger whiteleaf_protect_secured_invoice
  before insert or update or delete on public.invoices
  for each row execute function public.whiteleaf_protect_secured_invoice();

-- Explicit, row-locked correction path for the authenticated invoice UI.
-- SECURITY INVOKER retains existing invoice/profile RLS and UPDATE privileges.
create or replace function public.correct_invoice_payment(p_invoice_id uuid)
returns public.invoices
language plpgsql
security invoker
set search_path = ''
as $$
declare
  selected_invoice public.invoices;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select i.* into selected_invoice from public.invoices i
  where i.id = p_invoice_id and exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.organisation_id = i.organisation_id
  ) for update;
  if not found then
    raise exception 'Invoice not found or not authorised' using errcode = '42501';
  end if;
  if selected_invoice.status is distinct from 'paid' then
    raise exception 'Only a paid invoice needs payment correction';
  end if;
  -- Literal assignments also work if a live schema uses an enum for status.
  if selected_invoice.sent_at is not null then
    update public.invoices i set paid_at = null, status = 'sent'
    where i.id = selected_invoice.id returning i.* into selected_invoice;
  else
    update public.invoices i set paid_at = null, status = 'draft'
    where i.id = selected_invoice.id returning i.* into selected_invoice;
  end if;
  return selected_invoice;
end;
$$;
revoke all on function public.correct_invoice_payment(uuid) from public, anon, authenticated;
grant execute on function public.correct_invoice_payment(uuid) to authenticated;

create or replace function public.whiteleaf_protect_secured_invoice_lines()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_invoice_id uuid;
  new_invoice_id uuid;
  locked_invoice public.invoices;
begin
  if tg_op <> 'INSERT' then old_invoice_id := old.invoice_id; end if;
  if tg_op <> 'DELETE' then new_invoice_id := new.invoice_id; end if;
  if new_invoice_id is not null and not exists (
    select 1 from public.invoices i
    join public.bookings b on b.id = new.booking_id
    join public.delegates d on d.id = new.delegate_id
    where i.id = new_invoice_id
      and i.booking_id = new.booking_id
      and i.organisation_id = new.organisation_id
      and b.organisation_id = i.organisation_id
      and d.organisation_id = i.organisation_id
  ) then
    raise exception 'Invoice line must match the invoice booking and organisation';
  end if;
  if tg_op = 'UPDATE' and
    row(new.invoice_id, new.unit_price, new.invoice_line_description,
      new.delegate_id, new.booking_id, new.organisation_id)
    is not distinct from
    row(old.invoice_id, old.unit_price, old.invoice_line_description,
      old.delegate_id, old.booking_id, old.organisation_id) then
    return new; -- Attendance/results edits remain available after invoicing.
  end if;
  -- Serialise line changes with securing, in deterministic invoice order.
  for locked_invoice in
    select i.* from public.invoices i
    where i.id in (old_invoice_id, new_invoice_id)
    order by i.id for update
  loop
    if locked_invoice.secured_at is not null or locked_invoice.status = 'paid' then
      raise exception 'Secured invoice lines cannot be changed';
    end if;
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.whiteleaf_protect_secured_invoice_lines()
  from public, anon, authenticated;
drop trigger if exists whiteleaf_protect_secured_invoice_lines on public.booking_delegates;
create trigger whiteleaf_protect_secured_invoice_lines
  before insert or update or delete on public.booking_delegates
  for each row execute function public.whiteleaf_protect_secured_invoice_lines();

commit;
