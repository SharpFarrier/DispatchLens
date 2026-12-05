-- Return journey: save who did each step and when (applied 5 Dec 2026 via Supabase)
alter table public.returns
  add column if not exists approved_at       timestamptz,
  add column if not exists approved_by       text,
  add column if not exists pickup_booked_at  timestamptz,
  add column if not exists pickup_booked_by  text,
  add column if not exists rejected_by       text;

create index if not exists returns_created_at_idx on public.returns (created_at);
create index if not exists returns_coord_state_idx on public.returns (coord_state);
