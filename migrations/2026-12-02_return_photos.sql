-- Return photos (applied 2 Dec 2026 via the Supabase connector).
-- One row per photo: taken at approval (CallLens) or at inspection (RTO Treatment).
-- Replaces rto_inspection_photos, whose bigint return_id could never match returns.id (uuid).
create table return_photos (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references returns(id) on delete cascade,
  stage text not null check (stage in ('approval','inspection')),
  path text not null,
  slot smallint,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);
create index return_photos_return_idx on return_photos(return_id);
alter table return_photos enable row level security;
create policy return_photos_all on return_photos for all to authenticated using (true) with check (true);
