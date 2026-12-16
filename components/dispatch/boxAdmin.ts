// Owner-only box actions (moved from the old Lifecycle tab, behaviour unchanged):
// Void, Un-void, and Dispatched-in-error (which also sends the linked order back to Plan).
import type { SupabaseClient } from '@supabase/supabase-js'

export interface AdminBox { id: string; barcode: string; status: string; prev_status: string | null }

async function logEvent(supabase: SupabaseClient, b: AdminBox, fromS: string, toS: string, reason: string | null, userId: string) {
  await supabase.from('packed_unit_events').insert({ packed_unit_id: b.id, barcode: b.barcode, from_status: fromS, to_status: toS, reason, actor: userId })
}

export async function voidBox(supabase: SupabaseClient, b: AdminBox, reason: string, userId: string): Promise<string> {
  if (b.status === 'dispatched') throw new Error('Cannot void a dispatched barcode — dispatch is final.')
  if (!reason.trim()) throw new Error('Give a reason for voiding')
  const now = new Date().toISOString()
  const { error } = await supabase.from('packed_units').update({ status: 'void', prev_status: b.status, voided_at: now, voided_by: userId, void_reason: reason.trim() }).eq('id', b.id)
  if (error) throw new Error(error.message)
  await logEvent(supabase, b, b.status, 'void', reason.trim(), userId)
  return `${b.barcode} voided — removed from stock`
}

export async function unVoidBox(supabase: SupabaseClient, b: AdminBox, userId: string): Promise<string> {
  const back = b.prev_status || 'stocked'
  const { error } = await supabase.from('packed_units').update({ status: back, voided_at: null, voided_by: null, void_reason: null, prev_status: null }).eq('id', b.id)
  if (error) throw new Error(error.message)
  await logEvent(supabase, b, 'void', back, 'un-voided', userId)
  return `${b.barcode} restored`
}

export async function markDispatchedInError(supabase: SupabaseClient, b: AdminBox, reason: string, userId: string): Promise<string> {
  if (!reason.trim()) throw new Error('Give a reason')
  const now = new Date().toISOString()
  const { error } = await supabase.from('packed_units').update({ status: 'dispatched_in_error', prev_status: b.status, void_reason: reason.trim(), voided_at: now, voided_by: userId }).eq('id', b.id)
  if (error) throw new Error(error.message)
  await logEvent(supabase, b, b.status, 'dispatched_in_error', reason.trim(), userId)
  // Order-side reversal: the barcode was flagged dispatched in error → send the order back to Plan.
  const { data: linkedOrders } = await supabase.from('dispatch_orders').select('id, order_id').eq('scanned_barcode', b.barcode).eq('is_dispatched', true)
  let reversed = 0
  for (const o of (linkedOrders || []) as { id: string; order_id: string }[]) {
    const { error: revErr } = await supabase.from('dispatch_orders').update({
      is_dispatched: false, dispatched_at: null, scan_verified: false, scan_verified_at: null, scanned_barcode: null,
      plan_decision: 'undecided', scheduled_date: null, tracking_number: null, lr_number: null, tracking_status: null,
      dispatch_generated_at: null, dispatch_gen_status: null, dispatch_gen_error: null, updated_at: now,
    }).eq('id', o.id)
    if (!revErr) {
      reversed++
      try { await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: o.order_id, event_type: 'dispatch_error', title: `Un-dispatched — barcode ${b.barcode} marked dispatched-in-error · ${reason.trim()}`, note: null }) }) } catch { /* ignore */ }
    }
  }
  return reversed > 0 ? `${b.barcode} marked dispatched-in-error · ${reversed} order${reversed === 1 ? '' : 's'} back to Plan` : `${b.barcode} marked dispatched-in-error`
}
