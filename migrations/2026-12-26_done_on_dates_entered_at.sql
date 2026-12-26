-- "Received on" / "Coated on" dates (26 Dec 2026).
-- created_at now holds the day the work was actually done (picked in the app, up to 15 days back);
-- entered_at keeps the real moment it was keyed in, so late entries can be spotted.
-- Applied through the Supabase connector after approval, in two steps.

-- Step 1: new column
alter table shipments        add column if not exists entered_at timestamptz not null default now();
alter table shipment_items   add column if not exists entered_at timestamptz not null default now();
alter table coating_trolleys add column if not exists entered_at timestamptz not null default now();
alter table coating_items    add column if not exists entered_at timestamptz not null default now();

-- Step 2: existing rows were entered when they were created
update shipments        set entered_at = created_at;
update shipment_items   set entered_at = created_at;
update coating_trolleys set entered_at = created_at;
update coating_items    set entered_at = created_at;
