-- Recon overview: what was done about each problem order (applied 9 Dec 2026 via Supabase)
create table if not exists public.recon_claims (
  order_id   text primary key,
  action     text not null default 'open'
             check (action in ('open', 'claim_raised', 'recovered', 'written_off', 'not_an_issue')),
  amount     numeric,          -- amount recovered, if any
  note       text,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.recon_claims enable row level security;
create policy recon_claims_auth_all on public.recon_claims
  for all to authenticated using (true) with check (true);
