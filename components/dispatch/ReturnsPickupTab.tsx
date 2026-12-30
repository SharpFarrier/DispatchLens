'use client'
// Returns › 2 · Pickup
//   Arrange shipments — approved customer returns with no return AWB yet. Blue Dart returns
//                       can be booked straight from here (via BlueDart Lens); anything else
//                       gets its AWB pasted in. Closing with a reason is still possible.
//   In transit        — return AWB booked, parcel not yet scanned in at the warehouse. Shows
//                       live courier status, "details shared with customer", and lets you
//                       raise the pickup again (new docket; the old one is kept as replaced).
import { useEffect, useMemo, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { logOrderEvent } from '@/lib/orderEvents'
import { RefreshCw, X, Truck, ClipboardPaste, CheckCircle2, FileDown, RotateCcw, History, Check, Square, CheckSquare } from 'lucide-react'
import { STEP_COLS, type StepRow, pickupList, pickupSince, ageDays, isLate, platformOf, reasonOf, isRtoRow, LATE_DAYS } from './returnSteps'
import { StepAlert, StepChips, AgePill, stepCard, stepInput, stepBtn } from './returnStepUI'

const BD_LENS = 'https://bluedart-labels.vercel.app'
const CLOSE_REASONS = ['Customer cancelled the return', 'Customer kept the product', 'Replacement sent instead', 'Duplicate entry', 'Other']
const RAISE_REASONS = ['Pickup not done', 'Customer not available', 'AWB expired or cancelled', 'Wrong address or phone', 'Other']
const DAY = 86400000

interface OrderInfo { order_id: string; customer_name: string | null; contact_number: string | null; pincode: string | null; city: string | null; tracking_number: string | null; courier: string | null; sku: string | null; barcode_sku: string | null }
interface TransitRow extends StepRow { reverse_courier: string | null; reverse_tracking_status: string | null; reverse_tracking_label: string | null; pickup_booked_at: string | null; details_shared_at: string | null; details_shared_by: string | null }
interface Docket { id: string; return_id: string; attempt: number; awb: string; courier: string | null; status: string; reason: string | null; raised_at: string; raised_by: string | null }
type Elig = { eligible: boolean; reason?: string }
type Booked = { orderId: string; awb: string }

const TRANSIT_COLS = STEP_COLS + ',reverse_courier,reverse_tracking_status,reverse_tracking_label,pickup_booked_at,details_shared_at,details_shared_by'
const fmtD = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'
const fmtDT = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—'
const who = (e: string | null) => e ? e.split('@')[0] : ''
const isBd = (c: string | null) => /blue/i.test(c || '')

// Courier status of a return AWB → the step it is at.
type Stage = 'pending' | 'picked' | 'transit' | 'arrived' | 'failed'
function stageOf(s: string | null): Stage {
  if (s === 'picked_up') return 'picked'
  if (s === 'in_transit' || s === 'out_for_delivery') return 'transit'
  if (s === 'delivered') return 'arrived'
  if (s === 'rto' || s === 'cancelled') return 'failed'
  return 'pending'
}
const STAGE_UI: Record<Stage, { label: string; bg: string; fg: string }> = {
  pending: { label: 'Pickup pending', bg: 'var(--today-bg)', fg: 'var(--today)' },
  picked: { label: 'Picked up', bg: 'var(--bg2)', fg: 'var(--text2)' },
  transit: { label: 'In transit', bg: 'var(--bg2)', fg: 'var(--text2)' },
  arrived: { label: 'Delivered — scan it in', bg: 'var(--bg2)', fg: 'var(--text)' },
  failed: { label: 'Pickup failed', bg: 'var(--critical-bg)', fg: 'var(--critical)' },
}
// Once the courier has the parcel, a second pickup must not be booked.
const pickedAlready = (st: Stage) => st === 'picked' || st === 'transit' || st === 'arrived'

const inTransit = (r: TransitRow) =>
  !!r.order_id && !!r.reverse_tracking_id && !r.warehouse_received && !r.is_cancelled && !r.closed_untracked_at
  && r.source !== 'cancelled' && r.coord_state !== 'cancelled' && !isRtoRow(r)

async function chunked<T>(ids: string[], run: (part: string[]) => PromiseLike<{ data: T[] | null }>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await run(ids.slice(i, i + 150))
    if (data) out.push(...data)
  }
  return out
}

