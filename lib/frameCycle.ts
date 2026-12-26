// Frame cycle tracking — one physical frame keeps its ORIGINAL frame barcode for life.
// Each trip through the warehouse (coat → pick → pack → dispatch → return) is a "cycle";
// when a returned frame comes back into coated stock its cycle number goes up by one.
// piece_events is the history; pieces holds only the current cycle's state.
import type { SupabaseClient } from '@supabase/supabase-js'

export interface CycleFrame {
  id: string; barcode: string; shape: string | null; size: string | null
  colour: string | null; mattress: string | null; status: string; cycle: number
}

export const FRAME_COLS = 'id, barcode, shape, size, colour, mattress, status, cycle'

// What happens to the frame for each inspection disposition.
//   frame            → waits for repair + recoat (status 'returned')
//   cloth / foam     → waits for repair, then back to coated stock (status 'returned')
//   sellable         → straight back to coated stock, ready to pack again
//   scrap            → scrapped
export type Disposition = 'frame' | 'cloth' | 'foam' | 'sellable' | 'scrap'

export function frameLabel(f: Pick<CycleFrame, 'shape' | 'size' | 'colour' | 'mattress'>): string {
  return [f.shape, f.size, f.colour, f.mattress].filter(Boolean).join(' · ')
}

export async function lookupFrame(sb: SupabaseClient, barcode: string): Promise<CycleFrame | null> {
  const code = barcode.trim()
  if (!code) return null
  const { data } = await sb.from('pieces').select(FRAME_COLS).ilike('barcode', code).limit(1)
  return ((data || [])[0] as CycleFrame | undefined) ?? null
}

// The frame a box says it holds (only boxes packed through Pack & Map know this).
export async function frameForBox(sb: SupabaseClient, boxBarcode: string | null): Promise<CycleFrame | null> {
  if (!boxBarcode) return null
  const { data: unit } = await sb.from('packed_units').select('piece_id').eq('barcode', boxBarcode).maybeSingle()
  if (!unit?.piece_id) return null
  const { data } = await sb.from('pieces').select(FRAME_COLS).eq('id', unit.piece_id).maybeSingle()
  return (data as CycleFrame | null) ?? null
}

export async function logFrameEvent(sb: SupabaseClient, f: Pick<CycleFrame, 'id' | 'barcode'>, cycle: number, event: string,
  extra: { return_id?: string | null; trolley_id?: string | null; tag_no?: string | null; note?: string | null; actor?: string | null } = {}) {
  await sb.from('piece_events').insert({
    piece_id: f.id, barcode: f.barcode, cycle, event,
    return_id: extra.return_id ?? null, trolley_id: extra.trolley_id ?? null,
    tag_no: extra.tag_no ?? null, note: extra.note ?? null, actor: extra.actor ?? null,
  })
}

// Fields cleared when a frame starts a new cycle in coated stock.
const NEW_CYCLE_RESET = { pick_session_id: null, picked_at: null, packed_at: null, packed_barcode: null }

// Inspection: record the frame as returned and apply the disposition.
export async function applyInspection(sb: SupabaseClient, f: CycleFrame, d: Disposition,
  ctx: { returnId: string; actor: string | null }): Promise<void> {
  const now = new Date().toISOString()
  await logFrameEvent(sb, f, f.cycle, 'returned', { return_id: ctx.returnId, actor: ctx.actor })
  if (d === 'scrap') {
    const { error } = await sb.from('pieces').update({ status: 'scrapped', returned_at: now, scrapped_at: now }).eq('id', f.id)
    if (error) throw error
    await logFrameEvent(sb, f, f.cycle, 'scrapped', { return_id: ctx.returnId, actor: ctx.actor, note: 'Scrapped at inspection' })
    return
  }
  if (d === 'sellable') {
    const { error } = await sb.from('pieces').update({ status: 'coated', returned_at: now, cycle: f.cycle + 1, ...NEW_CYCLE_RESET }).eq('id', f.id)
    if (error) throw error
    await logFrameEvent(sb, f, f.cycle, 'inspected', { return_id: ctx.returnId, actor: ctx.actor, note: 'Sellable as-is — back to coated stock' })
    return
  }
  const { error } = await sb.from('pieces').update({ status: 'returned', returned_at: now }).eq('id', f.id)
  if (error) throw error
  await logFrameEvent(sb, f, f.cycle, 'inspected', { return_id: ctx.returnId, actor: ctx.actor,
    note: d === 'frame' ? 'Frame damaged — repair, then recoat' : d === 'cloth' ? 'Cloth torn — repair' : 'Foam pressed — repair' })
}

