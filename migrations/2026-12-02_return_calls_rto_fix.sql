-- One-time data fix (applied 2 Dec 2026 via the Supabase connector, 94 rows).
-- RTO returns created by CallLens "Mark as return" were left in Return calls
-- (coord_state coordinating/approved) although the courier brings them back.
update returns r set coord_state = null, updated_at = now()
where r.coord_state in ('coordinating','approved') and r.return_type = 'rto'
  and exists (select 1 from dispatch_orders d where d.order_id = r.order_id and d.tracking_status = 'rto');
