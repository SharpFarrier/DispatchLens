-- Logistics bot, stage 1. Applied to production on 2026-12-24.
-- suspected_lost / suspected_lost_at / lost_at were already written by the app but never existed,
-- so those saves failed. rto_at is for the RTO claim clock (stage 2). Adds empty columns only.
alter table public.dispatch_orders
  add column if not exists suspected_lost boolean not null default false,
  add column if not exists suspected_lost_at timestamptz,
  add column if not exists lost_at timestamptz,
  add column if not exists rto_at timestamptz;
