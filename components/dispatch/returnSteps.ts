// Returns › step lists. One source of truth for "what is waiting at Pickup" and
// "what is waiting at Refund", used by the two screens and by the sidebar badges.
//
// Pickup = approved customer return, not yet received, no reverse AWB saved, not closed.
// Refund = received at the warehouse (customer return OR RTO — all refunds are ours),
//          not refunded and not marked "No refund".
// Late   = waiting more than LATE_DAYS since it entered the step.

export const LATE_DAYS = 3
const DAY = 86400000

export interface StepRow {
  id: string
  order_id: string | null
  source: string | null
  return_type: string | null
  reason: string | null
  actual_reason: string | null
  platform_reason: string | null
  coord_state: string | null
  is_cancelled: boolean | null
  closed_untracked_at: string | null
  warehouse_received: boolean | null
  warehouse_received_at: string | null
  reverse_tracking_id: string | null
  refund_status: string | null
  refunded_at: string | null
  refund_amount: number | null
  invoice_amount: number | null
  sku_mismatch: boolean | null
  received_sku: string | null
  approved_at: string | null
  approved_by: string | null
  created_at: string
  barcode: string | null
  inspected_at: string | null
  damage_type: string | null
}

export const STEP_COLS = 'id,order_id,source,return_type,reason,actual_reason,platform_reason,coord_state,is_cancelled,closed_untracked_at,warehouse_received,warehouse_received_at,reverse_tracking_id,refund_status,refunded_at,refund_amount,invoice_amount,sku_mismatch,received_sku,approved_at,approved_by,created_at,barcode,inspected_at,damage_type'

export const isRtoRow = (r: Pick<StepRow, 'return_type' | 'source'>) => r.return_type === 'rto' || r.source === 'rto_auto' || r.source === 'rto'

// Still a live return: not a cancellation refund, not rejected, not cancelled/closed, past the call step.
function isLive(r: StepRow): boolean {
  if (r.source === 'cancelled') return false
  if (r.coord_state === 'cancelled' || r.coord_state === 'coordinating') return false
  if (r.is_cancelled || r.closed_untracked_at) return false
  return true
}

export const needsPickup = (r: StepRow) =>
  isLive(r) && !isRtoRow(r) && !r.warehouse_received && !r.reverse_tracking_id

export const refundSettled = (r: Pick<StepRow, 'refund_status' | 'refunded_at'>) =>
  r.refund_status === 'refunded' || r.refund_status === 'not_needed' || !!r.refunded_at

export const needsRefund = (r: StepRow) =>
  isLive(r) && !!r.warehouse_received && !refundSettled(r)

/** When the return entered this step (for age + sort). */
export const pickupSince = (r: StepRow) => r.approved_at || r.created_at
export const refundSince = (r: StepRow) => r.warehouse_received_at || r.created_at

export const ageDays = (iso: string, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY))
export const isLate = (iso: string, now = Date.now()) => ageDays(iso, now) > LATE_DAYS

export function platformOf(orderId: string | null): 'Flipkart' | 'Amazon' | 'Website' | '—' {
  if (!orderId) return '—'
  if (/^OD/i.test(orderId)) return 'Flipkart'
  if (/^\d{3}-\d{7}-\d{7}$/.test(orderId)) return 'Amazon'
  return 'Website'
}

export const reasonOf = (r: StepRow) => {
  const v = r.actual_reason || r.platform_reason || r.reason
  return !v || v === 'Pending review' ? 'No reason yet' : v
}

/** Oldest first. */
export function pickupList(rows: StepRow[]) {
  return rows.filter(needsPickup).sort((a, b) => pickupSince(a).localeCompare(pickupSince(b)))
}
export function refundList(rows: StepRow[]) {
  return rows.filter(needsRefund).sort((a, b) => refundSince(a).localeCompare(refundSince(b)))
}

/** Badge numbers for the sidebar: how many waiting, and whether any is late. */
export function stepBadges(rows: StepRow[], now = Date.now()) {
  const p = pickupList(rows), f = refundList(rows)
  return {
    pickup: p.length, pickupLate: p.some(r => isLate(pickupSince(r), now)),
    refund: f.length, refundLate: f.some(r => isLate(refundSince(r), now)),
  }
}
