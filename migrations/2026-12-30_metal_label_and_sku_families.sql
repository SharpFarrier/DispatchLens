-- 30 Dec 2026, applied through the Supabase connector after approval.
-- 1) Box SKUs use one word for "frame only, no mattress": Metal (11 rows were "Without Mattress").
--    Only the label changes; SKU codes, descriptions, labels and stock are untouched.
update packed_skus set mattress = 'Metal' where mattress = 'Without Mattress';

-- 2) Family (packed_skus.product) → frame shape (pieces.shape) for the Pack & Map shape check.
--    Seeded from real Pack & Map links (each family has only ever been packed with one shape).
--    The product wizard adds/updates rows for new families.
create table if not exists sku_families (
  family text primary key, frame_shape text not null,
  updated_at timestamptz not null default now(), updated_by text
);
alter table sku_families enable row level security;
create policy "read sku_families"  on sku_families for select to authenticated using (true);
create policy "write sku_families" on sku_families for all to authenticated using (true) with check (true);
insert into sku_families (family, frame_shape) values
  ('Atlas','Round'), ('Aura','Round'), ('Nova','Element'), ('Avon','Metal'),
  ('Jasper','Headboard'), ('Nexon','Square'), ('Boston','Golden'), ('Base','Base'),
  ('Nesto','Nesto'), ('Oslo','Oslo'), ('Elvo','Wooden'), ('Luvo','Wooden'),
  ('Linea Grey','LG'), ('Xyra','Trolley')
on conflict (family) do nothing;
