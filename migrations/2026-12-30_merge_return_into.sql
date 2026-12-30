-- Merge a received (unmapped) return onto the order's existing return in one transaction.
-- Moves piece_events + return_photos, copies warehouse/inspection/repack fields, deletes the duplicate.
create or replace function public.merge_return_into(p_keep uuid, p_drop uuid, p_sku_mismatch boolean, p_pod_path text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d returns%rowtype;
begin
  select * into d from returns where id = p_drop for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Received return not found'); end if;
  if d.order_id is not null then return jsonb_build_object('ok', false, 'error', 'Only an unmapped return can be merged'); end if;
  perform 1 from returns where id = p_keep for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Order return not found'); end if;

  update piece_events  set return_id = p_keep where return_id = p_drop;
  update return_photos set return_id = p_keep where return_id = p_drop;
  delete from returns where id = p_drop;

  update returns k set
    reverse_tracking_id = coalesce(d.reverse_tracking_id, k.reverse_tracking_id),
    reverse_courier     = coalesce(d.reverse_courier, k.reverse_courier),
    reverse_tracking_status = null, reverse_tracking_label = null,
    warehouse_received  = coalesce(d.warehouse_received, false) or coalesce(k.warehouse_received, false),
    warehouse_received_at = coalesce(d.warehouse_received_at, k.warehouse_received_at),
    received_sku = coalesce(d.received_sku, k.received_sku),  receive_note = coalesce(d.receive_note, k.receive_note),
    pod_path     = coalesce(p_pod_path, d.pod_path, k.pod_path),
    treatment_state = coalesce(d.treatment_state, k.treatment_state), damage_type = coalesce(d.damage_type, k.damage_type),
    inspected_at = coalesce(d.inspected_at, k.inspected_at),   inspected_by = coalesce(d.inspected_by, k.inspected_by),
    repaired_at  = coalesce(d.repaired_at, k.repaired_at),     repaired_by  = coalesce(d.repaired_by, k.repaired_by),
    recoated_at  = coalesce(d.recoated_at, k.recoated_at),     recoat_trolley_id = coalesce(d.recoat_trolley_id, k.recoat_trolley_id),
    recoat_tag   = coalesce(d.recoat_tag, k.recoat_tag),
    repacked_at  = coalesce(d.repacked_at, k.repacked_at),     repacked_barcode = coalesce(d.repacked_barcode, k.repacked_barcode),
    piece_id     = coalesce(d.piece_id, k.piece_id),           frame_barcode = coalesce(d.frame_barcode, k.frame_barcode),
    reserved_barcode = coalesce(k.reserved_barcode, d.reserved_barcode),
    barcode      = coalesce(k.barcode, d.barcode),
    sku_mismatch = p_sku_mismatch,
    updated_at   = now()
  where k.id = p_keep;
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.merge_return_into(uuid, uuid, boolean, text) to authenticated;
