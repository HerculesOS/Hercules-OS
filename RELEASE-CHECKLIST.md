# Application Release Checklist

This application requires the eight schema migrations below. They are manually
applied SQL, NOT deployment/build hooks. Do not rerun already committed migrations
or execute every file in supabase-sql indiscriminately.

## Applied Schema Contract

1. 2026-11-29-phase-1-email-security.sql
2. 2026-11-29-phase-1-tenant-security.sql
3. 2026-11-30-whiteleaf-migration.sql
4. 2026-11-30-whiteleaf-certificates.sql
5. 2026-11-30-whiteleaf-public-bookers.sql
6. 2026-12-02-booking-reserved-places.sql
7. 2026-12-02-course-catalogue-trainers.sql
8. 2026-12-02-public-rpc-hardening.sql

Contracts include authenticated/scoped email endpoints, server-only delivery
tracking, immutable v2 invoice snapshots, protected organisation membership,
atomic signup, historical invoice references, reserved places, course validity,
catalogue metadata and named composite booking-session relationships.

## Release Contents

Ship application/helpers, package manifests/lockfile, reviewed SQL and read-only
verification helpers, synthetic tests, and the approved metadata-free print PNG.
Do not ship .env files, credentials, customer reports, backups, completed customer
PDFs, private handovers, local migration-analysis utilities or the original Canva
PNG master. The master contains creator/account metadata. It is not used by the
renderer; only public/certificate-backgrounds/whiteleaf-print.png is required.

Local build outputs are generated with dummy credentials for safety. Do NOT upload
those .next artifacts or deploy them with --prebuilt. Vercel must rebuild the Git
revision using the correct environment-specific configuration.

## Configuration Names

NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, EMAIL_FROM, NEXT_PUBLIC_SITE_URL,
CRON_SECRET, AUTOMATIC_EMAILS_ENABLED=false; optional EMAIL_REPLY_TO.

Server-only keys must never have NEXT_PUBLIC prefixes. Keep scheduled emails off
globally and for every organisation. vercel.json still declares two schedules;
check their state after deployment. Disabled automatic sending does NOT block
authenticated manual sends or Supabase Auth SMTP.

## Validation And Acceptance

- Run npm test, npx tsc --noEmit and npm run build against an isolated/dummy setup.
  Database/provider tests use synthetic fixtures; no production credentials.
- All staged files must pass privacy/secret review and git diff --cached --check.
- Production original-value fingerprints do not include secured_at/secured_snapshot.
  Separately confirm original non-null locks/snapshots are unchanged and backfilled
  snapshots match original financials/recipients/payment details/lines/sessions.
  Backfilled snapshots represent migration-time records, not historical PDF proof.
- Keep Vercel All Deployments protection active during acceptance. An intentionally
  disabled Supabase Data API prevents normal application operation; the owner must
  enable it in a separate controlled step when ready, not via this repository.
- Do not enable new signups until the owner approves testing. Recovery, manual
  sending, public requests and public certificate verification require explicit
  protected acceptance; do not use customer mailboxes for test sends.
- Any later Preview must have protected access and isolated test configuration.
  Do not push a preview-triggering branch with production credentials attached.

## Deployment Boundary

Confirm Vercel's configured Production Branch before pushing. If it is main, an
approved push to origin/main should trigger its Git-connected production build;
do not also run an unrelated CLI production deployment. Inspect the deployed
revision/build result in Vercel. Do not relax protection, enable Data API/signup,
enable scheduled sends or modify production merely because a build passed.

Database migrations and application release are separate operations. An old app
rollback is not necessarily compatible with this schema. On failure retain
protection and coordinate a reviewed forward fix or database/application recovery.
