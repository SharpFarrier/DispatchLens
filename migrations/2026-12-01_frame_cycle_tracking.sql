-- Frame cycle tracking (applied to production 1 Dec 2026 via the Supabase connector).
-- A frame keeps its original barcode for life; each return + recoat/repair starts a new cycle.

-- A. Additive schema
alter table pieces
  add column if not exists cycle int not null default 1,
  add column if not exists recoat_tag text,
  add column if not exists returned_at timestamptz,
  add column if not exists scrapped_at timestamptz;

alter table returns
  add column if not exists piece_id uuid references pieces(id),
  add column if not exists frame_barcode text,
  add column if not exists recoated_at timestamptz,
  add column if not exists recoat_trolley_id uuid references coating_trolleys(id),
  add column if not exists recoat_tag text,
  add column if not exists repacked_at timestamptz,
  add column if not exists repacked_barcode text,
  add column if not exists closed_untracked_at timestamptz;

create table if not exists piece_events (
  id uuid primary key default gen_random_uuid(),
  piece_id uuid not null references pieces(id),
  barcode text not null,
  cycle int not null default 1,
  event text not null,   -- returned | inspected | repaired | recoated | packed | scrapped
  return_id uuid references returns(id),
  trolley_id uuid references coating_trolleys(id),
  tag_no text,
  note text,
  actor text,
  created_at timestamptz not null default now()
);
create index if not exists piece_events_piece_idx on piece_events(piece_id, created_at);
create index if not exists returns_piece_idx on returns(piece_id);
alter table piece_events enable row level security;
create policy piece_events_all on piece_events for all to authenticated using (true) with check (true);

-- B. One-time clean-up: returns inspected before 23 Nov 2026 were repaired and sold
-- without the system tracking it. Stamped closed (534 returns, 530 reservations).
update returns set closed_untracked_at = now()
where treatment_state in ('routed_raw','routed_coated','routed_touchup')
  and coalesce(inspected_at, updated_at) < '2026-11-23'
  and closed_untracked_at is null;

update returns_reservations rr set status = 'closed_untracked', updated_at = now()
from returns r
where r.id = rr.return_id and r.closed_untracked_at is not null and rr.status = 'reserved';
