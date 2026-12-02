-- Applied 2 Dec 2026 via the Supabase connector. Created during planning; the final design stores
-- COD remittance as Website settlement lines (amount_description = 'cod') so it adds up in the
-- existing Recon tables, so this table is currently unused.
create table cod_remittances (
  id uuid primary key default gen_random_uuid(),
  courier text not null, awb text not null, order_ref text,
  cod_amount numeric not null, remitted_amount numeric, status text not null,
  delivered_on date, remitted_on date, utr text, entity text, source_file text, raw jsonb,
  uploaded_at timestamptz not null default now(),
  unique (courier, awb)
);
create index cod_remittances_awb_idx on cod_remittances(awb);
alter table cod_remittances enable row level security;
create policy cod_remittances_all on cod_remittances for all to authenticated using (true) with check (true);