// Cloth / foam repair finished — the frame goes back to coated stock as a new cycle (no oven trip).
export async function markRepaired(sb: SupabaseClient, f: CycleFrame, ctx: { returnId: string; actor: string | null }): Promise<void> {
  const { error } = await sb.from('pieces').update({ status: 'coated', cycle: f.cycle + 1, ...NEW_CYCLE_RESET }).eq('id', f.id)
  if (error) throw error
  await logFrameEvent(sb, f, f.cycle + 1, 'repaired', { return_id: ctx.returnId, actor: ctx.actor, note: 'Repaired — back to coated stock' })
}

// Frame damaged, but on a closer look it needs no oven trip (e.g. a small fix, coat still fine).
// Same as a repair: the frame goes back to coated stock as a new cycle, so Pack & Map takes it.
export async function markNoRecoat(sb: SupabaseClient, f: CycleFrame, ctx: { returnId: string; actor: string | null; reason: string }): Promise<void> {
  const { error } = await sb.from('pieces').update({ status: 'coated', cycle: f.cycle + 1, ...NEW_CYCLE_RESET }).eq('id', f.id)
  if (error) throw error
  await logFrameEvent(sb, f, f.cycle + 1, 'repaired', { return_id: ctx.returnId, actor: ctx.actor, note: `No recoat needed — back to coated stock · ${ctx.reason}` })
}

// Recoat — the same frame goes through the oven again, on a trolley, with a metal tag.
export async function markRecoated(sb: SupabaseClient, f: CycleFrame,
  ctx: { trolleyId: string; tag: string | null; returnId: string | null; actor: string | null; at?: string }): Promise<void> {
  const now = ctx.at || new Date().toISOString()
  const { error } = await sb.from('pieces').update({
    status: 'coated', cycle: f.cycle + 1, coated_at: now, coating_trolley_id: ctx.trolleyId, recoat_tag: ctx.tag, ...NEW_CYCLE_RESET,
  }).eq('id', f.id)
  if (error) throw error
  await logFrameEvent(sb, f, f.cycle + 1, 'recoated', { return_id: ctx.returnId, trolley_id: ctx.trolleyId, tag_no: ctx.tag, actor: ctx.actor })
}

export async function markScrapped(sb: SupabaseClient, f: CycleFrame, ctx: { returnId: string | null; actor: string | null; note?: string }): Promise<void> {
  const now = new Date().toISOString()
  const { error } = await sb.from('pieces').update({ status: 'scrapped', scrapped_at: now }).eq('id', f.id)
  if (error) throw error
  await logFrameEvent(sb, f, f.cycle, 'scrapped', { return_id: ctx.returnId, actor: ctx.actor, note: ctx.note || 'Could not be repaired' })
}

// The open (not closed, not finished) return a frame is linked to, if any.
export async function openReturnForFrame(sb: SupabaseClient, pieceId: string): Promise<{ id: string; order_id: string | null; damage_type: string | null } | null> {
  const { data } = await sb.from('returns').select('id, order_id, damage_type')
    .eq('piece_id', pieceId).is('closed_untracked_at', null).is('repacked_at', null)
    .in('treatment_state', ['routed_raw', 'routed_coated', 'routed_touchup'])
    .order('inspected_at', { ascending: false }).limit(1)
  return ((data || [])[0] as { id: string; order_id: string | null; damage_type: string | null } | undefined) ?? null
}
