-- Applied 3 Dec 2026 via the Supabase connector. "Atlas" was a duplicate of "Round Bed"
-- (same Round shape, showed as two "Round" cards). 50 pieces + 1 coating line moved; Atlas switched off.
update pieces        set product_id = '33925240-299d-45d7-a17e-66399fb67ae5' where product_id = '0735de2f-9246-47b2-849c-1793b5999b5b';
update coating_items set product_id = '33925240-299d-45d7-a17e-66399fb67ae5' where product_id = '0735de2f-9246-47b2-849c-1793b5999b5b';
update product_variants set is_active = false where product_id = '0735de2f-9246-47b2-849c-1793b5999b5b';
update products set is_active = false where id = '0735de2f-9246-47b2-849c-1793b5999b5b';
