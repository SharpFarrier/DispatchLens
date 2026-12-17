// Find › journey of one frame (and every box it has been in), grouped by cycle.
// A cycle = one trip: packed into a box → (stocked → dispatched) → (came back → inspected → repaired).
// Pure function so it can be tested against real rows.

export interface JPiece {
  id: string; barcode: string; shape: string | null; size: string | null; colour: string | null; mattress: string | null
  status: string; created_at: string | null; picked_at: string | null; packed_at: string | null
  error_at: string | null; error_reason: string | null; cycle?: number | null; returned_at?: string | null; scrapped_at?: string | null
}
export interface JBox {
  id: string; barcode: string; sku: string; status: string; piece_id: string | null; prev_status: string | null
  created_at: string | null; packed_at: string | null; stocked_at: string | null; picked_at: string | null; picked_courier: string | null
  dispatched_at: string | null; returned_at: string | null; rto_at: string | null; error_at: string | null; error_reason: string | null
  voided_at: string | null; void_reason: string | null; column_code: string | null
}
export interface JRet {
  id: string; order_id: string | null; barcode: string | null; return_type: string | null; source: string | null; damage_type: string | null
  warehouse_received_at: string | null; inspected_at: string | null; repaired_at: string | null; recoated_at: string | null
  repacked_at: string | null; repacked_barcode: string | null; closed_untracked_at: string | null; created_at: string
  refunded_at: string | null; refund_status: string | null; received_sku?: string | null
}
export interface JEvent { id: string; cycle: number; event: string; note: string | null; actor: string | null; created_at: string }
export interface JOrder { order_id: string; customer_name: string | null; tracking_number: string | null; scanned_barcode: string | null; dispatched_at: string | null }

export type Tone = 'green' | 'accent' | 'amber' | 'red' | 'grey'
export interface Step { at: string; title: string; sub?: string; tone: Tone; orderId?: string }
export interface Cycle { n: number; steps: Step[] }
export interface Journey { cycles: Cycle[]; status: { label: string; tone: Tone }; boxNow: JBox | null; cycleNow: number; lastOrder: JOrder | null; lastReturn: JRet | null }

const DAMAGE: Record<string, string> = { frame: 'frame damaged', cloth: 'cloth torn', foam: 'foam pressed', sellable: 'sellable as-is', scrap: 'scrap' }
const EVENT_LABEL: Record<string, string> = { returned: 'Came back', inspected: 'Inspected', repaired: 'Repaired', recoated: 'Recoated', packed: 'Packed again', scrapped: 'Scrapped', unpacked: 'Unlinked from its box' }

export function statusOf(piece: JPiece | null, box: JBox | null): { label: string; tone: Tone } {
  if (piece?.status === 'scrapped') return { label: 'Scrapped', tone: 'grey' }
  if (box?.status === 'void') return { label: 'Void', tone: 'grey' }
  if (box?.status === 'dispatched_in_error') return { label: 'Dispatched in error', tone: 'red' }
  if (piece?.status === 'returned') return { label: 'Back — in repair', tone: 'amber' }
  if (box) {
    switch (box.status) {
      case 'stocked': return { label: box.column_code ? `In stock · ${box.column_code}` : 'In stock', tone: 'green' }
      case 'packed': return { label: 'Packed, not stocked', tone: 'accent' }
      case 'picked': return { label: 'Picked for dispatch', tone: 'accent' }
      case 'dispatched': return { label: 'Dispatched', tone: 'grey' }
      case 'fba': return { label: 'At FBA', tone: 'grey' }
      case 'rto': return { label: 'Came back', tone: 'amber' }   // box status 'rto' covers customer returns too
      default: return { label: box.status, tone: 'grey' }
    }
  }
  if (piece?.status === 'coated') return { label: 'Coated, not packed', tone: 'accent' }
  if (piece?.status === 'error') return { label: 'Error', tone: 'red' }
  return { label: piece?.status || '—', tone: 'grey' }
}