export default function ReturnsPickupTab({ userEmail, onChanged }: { userEmail: string; onChanged?: () => void }) {
  const supabase = useMemo(() => createClient(), [])
  const [tab, setTab] = useState<'arrange' | 'transit'>('arrange')
  const [arrange, setArrange] = useState<StepRow[] | null>(null)
  const [transit, setTransit] = useState<TransitRow[] | null>(null)
  const [orders, setOrders] = useState<Record<string, OrderInfo>>({})
  const [dockets, setDockets] = useState<Record<string, Docket[]>>({})
  const [elig, setElig] = useState<Record<string, Elig>>({})
  const [eligErr, setEligErr] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // Arrange state
  const [filter, setFilter] = useState('all')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [booked, setBooked] = useState<Booked[]>([])
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteCourier, setPasteCourier] = useState('Bluedart')
  const [closing, setClosing] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState(CLOSE_REASONS[0])
  const [closeNote, setCloseNote] = useState('')

  // In transit state
  const [tFilter, setTFilter] = useState('all')
  const [raising, setRaising] = useState<string | null>(null)
  const [raiseReason, setRaiseReason] = useState(RAISE_REASONS[0])
  const [raiseNote, setRaiseNote] = useState('')
  const [raiseAwb, setRaiseAwb] = useState('')
  const [histOpen, setHistOpen] = useState<string | null>(null)

  const token = useCallback(async () => (await supabase.auth.getSession()).data.session?.access_token || '', [supabase])

  const load = useCallback(async () => {
    setNow(Date.now())
    const data = await fetchAllRows<TransitRow>((f, t) => supabase.from('returns').select(TRANSIT_COLS as '*').order('created_at').order('id').range(f, t))
    const a = pickupList(data)
    const tr = data.filter(inTransit).sort((x, y) => (x.pickup_booked_at || x.created_at).localeCompare(y.pickup_booked_at || y.created_at))
    const ids = [...new Set([...a, ...tr].map(r => r.order_id).filter(Boolean) as string[])]
    const ords = await chunked<OrderInfo>(ids, part => supabase.from('dispatch_orders')
      .select('order_id,customer_name,contact_number,pincode,city,tracking_number,courier,sku,barcode_sku').in('order_id', part))
    const om: Record<string, OrderInfo> = {}
    for (const o of ords) om[o.order_id] = o
    const dk = await chunked<Docket>([...a, ...tr].map(r => r.id), part => supabase.from('return_dockets').select('*').in('return_id', part).order('attempt'))
    const dm: Record<string, Docket[]> = {}
    for (const d of dk) (dm[d.return_id] ||= []).push(d)
    setOrders(om); setDockets(dm); setArrange(a); setTransit(tr); setSel(new Set())

    // Which Blue Dart orders can be booked directly (forward booked in BlueDart Lens + prepaid).
    const awbs = [...new Set([...a, ...tr].map(r => om[r.order_id || '']).filter(o => o && isBd(o.courier) && o.tracking_number).map(o => o!.tracking_number as string))]
    if (awbs.length) {
      try {
        const res = await fetch(`${BD_LENS}/api/ext/return-check`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` }, body: JSON.stringify({ awbs }),
        })
        const j = await res.json()
        if (!res.ok || !j.ok) throw new Error(j.error || `HTTP ${res.status}`)
        setElig(j.results || {}); setEligErr(null)
      } catch (e) {
        setElig({}); setEligErr(`Couldn't reach BlueDart Lens (${e instanceof Error ? e.message : 'error'}) — direct booking is off until it answers`)
      }
    }
  }, [supabase, token])
  useEffect(() => { void load() }, [load])

  const refresh = () => { setArrange(null); setTransit(null); setBooked([]); setMsg(null); void load() }

  // ── route for one approved return ──
  const routeOf = (r: StepRow): { kind: 'bd' | 'manual'; why: string } => {
    const o = orders[r.order_id || '']
    if (!o) return { kind: 'manual', why: 'Order not found in DispatchLens' }
    if (!isBd(o.courier)) return { kind: 'manual', why: `Went on ${o.courier || 'unknown courier'}` }
    if (!o.tracking_number) return { kind: 'manual', why: 'No forward AWB on the order' }
    const e = elig[o.tracking_number]
    if (!e) return { kind: 'manual', why: eligErr ? 'BlueDart Lens not reachable' : 'Checking…' }
    return e.eligible ? { kind: 'bd', why: '' } : { kind: 'manual', why: e.reason || 'Not eligible' }
  }
  const nextAttempt = (returnId: string, hasCurrent: boolean) => {
    const ds = dockets[returnId] || []
    const max = ds.reduce((m, d) => Math.max(m, d.attempt), 0)
    return Math.max(max, hasCurrent ? 1 : 0) + 1
  }

  async function bookOne(forwardAwb: string, attempt: number): Promise<{ ok: true; awb: string } | { ok: false; error: string }> {
    try {
      const res = await fetch(`${BD_LENS}/api/ext/return-book`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ awb: forwardAwb, attempt }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j.ok || !j.awb) return { ok: false, error: (j.errors && j.errors.join('; ')) || j.error || `HTTP ${res.status}` }
      return { ok: true, awb: String(j.awb) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'network error' }
    }
  }

  // Save a newly booked/pasted return AWB on an Arrange row.
  async function saveAwb(r: StepRow, awb: string, courier: string, attempt: number) {
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({
      reverse_tracking_id: awb, reverse_courier: courier, reverse_tracking_status: null, reverse_tracking_label: null,
      pickup_booked_at: at, pickup_booked_by: userEmail || null,
      ...(r.coord_state === 'approved' ? { coord_state: 'picked_up' } : {}), updated_at: at,
    }).eq('id', r.id).is('reverse_tracking_id', null)
    if (error) return error.message
    await supabase.from('return_dockets').insert({ return_id: r.id, attempt, awb, courier, status: 'active', raised_by: userEmail || null })
    void logOrderEvent(r.order_id ?? '', 'return', 'Return pickup booked', `${courier} · ${awb}`)
    return null
  }

  async function bookSelected() {
    const list = (arrange || []).filter(r => sel.has(r.id) && routeOf(r).kind === 'bd')
    if (!list.length) return
    setBusy('book'); setMsg(null)
    const done: Booked[] = [], fails: string[] = []
    for (const r of list) {
      const fwd = orders[r.order_id || '']?.tracking_number as string
      const res = await bookOne(fwd, nextAttempt(r.id, false))
      if (!res.ok) { fails.push(`${r.order_id}: ${res.error}`); continue }
      const err = await saveAwb(r, res.awb, 'Bluedart', nextAttempt(r.id, false))
      if (err) fails.push(`${r.order_id}: booked ${res.awb} but couldn't save — ${err}`)
      else done.push({ orderId: r.order_id || '', awb: res.awb })
    }
    setBusy(null)
    setBooked(p => [...done, ...p])
    setMsg(fails.length ? { kind: 'err', text: `${done.length} booked. Failed: ${fails.join(' · ')}` } : { kind: 'ok', text: `${done.length} Blue Dart return${done.length === 1 ? '' : 's'} booked — moved to In transit` })
    if (done.length) { onChanged?.(); void load() }
  }

  // Paste: one line per return — "<order id> <AWB>" (space, comma or tab).
  const pasteRows = useMemo(() => {
    const byOrder = new Map((arrange || []).filter(r => r.order_id).map(r => [r.order_id as string, r]))
    return pasteText.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
      const [orderId, awb] = line.split(/[\s,\t]+/)
      const r = byOrder.get(orderId || '')
      return { line, orderId: orderId || '', awb: awb || '', row: r || null, problem: !awb ? 'No AWB on this line' : !r ? 'Not in Arrange shipments' : '' }
    })
  }, [pasteText, arrange])

  async function savePaste() {
    const ok = pasteRows.filter(p => !p.problem && p.row)
    if (!ok.length) return
    setBusy('paste'); setMsg(null)
    const fails: string[] = []
    for (const p of ok) {
      const err = await saveAwb(p.row as StepRow, p.awb, pasteCourier, nextAttempt((p.row as StepRow).id, false))
      if (err) fails.push(`${p.orderId}: ${err}`)
    }
    setBusy(null)
    setMsg(fails.length ? { kind: 'err', text: `${ok.length - fails.length} saved. Failed: ${fails.join(' · ')}` } : { kind: 'ok', text: `${ok.length} AWB${ok.length === 1 ? '' : 's'} saved — moved to In transit` })
    setPasteText(''); setPasteOpen(false); onChanged?.(); void load()
  }

  const close = async (r: StepRow) => {
    const reason = closeReason === 'Other' ? closeNote.trim() : (closeNote.trim() ? `${closeReason} — ${closeNote.trim()}` : closeReason)
    if (!reason) return
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ closed_untracked_at: at, closed_reason: reason, closed_by: userEmail || null, updated_at: at })
      .eq('id', r.id).is('closed_untracked_at', null)
    setBusy(null)
    if (error) { setMsg({ kind: 'err', text: 'Could not close: ' + error.message }); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Return closed at pickup', reason)
    setArrange(p => (p || []).filter(x => x.id !== r.id))
    setClosing(null); setCloseNote(''); setCloseReason(CLOSE_REASONS[0])
    setMsg({ kind: 'ok', text: `Closed — ${r.order_id || r.barcode}` })
    onChanged?.()
  }

  // ── In transit actions ──
  async function markShared(r: TransitRow) {
    setBusy(r.id)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ details_shared_at: at, details_shared_by: userEmail || null, updated_at: at }).eq('id', r.id)
    setBusy(null)
    if (error) { setMsg({ kind: 'err', text: 'Could not save: ' + error.message }); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Pickup details shared with customer', r.reverse_tracking_id)
    setTransit(p => (p || []).map(x => x.id === r.id ? { ...x, details_shared_at: at, details_shared_by: userEmail || null } : x))
  }

  async function raiseAgain(r: TransitRow) {
    const reason = raiseReason === 'Other' ? raiseNote.trim() : (raiseNote.trim() ? `${raiseReason} — ${raiseNote.trim()}` : raiseReason)
    if (!reason) return
    const old = r.reverse_tracking_id as string
    const courier = r.reverse_courier || orders[r.order_id || '']?.courier || ''
    const o = orders[r.order_id || '']
    const direct = isBd(courier) && !!o?.tracking_number && !!elig[o.tracking_number]?.eligible
    const attempt = nextAttempt(r.id, true)
    let newAwb = raiseAwb.trim()
    setBusy(r.id); setMsg(null)
    if (direct) {
      const res = await bookOne(o!.tracking_number as string, attempt)
      if (!res.ok) { setBusy(null); setMsg({ kind: 'err', text: `Not booked: ${res.error}` }); return }
      newAwb = res.awb
    }
    if (!newAwb) { setBusy(null); return }
    if (newAwb === old) { setBusy(null); setMsg({ kind: 'err', text: `The new docket is the same as the old one (${old}). Nothing was saved.` }); return }
    const at = new Date().toISOString()
    const existing = dockets[r.id] || []
    if (!existing.length) {
      await supabase.from('return_dockets').insert({ return_id: r.id, attempt: 1, awb: old, courier: r.reverse_courier, status: 'replaced',
        raised_at: r.pickup_booked_at || r.created_at, raised_by: null, replaced_at: at, replaced_by: userEmail || null })
    } else {
      await supabase.from('return_dockets').update({ status: 'replaced', replaced_at: at, replaced_by: userEmail || null }).eq('return_id', r.id).eq('status', 'active')
    }
    await supabase.from('return_dockets').insert({ return_id: r.id, attempt, awb: newAwb, courier: courier || null, status: 'active', reason, raised_by: userEmail || null })
    const { error } = await supabase.from('returns').update({
      reverse_tracking_id: newAwb, reverse_courier: courier || null, reverse_tracking_status: null, reverse_tracking_label: null,
      pickup_booked_at: at, pickup_booked_by: userEmail || null, details_shared_at: null, details_shared_by: null, updated_at: at,
    }).eq('id', r.id)
    setBusy(null)
    if (error) { setMsg({ kind: 'err', text: `Docket ${newAwb} saved in history but the return wasn't updated: ${error.message}` }); return }
    void logOrderEvent(r.order_id ?? '', 'return', `Pickup raised again (attempt ${attempt})`, `${old} → ${newAwb} · ${reason}`)
    setMsg({ kind: 'ok', text: `New docket ${newAwb} for ${r.order_id} — old ${old} marked replaced` })
    setRaising(null); setRaiseAwb(''); setRaiseNote(''); setRaiseReason(RAISE_REASONS[0])
    void load()
  }

  // ── derived ──
  const aList = arrange || []
  const late = aList.filter(r => isLate(pickupSince(r), now))
  const bdIds = aList.filter(r => routeOf(r).kind === 'bd').map(r => r.id)
  const selBd = aList.filter(r => sel.has(r.id) && routeOf(r).kind === 'bd').length
  const aShown = aList.filter(r =>
    filter === 'all' ? true : filter === 'late' ? isLate(pickupSince(r), now) : filter === 'bd' ? routeOf(r).kind === 'bd' : routeOf(r).kind === 'manual')

  const tList = transit || []
  const tCount = (s: Stage) => tList.filter(r => stageOf(r.reverse_tracking_status) === s).length
  const notShared = tList.filter(r => !r.details_shared_at && stageOf(r.reverse_tracking_status) === 'pending').length
  const tShown = tList.filter(r => {
    const st = stageOf(r.reverse_tracking_status)
    if (tFilter === 'all') return true
    if (tFilter === 'notshared') return !r.details_shared_at && st === 'pending'
    if (tFilter === 'moving') return st === 'picked' || st === 'transit'
    return st === tFilter
  })

  const loading = arrange === null || transit === null
  const tabBtn = (k: 'arrange' | 'transit', label: string) => (
    <button onClick={() => setTab(k)} style={{ ...stepBtn(tab === k ? 'dark' : 'ghost'), padding: '8px 14px', fontSize: 13 }}>{label}</button>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 860 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>Returns · step 2</div>
          <div style={{ fontSize: 19, fontWeight: 700 }}>Pickup</div>
        </div>
        <button onClick={refresh} style={stepBtn('ghost')}><RefreshCw size={13} /> Refresh</button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {tabBtn('arrange', `Arrange shipments${arrange ? ` · ${aList.length}` : ''}`)}
        {tabBtn('transit', `In transit${transit ? ` · ${tList.length}` : ''}`)}
      </div>

      {msg && <div style={{ fontSize: 13, color: msg.kind === 'err' ? 'var(--critical)' : 'var(--text2)', background: msg.kind === 'err' ? 'var(--critical-bg)' : 'var(--surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 12px', wordBreak: 'break-word' }}>{msg.text}</div>}

      {loading ? <div style={{ ...stepCard, padding: 40, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div> : tab === 'arrange' ? (<>
        <StepAlert n={aList.length} late={late.length} oldest={aList[0] ? pickupSince(aList[0]) : null}
          title={n => `${n} approved, pickup not booked`} doneText="Every approved return has a pickup booked" />

        {eligErr && <div style={{ fontSize: 12.5, color: 'var(--today)', background: 'var(--today-bg)', borderRadius: 9, padding: '8px 12px' }}>{eligErr}</div>}

        {booked.length > 0 && (
          <div style={{ ...stepCard, background: 'var(--surface2)' }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Booked just now — download labels</div>
            {booked.map(b => (
              <div key={b.awb} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, padding: '4px 0', borderTop: '1px solid var(--border)' }}>
                <span style={{ fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{b.orderId} → {b.awb}</span>
                <a href={`${BD_LENS}/api/ext-label/${b.awb}.pdf`} target="_blank" rel="noreferrer" style={{ ...stepBtn('ghost'), padding: '4px 10px', textDecoration: 'none' }}><FileDown size={13} /> Label</a>
              </div>
            ))}
          </div>
        )}

        {aList.length > 0 && (<>
          <StepChips value={filter} onChange={setFilter} chips={[
            ['all', `All ${aList.length}`], ['bd', `Blue Dart direct ${bdIds.length}`], ['manual', `Paste AWB ${aList.length - bdIds.length}`], ['late', `Over ${LATE_DAYS} days ${late.length}`],
          ]} />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={() => setSel(s => s.size && bdIds.every(id => s.has(id)) ? new Set() : new Set(bdIds))} style={stepBtn('ghost')} disabled={!bdIds.length}>
              {bdIds.length && bdIds.every(id => sel.has(id)) ? <CheckSquare size={13} /> : <Square size={13} />} Select all Blue Dart
            </button>
            <button onClick={() => void bookSelected()} disabled={!selBd || busy === 'book'} style={stepBtn(selBd ? 'accent' : 'off')}>
              <Truck size={13} /> {busy === 'book' ? 'Booking…' : `Book Blue Dart return${selBd ? ` (${selBd})` : ''}`}
            </button>
            <button onClick={() => setPasteOpen(o => !o)} style={stepBtn(pasteOpen ? 'dark' : 'ghost')}><ClipboardPaste size={13} /> Paste AWBs</button>
          </div>
        </>)}

        {pasteOpen && (
          <div style={{ ...stepCard, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}>Paste return AWBs — one per line: order ID, then AWB</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text3)' }}>Courier</span>
              {['Bluedart', 'Delhivery'].map(c => (
                <button key={c} onClick={() => setPasteCourier(c)} style={{ ...stepBtn(pasteCourier === c ? 'dark' : 'ghost'), padding: '5px 10px' }}>{c}</button>
              ))}
            </div>
            <textarea value={pasteText} onChange={e => setPasteText(e.target.value)} rows={5} placeholder={'407-0269748-4145178 50912338841\nOD433188255110 14384520031'}
              style={{ ...stepInput, fontFamily: 'var(--font-mono)', resize: 'vertical' }} />
            {pasteRows.length > 0 && (
              <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {pasteRows.map((p, i) => (
                  <div key={i} style={{ color: p.problem ? 'var(--critical)' : 'var(--text2)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                    {p.problem ? '✕' : '✓'} {p.orderId} {p.awb}{p.problem ? ` — ${p.problem}` : ''}
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button onClick={() => { setPasteOpen(false); setPasteText('') }} style={stepBtn('ghost')}>Cancel</button>
              {(() => { const n = pasteRows.filter(p => !p.problem).length; return (
                <button onClick={() => void savePaste()} disabled={!n || busy === 'paste'} style={stepBtn(n ? 'accent' : 'off')}>Save {n || ''} AWB{n === 1 ? '' : 's'}</button>
              ) })()}
            </div>
          </div>
        )}

        {aShown.map(r => {
          const since = pickupSince(r), lateRow = isLate(since, now)
          const o = orders[r.order_id || ''], route = routeOf(r)
          const missing = [!o?.customer_name && 'customer', !o?.pincode && 'pincode', !o?.contact_number && 'phone'].filter(Boolean) as string[]
          return (
            <div key={r.id} style={{ ...stepCard, borderLeft: lateRow ? '4px solid var(--red)' : stepCard.border as string }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <button aria-label="Select" onClick={() => route.kind === 'bd' && setSel(s => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n })}
                  style={{ border: 'none', background: 'none', padding: 0, marginTop: 1, cursor: route.kind === 'bd' ? 'pointer' : 'default', color: route.kind === 'bd' ? 'var(--text)' : 'var(--border)' }}>
                  {sel.has(r.id) ? <CheckSquare size={18} /> : <Square size={18} />}
                </button>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13.5, wordBreak: 'break-all' }}>{r.order_id || 'No order linked'}</div>
                    <AgePill days={ageDays(since, now)} late={lateRow} />
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 2 }}>
                    {platformOf(r.order_id)} · {o?.barcode_sku || o?.sku || r.barcode || 'no SKU'} · {reasonOf(r)}
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 1 }}>
                    {o?.customer_name || '—'}{o?.city ? ` · ${o.city}` : ''}{o?.pincode ? ` ${o.pincode}` : ''}
                    {missing.length > 0 && <span style={{ color: 'var(--critical)', fontWeight: 700 }}> · Missing {missing.join(', ')}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
                    {route.kind === 'bd'
                      ? <span style={{ fontSize: 11.5, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: 'var(--green-bg, #e8f5ec)', color: 'var(--green, #1f7a3d)' }}>Blue Dart direct</span>
                      : <span style={{ fontSize: 11.5, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: 'var(--bg2)', color: 'var(--text2)' }}>Paste AWB · {route.why}</span>}
                    <span style={{ fontSize: 12, color: 'var(--text3)' }}>
                      {r.approved_at ? `Approved ${fmtD(r.approved_at)}${r.approved_by ? ` by ${who(r.approved_by)}` : ''}` : `Raised ${fmtD(r.created_at)} · no approval date`}
                    </span>
                    <span style={{ flex: 1 }} />
                    {closing !== r.id && <button onClick={() => { setClosing(r.id); setCloseReason(CLOSE_REASONS[0]); setCloseNote('') }} title="Can't be picked up" style={{ ...stepBtn('ghost'), padding: '4px 9px' }}><X size={12} /> Close</button>}
                  </div>
                </div>
              </div>
              {closing === r.id && (
                <div style={{ marginTop: 10, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>Close this return — why?</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {CLOSE_REASONS.map(x => <button key={x} onClick={() => setCloseReason(x)} style={{ ...stepBtn(closeReason === x ? 'dark' : 'ghost'), padding: '5px 10px' }}>{x}</button>)}
                  </div>
                  <input value={closeNote} onChange={e => setCloseNote(e.target.value)} placeholder={closeReason === 'Other' ? 'Write the reason (required)' : 'Note (optional)'} style={stepInput} />
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button onClick={() => { setClosing(null); setCloseNote('') }} style={stepBtn('ghost')}>Cancel</button>
                    <button disabled={busy === r.id || (closeReason === 'Other' && !closeNote.trim())} onClick={() => void close(r)} style={stepBtn('red')}>Close return</button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        {aList.length > 0 && !aShown.length && <div style={{ ...stepCard, textAlign: 'center', color: 'var(--text3)' }}>Nothing in this filter.</div>}
      </>) : (<>
        {/* ── In transit ── */}
        <StepChips value={tFilter} onChange={setTFilter} chips={[
          ['all', `All ${tList.length}`], ['pending', `Pickup pending ${tCount('pending')}`], ['moving', `Picked up / in transit ${tCount('picked') + tCount('transit')}`],
          ['arrived', `Delivered, not scanned ${tCount('arrived')}`], ['failed', `Pickup failed ${tCount('failed')}`], ['notshared', `Details not shared ${notShared}`],
        ]} />
        <div style={{ fontSize: 12, color: 'var(--text3)' }}>An order leaves this list when the warehouse scans the parcel in.</div>

        {tShown.map(r => {
          const o = orders[r.order_id || ''], st = stageOf(r.reverse_tracking_status), ui = STAGE_UI[st]
          const bookedAt = r.pickup_booked_at || r.created_at
          const dayX = Math.max(0, Math.floor((now - new Date(bookedAt).getTime()) / DAY))
          const sinceApproval = r.approved_at ? Math.max(0, Math.floor((now - new Date(r.approved_at).getTime()) / DAY)) : null
          const ds = dockets[r.id] || []
          const courier = r.reverse_courier || ''
          const direct = isBd(courier) && !!o?.tracking_number && !!elig[o.tracking_number]?.eligible
          return (
            <div key={r.id} style={{ ...stepCard, borderLeft: st === 'failed' ? '4px solid var(--red)' : stepCard.border as string }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13.5, wordBreak: 'break-all' }}>{r.order_id}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 2 }}>
                    {o?.barcode_sku || o?.sku || r.barcode || 'no SKU'} · {o?.customer_name || '—'}{o?.contact_number ? ` · ${o.contact_number}` : ''}
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 2, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                    {courier || 'Courier ?'} · {r.reverse_tracking_id}
                    {isBd(courier) && <a href={`${BD_LENS}/api/ext-label/${r.reverse_tracking_id}.pdf`} target="_blank" rel="noreferrer" style={{ marginLeft: 8, fontFamily: 'var(--font-sans)', fontSize: 12, color: 'var(--accent)' }}>Label</a>}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
                    Booked {fmtD(bookedAt)} · Day {dayX}{sinceApproval !== null ? ` · ${sinceApproval} days since approval` : ''}{ds.length > 1 ? ` · attempt ${ds.length}` : ''}
                  </div>
                </div>
                <div style={{ textAlign: 'right', flex: 'none' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 800, padding: '2px 8px', borderRadius: 10, background: ui.bg, color: ui.fg, whiteSpace: 'nowrap' }}>{ui.label}</span>
                  {r.reverse_tracking_label && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 3, maxWidth: 170 }}>{r.reverse_tracking_label}</div>}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                {r.details_shared_at
                  ? <span style={{ fontSize: 12, color: 'var(--green, #1f7a3d)', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle2 size={14} /> Shared {fmtDT(r.details_shared_at)}{r.details_shared_by ? ` · ${who(r.details_shared_by)}` : ''}</span>
                  : (<>
                    <span style={{ fontSize: 12, color: 'var(--critical)', fontWeight: 700 }}>Details not shared</span>
                    <button disabled={busy === r.id} onClick={() => void markShared(r)} style={{ ...stepBtn('ghost'), padding: '4px 10px' }}><Check size={12} /> Mark shared</button>
                  </>)}
                <span style={{ flex: 1 }} />
                {ds.length > 0 && <button onClick={() => setHistOpen(h => h === r.id ? null : r.id)} style={{ ...stepBtn('ghost'), padding: '4px 10px' }}><History size={12} /> Dockets ({ds.length})</button>}
                {pickedAlready(st)
                  ? <span style={{ fontSize: 11.5, color: 'var(--text3)' }}>Courier has it — no new pickup</span>
                  : raising !== r.id && <button onClick={() => { setRaising(r.id); setRaiseReason(RAISE_REASONS[0]); setRaiseNote(''); setRaiseAwb('') }} style={{ ...stepBtn('ghost'), padding: '4px 10px' }}><RotateCcw size={12} /> Raise pickup again</button>}
              </div>

              {histOpen === r.id && (
                <div style={{ marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                  {ds.map(d => (
                    <div key={d.id} style={{ fontSize: 12, padding: '3px 0', display: 'flex', gap: 8, flexWrap: 'wrap', color: d.status === 'active' ? 'var(--text)' : 'var(--text3)' }}>
                      <span style={{ fontWeight: 700 }}>#{d.attempt}</span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{d.awb}</span>
                      <span>{d.courier || ''}</span>
                      <span>{d.status === 'active' ? 'Active' : 'Replaced'}</span>
                      <span>{fmtD(d.raised_at)}{d.raised_by ? ` · ${who(d.raised_by)}` : ''}</span>
                      {d.reason && <span>· {d.reason}</span>}
                    </div>
                  ))}
                </div>
              )}

              {raising === r.id && (
                <div style={{ marginTop: 10, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>Raise pickup again — why?</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {RAISE_REASONS.map(x => <button key={x} onClick={() => setRaiseReason(x)} style={{ ...stepBtn(raiseReason === x ? 'dark' : 'ghost'), padding: '5px 10px' }}>{x}</button>)}
                  </div>
                  <input value={raiseNote} onChange={e => setRaiseNote(e.target.value)} placeholder={raiseReason === 'Other' ? 'Write the reason (required)' : 'Note (optional)'} style={stepInput} />
                  {direct
                    ? <div style={{ fontSize: 12, color: 'var(--text2)' }}>A new Blue Dart docket will be booked. The old one ({r.reverse_tracking_id}) is marked replaced — tell Blue Dart to cancel it.</div>
                    : <input value={raiseAwb} onChange={e => setRaiseAwb(e.target.value)} placeholder={`New ${courier || 'courier'} AWB`} style={{ ...stepInput, fontFamily: 'var(--font-mono)' }} />}
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button onClick={() => setRaising(null)} style={stepBtn('ghost')}>Cancel</button>
                    {(() => { const ok = (raiseReason !== 'Other' || !!raiseNote.trim()) && (direct || !!raiseAwb.trim()); return (
                      <button disabled={!ok || busy === r.id} onClick={() => void raiseAgain(r)} style={stepBtn(ok ? 'accent' : 'off')}>
                        {busy === r.id ? 'Booking…' : direct ? 'Book new docket' : 'Save new AWB'}
                      </button>
                    ) })()}
                  </div>
                </div>
              )}
            </div>
          )
        })}
        {tList.length > 0 && !tShown.length && <div style={{ ...stepCard, textAlign: 'center', color: 'var(--text3)' }}>Nothing in this filter.</div>}
        {!tList.length && <div style={{ ...stepCard, textAlign: 'center', color: 'var(--text3)' }}>No return pickups in transit.</div>}
      </>)}
    </div>
  )
}
