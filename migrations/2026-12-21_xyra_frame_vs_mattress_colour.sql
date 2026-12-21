-- Xyra: the Black/Brown choice is the MATTRESS colour, not the frame colour (21 Dec 2026).
-- Every Xyra (Trolley) frame is Black, so frame colour = Black for both SKUs; Black/Brown moves to clothcolor
-- (shown as "Mattress Colour" in Generate). Fixes Pack & Map refusing Brown Xyra boxes (frame Black ≠ SKU Brown).
-- SKU codes and existing labels unchanged. Applied through the Supabase connector after approval.
update packed_skus set fcolor = 'Black', clothcolor = 'Black' where sku = 'L3-B-BL-TR-3';
update packed_skus set fcolor = 'Black', clothcolor = 'Brown', descr = 'Xyra Ortho Tri-Brown-3x6' where sku = 'L3-B-BR-TR-3';