export function buildJourney(input: { piece: JPiece | null; boxes: JBox[]; returns: JRet[]; events: JEvent[]; orders: JOrder[] }): Journey {
  const { piece, returns, events, orders } = input
  const boxes = [...input.boxes].sort((a, b) => (a.packed_at || a.created_at || '').localeCompare(b.packed_at || b.created_at || ''))
  const cycleOfBox = new Map<string, number>()
  boxes.forEach((b, i) => cycleOfBox.set(b.barcode, i + 1))
  const maxCycle = Math.max(1, boxes.length, piece?.cycle || 0, ...events.map(e => e.cycle || 1))
  const steps: (Step & { cycle: number })[] = []
  const add = (cycle: number, at: string | null | undefined, title: string, tone: Tone, sub?: string, orderId?: string) => {
    if (at) steps.push({ cycle, at, title, tone, sub, orderId })
  }

  // Frame (cycle 1 start)
  if (piece) add(1, piece.created_at, 'Frame barcode made', 'grey', [piece.shape, piece.size, piece.colour].filter(Boolean).join(' · ') || undefined)
  if (piece?.error_at) add(maxCycle, piece.error_at, 'Marked error', 'red', piece.error_reason || undefined)

  // Cycles whose return record already says when it came back (so the box's own 'came back' isn't shown twice)
  const receivedInCycle = new Set(returns.filter(r => r.warehouse_received_at).map(r => (r.barcode && cycleOfBox.get(r.barcode)) || maxCycle))

  // Boxes
  for (const b of boxes) {
    const c = cycleOfBox.get(b.barcode)!
    const ord = orders.find(o => o.scanned_barcode === b.barcode)
    add(c, b.packed_at || b.created_at, `Packed into ${b.barcode}`, 'accent', b.sku)
    add(c, b.stocked_at, 'Put in stock', 'green', b.column_code && b.status === 'stocked' ? `row ${b.column_code}` : undefined)
    add(c, b.picked_at, 'Picked for dispatch', 'accent', b.picked_courier || undefined)
    add(c, b.dispatched_at || ord?.dispatched_at, ord ? `Dispatched · ${ord.order_id}` : 'Dispatched', 'grey',
      ord ? [ord.customer_name, ord.tracking_number].filter(Boolean).join(' · ') || undefined : undefined, ord?.order_id)
    if (!receivedInCycle.has(c)) add(c, b.rto_at || b.returned_at, 'Came back', 'amber')
    add(c, b.error_at, 'Box error', 'red', b.error_reason || undefined)
    if (b.status === 'void') add(c, b.voided_at, 'Voided', 'grey', b.void_reason || undefined)
    if (b.status === 'dispatched_in_error') add(c, b.voided_at, 'Marked dispatched in error', 'red', b.void_reason || undefined)
  }

  // Returns — matched to the box they came back in, else to the latest cycle
  const retKinds = new Map<number, Set<string>>()
  for (const r of returns) {
    const c = (r.barcode && cycleOfBox.get(r.barcode)) || maxCycle
    const kinds = retKinds.get(c) || new Set<string>(); retKinds.set(c, kinds)
    const rto = r.return_type === 'rto' || r.source === 'rto_auto' || r.source === 'rto'
    if (r.warehouse_received_at) { add(c, r.warehouse_received_at, rto ? 'Received back (RTO)' : 'Received back (customer return)', 'amber', r.order_id || undefined, r.order_id || undefined); kinds.add('returned') }
    const wrong = r.received_sku?.startsWith('Wrong item:') ? r.received_sku.replace(/^Wrong item:\s*/, '') : null
    if (r.inspected_at) { add(c, r.inspected_at, wrong ? 'Inspected — wrong item received' : `Inspected${r.damage_type ? ` — ${DAMAGE[r.damage_type] || r.damage_type}` : ''}`, wrong ? 'red' : 'amber', wrong ? `${wrong}${r.damage_type ? ` · ${DAMAGE[r.damage_type] || r.damage_type}` : ''}` : undefined); kinds.add('inspected') }
    if (r.repaired_at) { add(c, r.repaired_at, 'Repaired', 'amber'); kinds.add('repaired') }
    if (r.recoated_at) { add(c, r.recoated_at, 'Recoated', 'amber'); kinds.add('recoated') }
    if (r.refunded_at) add(c, r.refunded_at, 'Refunded to customer', 'grey', r.order_id || undefined)
    if (r.closed_untracked_at) add(c, r.closed_untracked_at, 'Return closed', 'grey')
  }
  // Frame events fill any gap the return rows don't already cover
  for (const e of events) {
    const c = e.cycle || 1
    if (retKinds.get(c)?.has(e.event) || (e.event === 'packed')) continue
    add(c, e.created_at, EVENT_LABEL[e.event] || e.event, e.event === 'scrapped' ? 'grey' : e.event === 'unpacked' ? 'red' : 'amber', [e.note, e.actor?.split('@')[0]].filter(Boolean).join(' · ') || undefined)
  }

  const byCycle = new Map<number, Step[]>()
  for (const s of steps) { const { cycle, ...rest } = s; (byCycle.get(cycle) || byCycle.set(cycle, []).get(cycle)!).push(rest) }
  const cycles: Cycle[] = [...byCycle.entries()].sort((a, b) => b[0] - a[0])
    .map(([n, st]) => ({ n, steps: st.sort((a, b) => b.at.localeCompare(a.at)) }))

  const boxNow = boxes.length ? boxes[boxes.length - 1] : null
  const lastOrder = [...orders].sort((a, b) => (b.dispatched_at || '').localeCompare(a.dispatched_at || ''))[0] || null
  const lastReturn = [...returns].sort((a, b) => (b.warehouse_received_at || b.created_at).localeCompare(a.warehouse_received_at || a.created_at))[0] || null
  return { cycles, status: statusOf(piece, boxNow), boxNow, cycleNow: Math.max(maxCycle, cycles[0]?.n || 1), lastOrder, lastReturn }
}
