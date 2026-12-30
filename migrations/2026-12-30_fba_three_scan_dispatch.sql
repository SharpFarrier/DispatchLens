-- FBA dispatch: 3 scans per box (Amazon box label, our box label, FNSKU)
create table if not exists public.fba_fnsku_map (
  fnsku text primary key,
  amazon_sku text, asin text, master_sku text,
  source text, updated_at timestamptz default now(), updated_by text
);
alter table public.fba_fnsku_map enable row level security;
create policy "fba_fnsku_map authenticated all" on public.fba_fnsku_map
  for all to authenticated using (true) with check (true);

alter table public.fba_shipments
  add column if not exists expected_boxes int,
  add column if not exists amazon_shipment_id text;

alter table public.packed_units
  add column if not exists fba_box_label text,
  add column if not exists fba_fnsku text;
create unique index if not exists packed_units_fba_box_label_uq
  on public.packed_units(fba_box_label) where fba_box_label is not null;
