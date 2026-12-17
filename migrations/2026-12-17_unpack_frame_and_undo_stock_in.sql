-- Owner-only fixes for Pack & Map / stock-in mistakes (17 Dec 2026).
-- Adds two functions. No table changes, no existing rows touched.

-- 1) Unpack a frame: frame back to 'coated', its box (if any) loses the link.
--    Works for frames packed into an SW box or onto an old SKU sticker.
--    Blocked if the linked box has left the floor (only packed / stocked boxes allowed).
create or replace function public.unpack_frame(p_frame_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_email text := auth.jwt() ->> 'email';
  v_frame record;
  v_box record;
begin
  if not exists (select 1 from dispatch_user_access where email = v_email and status = 'approved' and can_owner) then
    return jsonb_build_object('ok', false, 'error', 'Owner only');
  end if;
  if coalesce(trim(p_reason), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Give a reason');
  end if;

  select id, barcode, status, packed_barcode, coalesce(cycle, 1) as cycle into v_frame
    from pieces where id = p_frame_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Frame not found'); end if;
  if v_frame.status <> 'packed' then
    return jsonb_build_object('ok', false, 'error', v_frame.barcode || ' is "' || v_frame.status || '", not packed');
  end if;

  select id, barcode, status into v_box from packed_units where piece_id = p_frame_id for update;
  if found and v_box.status not in ('packed', 'stocked') then
    return jsonb_build_object('ok', false, 'error', v_box.barcode || ' is "' || v_box.status || '" — only packed or stocked boxes can be unlinked');
  end if;

  update pieces set status = 'coated', packed_barcode = null, packed_at = null where id = p_frame_id;

  if v_box.id is not null then
    update packed_units set piece_id = null where id = v_box.id;
    insert into packed_unit_events (packed_unit_id, barcode, from_status, to_status, reason, actor)
      values (v_box.id, v_box.barcode, v_box.status, v_box.status, 'Frame ' || v_frame.barcode || ' unlinked: ' || trim(p_reason), auth.uid());
  end if;

  insert into piece_events (piece_id, barcode, cycle, event, note, actor)
    values (p_frame_id, v_frame.barcode, v_frame.cycle, 'unpacked',
            'Unlinked from ' || coalesce(v_frame.packed_barcode, '—') || ' · back to coated · ' || trim(p_reason), v_email);

  return jsonb_build_object('ok', true, 'frame', v_frame.barcode, 'box', v_box.barcode);
end $$;

-- 2) Undo a stock-in: box 'stocked' -> 'packed', row cleared; the old row is kept in the box history.
create or replace function public.undo_stock_in(p_box_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_email text := auth.jwt() ->> 'email';
  v_box record;
begin
  if not exists (select 1 from dispatch_user_access where email = v_email and status = 'approved' and can_owner) then
    return jsonb_build_object('ok', false, 'error', 'Owner only');
  end if;
  if coalesce(trim(p_reason), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Give a reason');
  end if;

  select id, barcode, status, column_code into v_box from packed_units where id = p_box_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Box not found'); end if;
  if v_box.status <> 'stocked' then
    return jsonb_build_object('ok', false, 'error', v_box.barcode || ' is "' || v_box.status || '", not stocked');
  end if;

  update packed_units set status = 'packed', stocked_at = null, column_code = null where id = p_box_id;

  insert into packed_unit_events (packed_unit_id, barcode, from_status, to_status, reason, actor)
    values (v_box.id, v_box.barcode, 'stocked', 'packed',
            'Stock-in undone' || coalesce(' (was in row ' || v_box.column_code || ')', '') || ': ' || trim(p_reason), auth.uid());

  return jsonb_build_object('ok', true, 'box', v_box.barcode, 'row', v_box.column_code);
end $$;

grant execute on function public.unpack_frame(uuid, text) to authenticated;
grant execute on function public.undo_stock_in(uuid, text) to authenticated;
