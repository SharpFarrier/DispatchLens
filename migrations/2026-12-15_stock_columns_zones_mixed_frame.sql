-- King stock pilot: named rows, mixed-SKU rows, frame-link-required rows (applied 15 Dec 2026 via Supabase)
alter table public.stock_columns
  add column if not exists zone text,
  add column if not exists mixed boolean not null default false,
  add column if not exists require_frame boolean not null default false;

insert into public.stock_columns (bay, row, column_code, zone, mixed, require_frame)
values (0, 1, 'K-01', 'KING', true, true),
       (0, 2, 'K-02', 'KING', true, true)
on conflict (column_code) do nothing;
