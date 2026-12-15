'use client'
// Returns journey — "Work by step" and "Track a return" views inside the Returns tab.
// Every open return sits in exactly one step; Refunds runs alongside once a return is received.
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { logOrderEvent } from '@/lib/orderEvents'
import { loadReturnPhotos, ReturnPhotosButton, type ReturnPhoto } from './ReturnPhotos'
import WheelDatePicker from './WheelDatePicker'
import { Search, X, RefreshCw, ArrowRight, Check, HelpCircle } from 'lucide-react'

export interface JRow {
  id: string
  order_id: string | null
  source: string | null
  return_type: string | null
  reason: string | null
  platform_reason: string | null
  actual_reason: string | null
  cancel_reason: string | null
  coord_state: string | null
  is_cancelled: boolean | null
  cancelled_at: string | null
  closed_untracked_at: string | null
  created_at: string
  created_by_email: string | null
  approved_at: string | null
  approved_by: string | null
  rejected_by: string | null
  pickup_booked_at: string | null
  pickup_booked_by: string | null
  reverse_tracking_id: string | null
  reverse_courier: string | null
  reverse_tracking_label: string | null
  warehouse_received: boolean | null
  warehouse_received_at: string | null
  inspected_at: string | null
  inspected_by: string | null
  damage_type: string | null
  treatment_state: string | null
  repaired_at: string | null
  recoated_at: string | null
  repacked_at: string | null
  repacked_barcode: string | null
  frame_barcode: string | null
  refund_status: string | null
  refund_type: string | null
  refunded_at: string | null
  sku_mismatch: boolean | null
}

const COLS = 'id,order_id,source,return_type,reason,platform_reason,actual_reason,cancel_reason,coord_state,is_cancelled,cancelled_at,closed_untracked_at,created_at,created_by_email,approved_at,approved_by,rejected_by,pickup_booked_at,pickup_booked_by,reverse_tracking_id,reverse_courier,reverse_tracking_label,warehouse_received,warehouse_received_at,inspected_at,inspected_by,damage_type,treatment_state,repaired_at,recoated_at,repacked_at,repacked_barcode,frame_barcode,refund_status,refund_type,refunded_at,sku_mismatch'

export type StepKey = 'req' | 'pick' | 'back' | 'insp' | 'fix' | 'stock' | 'done' | 'ref'
type Stage = Exclude<StepKey, 'ref' | 'done'> | 'scrap' | 'rejected' | 'closed'
// Returns that have ended without going back into stock.
const ENDED: Stage[] = ['scrap', 'rejected', 'closed']

export const isRto = (r: JRow) => r.return_type === 'rto' || r.source === 'rto_auto' || r.source === 'rto'
// 'not_needed' = marked No refund (with a reason) on Returns > Refund, so the refund step is settled.
export const isRefunded = (r: JRow) => r.refund_status === 'refunded' || r.refund_status === 'not_needed' || !!r.refunded_at

// Which step a return is at right now. Cancellation refunds (source 'cancelled') are not returns.
export function stageOf(r: JRow): Stage | null {
  if (r.source === 'cancelled') return null
  if (r.coord_state === 'cancelled') return 'rejected'
  if (r.is_cancelled || r.closed_untracked_at) return 'closed'
  if (r.coord_state === 'coordinating') return 'req'
  if (!r.warehouse_received) return (!r.reverse_tracking_id && !isRto(r)) ? 'pick' : 'back'
  if (!r.inspected_at) return 'insp'
  if (r.treatment_state === 'scrapped' || r.damage_type === 'scrap') return 'scrap'
  if (r.repacked_at) return 'stock'
  return 'fix'
}
// Refund lane: received, not refunded.
export const needsRefund = (r: JRow) => {
  const s = stageOf(r)
  return !!s && !['rejected', 'closed', 'req', 'pick', 'back'].includes(s) && !isRefunded(r)
}
// A stop that should have a date but doesn't (process started recently, or not recorded).
export const hasGap = (r: JRow) => buildStops(r, []).some(s => s.state === 'missing')
// When the return entered the step it is in now (for "days at this step").
export function enteredAt(r: JRow, k: StepKey): string {
  switch (k) {
    case 'req': return r.created_at
    case 'pick': return r.approved_at || r.created_at
    case 'back': return r.pickup_booked_at || r.created_at
    case 'insp': return r.warehouse_received_at || r.created_at
    case 'fix': return r.inspected_at || r.created_at
    case 'stock': return r.repacked_at || r.created_at
    case 'done': return r.closed_untracked_at || r.cancelled_at || r.inspected_at || r.created_at
    case 'ref': return r.warehouse_received_at || r.created_at
  }
}
const DAY = 86400000
export const daysSince = (iso: string, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY))

const STEPS: { k: StepKey; name: string; who: string; big: (n: number) => string; txt: string }[] = [
  { k: 'req', name: 'Requests', who: 'Vishaka · Priyanka', big: n => `${n} customer${n === 1 ? '' : 's'} want to return something`, txt: 'Call them, find the real reason, then approve or reject in CallLens.' },
  { k: 'pick', name: 'Book pickup', who: 'Aadarsh', big: n => `${n} approved return${n === 1 ? '' : 's'} need a pickup`, txt: 'Book the reverse pickup and add the pickup ID.' },
  { k: 'back', name: 'On the way', who: 'Aadarsh', big: n => `${n} return${n === 1 ? ' is' : 's are'} on the way back`, txt: 'Picked up, or a courier RTO, travelling to Kalyan. Chase anything stuck.' },
  { k: 'insp', name: 'Inspect', who: 'Hitik receives · Rahul checks', big: n => `${n} return${n === 1 ? ' is' : 's are'} at the warehouse, not checked yet`, txt: 'Open the box, take photos, and decide: sellable, cloth, foam, frame or scrap.' },
  { k: 'fix', name: 'Fix', who: 'Warehouse', big: n => `${n} return${n === 1 ? ' is' : 's are'} being fixed`, txt: 'Cloth and foam go to upholstery, frames go to recoat, sellable ones go straight to repack.' },
  { k: 'stock', name: 'Back in stock', who: 'Done', big: n => `${n} return${n === 1 ? ' is' : 's are'} sellable again`, txt: 'Repacked into a new box. This is where every return should end up.' },
  { k: 'done', name: 'Closed', who: 'Scrapped · rejected · closed', big: n => `${n} return${n === 1 ? '' : 's'} ended another way`, txt: 'Scrapped after inspection, rejected on the call, or closed without being tracked through.' },
  { k: 'ref', name: 'Refunds', who: 'Aadarsh', big: n => `${n} return${n === 1 ? ' has' : 's have'} arrived but ${n === 1 ? "isn't" : "aren't"} refunded`, txt: "The refund happens once the item reaches the warehouse; it doesn't wait for inspection." },
]

type Basis = 'req' | 'ord'
type Preset = '7d' | '30d' | '90d' | 'all' | 'custom'
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const fmtDay = (iso: string | null | undefined) => iso ? new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''
const login = (e: string | null | undefined) => e ? e.split('@')[0] + '@' : ''

export function rangeFor(p: Preset, custom: { from: string; to: string }, today = new Date()): { from: string | null; to: string | null } {
  if (p === 'all') return { from: null, to: null }
  if (p === 'custom') return { from: custom.from || null, to: custom.to || null }
  const n = p === '7d' ? 7 : p === '30d' ? 30 : 90
  const f = new Date(today); f.setDate(f.getDate() - n)
  return { from: isoDay(f), to: isoDay(today) }
}
export function inRange(day: string | null | undefined, r: { from: string | null; to: string | null }) {
  if (!r.from && !r.to) return true
  if (!day) return false
  const d = day.slice(0, 10)
  return (!r.from || d >= r.from) && (!r.to || d <= r.to)
}

const pill = (on: boolean) => ({ padding: '6px 12px', borderRadius: 20, border: `1px solid ${on ? 'var(--text)' : 'var(--border)'}`, background: on ? 'var(--text)' : 'var(--surface)', color: on ? '#fff' : 'var(--text2)', fontSize: 12.5, fontWeight: on ? 600 : 500, cursor: 'pointer' })
const btn = (primary: boolean) => ({ padding: '7px 14px', borderRadius: 8, border: `1px solid ${primary ? 'var(--text)' : 'var(--border2)'}`, background: primary ? 'var(--text)' : 'var(--surface)', color: primary ? '#fff' : 'var(--text)', fontSize: 13, fontWeight: 500, cursor: 'pointer' })
const panel = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12 }

export default function ReturnsJourney({ view, onView, onNavigate, onChanged, reloadSignal, trackId: trackIdProp, onTrackId }: {
  view: 'work' | 'track'
  onView: (v: 'work' | 'track') => void
  // Optional: let the parent control which return Track shows (e.g. opened from the Overview table).
  trackId?: string | null
  onTrackId?: (id: string | null) => void
  onNavigate?: (key: string) => void
  onChanged?: () => void
  reloadSignal?: number
}) {
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<JRow[]>([])
  const [orderInfo, setOrderInfo] = useState<Record<string, { date: string | null; sku: string | null }>>({})
  const [loading, setLoading] = useState(false)
  const [basis, setBasis] = useState<Basis>('req')
  const [preset, setPreset] = useState<Preset>('all')
  const [custom, setCustom] = useState<{ from: string; to: string }>(() => { const t = new Date(); const f = new Date(t); f.setDate(f.getDate() - 30); return { from: isoDay(f), to: isoDay(t) } })
  const [draft, setDraft] = useState(custom)
  const [popOpen, setPopOpen] = useState(false)
  const [step, setStep] = useState<StepKey>('insp')
  const [sub, setSub] = useState<'all' | 'late' | 'gaps' | 'customer' | 'rto'>('all')
  const [limit, setLimit] = useState(20)
  const [trackIdLocal, setTrackIdLocal] = useState<string | null>(null)
  const trackId = trackIdProp !== undefined ? trackIdProp : trackIdLocal
  const setTrackId = onTrackId || setTrackIdLocal
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const all = await fetchAllRows<JRow>((from, to) => supabase.from('returns').select(COLS).neq('source', 'cancelled').order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    setRows(all)
    const ids = Array.from(new Set(all.map(r => r.order_id).filter(Boolean) as string[]))
    const info: Record<string, { date: string | null; sku: string | null }> = {}
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await supabase.from('dispatch_orders').select('order_id, order_date, sku').in('order_id', ids.slice(i, i + 100))
      for (const o of (data || []) as { order_id: string; order_date: string | null; sku: string | null }[]) {
        const cur = info[o.order_id]
        if (!cur) info[o.order_id] = { date: o.order_date, sku: o.sku }
        else if (o.order_date && (!cur.date || o.order_date < cur.date)) cur.date = o.order_date
      }
    }
    setOrderInfo(info)
    setLoading(false)
  }, [supabase])
  useEffect(() => { load() }, [load, reloadSignal])

  const range = useMemo(() => rangeFor(preset, custom), [preset, custom])
  const inWindow = useMemo(() => rows.filter(r => inRange(basis === 'req' ? r.created_at : (r.order_id ? orderInfo[r.order_id]?.date : null), range)), [rows, basis, range, orderInfo])

  const byStep = useMemo(() => {
    const m: Record<StepKey, JRow[]> = { req: [], pick: [], back: [], insp: [], fix: [], stock: [], done: [], ref: [] }
    for (const r of inWindow) {
      const s = stageOf(r)
      if (s && ENDED.includes(s)) m.done.push(r)
      else if (s && s in m) m[s as StepKey].push(r)
      if (needsRefund(r)) m.ref.push(r)
    }
    for (const k of Object.keys(m) as StepKey[]) m[k].sort((a, b) => enteredAt(a, k).localeCompare(enteredAt(b, k)))
    return m
  }, [inWindow])
  const endedSplit = useMemo(() => { const c = { scrap: 0, rejected: 0, closed: 0 }; for (const r of byStep.done) c[stageOf(r) as 'scrap'] += 1; return c }, [byStep])

  const lateCount = (k: StepKey, d: number) => byStep[k].filter(r => daysSince(enteredAt(r, k)) > d).length
  const shown = useMemo(() => byStep[step].filter(r => sub === 'all' ? true : sub === 'late' ? daysSince(enteredAt(r, step)) > 7 : sub === 'gaps' ? hasGap(r) : sub === 'rto' ? isRto(r) : !isRto(r)), [byStep, step, sub])
  useEffect(() => { setLimit(20) }, [step, sub, basis, preset, custom])

  const rangeLabel = preset === 'all' ? 'All time' : `${fmtDay(range.from)} – ${fmtDay(range.to)}`

  // ── Inline actions (the rest open the tab where the work happens) ──
  const [pickDraft, setPickDraft] = useState<Record<string, { id: string; courier: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const savePickup = async (r: JRow) => {
    const d = pickDraft[r.id]; if (!d?.id.trim()) return
    setBusy(r.id)
    const { data: { user } } = await supabase.auth.getUser()
    const now = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ reverse_tracking_id: d.id.trim(), reverse_courier: d.courier || null, coord_state: 'picked_up', pickup_booked_at: now, pickup_booked_by: user?.email ?? null, updated_at: now }).eq('id', r.id)
    if (!error) {
      void logOrderEvent(r.order_id ?? '', 'return', `Reverse pickup booked · ${d.id.trim()}${d.courier ? ` · ${d.courier}` : ''}`, null)
      setRows(p => p.map(x => x.id === r.id ? { ...x, reverse_tracking_id: d.id.trim(), reverse_courier: d.courier || null, coord_state: 'picked_up', pickup_booked_at: now, pickup_booked_by: user?.email ?? null } : x))
      setPickDraft(p => { const n = { ...p }; delete n[r.id]; return n })
      setMsg(`✓ Pickup saved for ${r.order_id}`); onChanged?.()
    } else setMsg('Could not save: ' + error.message)
    setBusy(null)
  }
  const markRefunded = async (r: JRow) => {
    if (r.sku_mismatch) { setMsg(`${r.order_id} has a SKU mismatch. Clear it in the Returns list before refunding.`); return }
    setBusy(r.id)
    const now = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ refund_status: 'refunded', refund_type: r.refund_type || 'full', refunded_at: now, updated_at: now }).eq('id', r.id)
    if (!error) {
      void logOrderEvent(r.order_id ?? '', 'return', `Refund issued · ${r.refund_type || 'full'}`, null)
      setRows(p => p.map(x => x.id === r.id ? { ...x, refund_status: 'refunded', refund_type: r.refund_type || 'full', refunded_at: now } : x))
      setMsg(`✓ ${r.order_id} marked refunded`); onChanged?.()
    } else setMsg('Could not save: ' + error.message)
    setBusy(null)
  }
  const goTreatment = () => { onNavigate?.('wh:returns-repair') }

  const openTrack = (r: JRow) => { setTrackId(r.id); onView('track') }
  const cur = STEPS.find(s => s.k === step)!

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 16 }}>
      {view === 'work' && (<>
        {/* Date filter */}
        <div style={{ ...panel, display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px', flexWrap: 'wrap' as const, position: 'relative' as const }}>
          <span style={{ fontSize: 12.5, color: 'var(--text3)' }}>Show returns by</span>
          <div style={{ display: 'flex', background: 'var(--bg2)', padding: 3, borderRadius: 8 }}>
            {([['req', 'Return requested'], ['ord', 'Order date']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setBasis(k)} style={{ padding: '6px 12px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 500, background: basis === k ? 'var(--surface)' : 'transparent', color: basis === k ? 'var(--text)' : 'var(--text2)', boxShadow: basis === k ? '0 1px 2px rgba(0,0,0,.06)' : 'none' }}>{l}</button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
            {([['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['all', 'All time']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setPreset(k)} style={pill(preset === k)}>{l}</button>
            ))}
            <button onClick={() => { setDraft(custom); setPopOpen(o => !o) }} style={pill(preset === 'custom')}>Custom ▾</button>
          </div>
          <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--text2)' }}>{basis === 'req' ? 'Requested' : 'Ordered'} <b style={{ color: 'var(--text)' }}>{rangeLabel}</b></span>
          <button onClick={load} title="Reload" style={{ ...btn(false), padding: '6px 9px', display: 'flex' }}><RefreshCw size={13} className={loading ? 'spin' : ''} /></button>
          {popOpen && (
            <div style={{ position: 'absolute' as const, top: 'calc(100% + 6px)', right: 16, zIndex: 40, ...panel, borderColor: 'var(--border2)', boxShadow: 'var(--shadow-md)', padding: 18, display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
              <div style={{ display: 'flex', gap: 18 }}>
                <div><div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', letterSpacing: '.05em', marginBottom: 8 }}>FROM</div><WheelDatePicker value={draft.from} onChange={v => setDraft(d => ({ ...d, from: v }))} /></div>
                <div><div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', letterSpacing: '.05em', marginBottom: 8 }}>TO</div><WheelDatePicker value={draft.to} onChange={v => setDraft(d => ({ ...d, to: v }))} /></div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button onClick={() => setPopOpen(false)} style={btn(false)}>Cancel</button>
                <button onClick={() => { const f = draft.from <= draft.to ? draft : { from: draft.to, to: draft.from }; setCustom(f); setPreset('custom'); setPopOpen(false) }} style={btn(true)}>Apply</button>
              </div>
            </div>
          )}
        </div>

        {/* Step tabs */}
        <div style={{ display: 'flex', alignItems: 'stretch', overflowX: 'auto' as const }}>
          {STEPS.map((s, i) => {
            const on = s.k === step, side = s.k === 'ref', n = byStep[s.k].length
            const late = preset === 'all' && basis === 'req' && s.k !== 'stock' && s.k !== 'done' && s.k !== 'ref' ? (() => { const l30 = lateCount(s.k, 30), l7 = lateCount(s.k, 7); return l30 > l7 / 2 && l30 ? `${l30} over 30 days` : l7 ? `${l7} over 7 days` : '' })() : s.k === 'ref' ? 'received, not refunded' : ''
            return (
              <button key={s.k} onClick={() => { setStep(s.k); setSub('all') }} style={{
                flex: side ? 0.9 : 1, minWidth: 140, textAlign: 'left' as const, cursor: 'pointer', padding: '14px 14px 12px', fontFamily: 'inherit',
                background: on ? 'var(--text)' : 'var(--surface)', color: on ? '#fff' : 'var(--text)',
                border: `1px ${side && !on ? 'dashed' : 'solid'} ${on ? 'var(--text)' : 'var(--border)'}`,
                borderRight: side || i === STEPS.length - 2 ? undefined : 'none',
                borderRadius: side ? 12 : i === 0 ? '12px 0 0 12px' : i === STEPS.length - 2 ? '0 12px 12px 0' : 0,
                marginLeft: side ? 14 : 0,
              }}>
                <div style={{ width: 22, height: 22, borderRadius: '50%', background: on ? '#fff' : 'var(--bg2)', color: on ? 'var(--text)' : 'var(--text2)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 600, marginBottom: 8 }}>{side ? '₹' : i + 1}</div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{s.name}</div>
                <div style={{ fontSize: 12.5, color: on ? '#E7E3DD' : 'var(--text3)' }}>{s.who}</div>
                <div style={{ fontSize: 26, fontWeight: 600, fontFamily: 'var(--font-mono)', marginTop: 6, lineHeight: 1.1 }}>{loading && !rows.length ? '…' : n}</div>
                <div style={{ fontSize: 12, color: on ? '#E7E3DD' : 'var(--critical)', minHeight: 18 }}>{late}</div>
              </button>
            )
          })}
        </div>

        {/* Step explainer + sub-filters */}
        <div style={{ ...panel, display: 'flex', gap: 16, alignItems: 'center', padding: '18px 22px', flexWrap: 'wrap' as const }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>{cur.big(byStep[step].length)}</div>
            <div style={{ color: 'var(--text2)', fontSize: 14 }}>{cur.txt}{step === 'done' ? ` ${endedSplit.scrap} scrapped · ${endedSplit.rejected} rejected · ${endedSplit.closed} closed.` : ''}</div>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {([['all', 'All'], ...(step === 'stock' || step === 'done' ? [] : [['late', 'Waiting over 7 days']]), ['gaps', 'Missing a date'], ['customer', 'Customer'], ['rto', 'RTO']] as [typeof sub, string][]).map(([k, l]) => (
              <button key={k} onClick={() => setSub(k)} style={{ ...pill(false), border: `1px solid ${sub === k ? 'var(--text)' : 'var(--border)'}`, fontWeight: sub === k ? 600 : 500, color: 'var(--text)' }}>{l}</button>
            ))}
          </div>
        </div>
        {msg && <div style={{ fontSize: 13, color: msg.startsWith('✓') ? 'var(--dispatched)' : 'var(--critical)' }}>{msg}</div>}

        {/* Cards */}
        {shown.length === 0 ? (
          <div style={{ ...panel, padding: 30, textAlign: 'center' as const, color: 'var(--text3)' }}>{loading ? 'Loading…' : 'Nothing here for this range.'}</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))', gap: 12 }}>
            {shown.slice(0, limit).map(r => {
              const d = daysSince(enteredAt(r, step))
              const sku = (r.order_id && orderInfo[r.order_id]?.sku) || ''
              const why = step === 'back' ? [r.reverse_courier, isRto(r) ? 'RTO' : (r.actual_reason || r.reason), r.reverse_tracking_label].filter(Boolean).join(' · ')
                : step === 'fix' ? `${r.damage_type || '—'}${r.damage_type === 'frame' ? ' · recoat' : r.damage_type === 'sellable' ? ' · repack' : r.damage_type === 'cloth' || r.damage_type === 'foam' ? ' · upholstery' : ''}`
                : step === 'stock' ? `New box ${r.repacked_barcode || '—'}`
                : step === 'done' ? (stageOf(r) === 'scrap' ? 'Scrapped after inspection' : stageOf(r) === 'rejected' ? `Rejected${r.cancel_reason ? ` · ${r.cancel_reason}` : ''}` : r.closed_untracked_at ? 'Closed · not tracked through' : 'Return cancelled')
                : isRto(r) && !r.actual_reason ? 'Courier RTO' : (r.actual_reason || r.platform_reason || r.reason || '—')
              const pd = pickDraft[r.id]
              return (
                <div key={r.id} onClick={e => { if (!(e.target as HTMLElement).closest('button,input,select')) openTrack(r) }}
                  style={{ ...panel, padding: '18px 20px', cursor: 'pointer', display: 'grid', gridTemplateColumns: '1fr auto', gap: '6px 16px' }}>
                  <div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 500 }}>{r.order_id || '(no order)'}</div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)' }}>{sku}{isRto(r) ? ' · RTO' : ''}</div>
                  </div>
                  <div style={{ textAlign: 'right' as const, fontSize: 13, fontWeight: 600, color: step === 'done' || step === 'stock' ? 'var(--text2)' : d > 30 ? 'var(--critical)' : d > 7 ? 'var(--today)' : 'var(--text)' }}>
                    {d === 0 ? 'Today' : `${d} day${d === 1 ? '' : 's'}`}<div style={{ fontWeight: 400, color: 'var(--text3)', fontSize: 11.5 }}>{step === 'done' || step === 'stock' ? 'ago' : 'at this step'}</div>
                  </div>
                  <div style={{ gridColumn: '1 / 3', color: 'var(--text2)', fontSize: 14 }}>{why}</div>
                  <div style={{ gridColumn: '1 / 3', display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, paddingTop: 12, borderTop: '1px solid var(--bg2)', flexWrap: 'wrap' as const }}>
                    {step === 'req' && onNavigate && <button onClick={() => onNavigate('returncalls')} style={btn(true)}>Open Calls</button>}
                    {step === 'pick' && (<>
                      <input value={pd?.id ?? ''} onChange={e => setPickDraft(p => ({ ...p, [r.id]: { id: e.target.value, courier: p[r.id]?.courier ?? 'Delhivery' } }))} placeholder="Pickup / reverse AWB"
                        style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border2)', fontSize: 13, fontFamily: 'var(--font-mono)', width: 170, background: 'var(--surface)', color: 'var(--text)' }} />
                      <select value={pd?.courier ?? 'Delhivery'} onChange={e => setPickDraft(p => ({ ...p, [r.id]: { id: p[r.id]?.id ?? '', courier: e.target.value } }))}
                        style={{ padding: '7px 8px', borderRadius: 8, border: '1px solid var(--border2)', fontSize: 13, background: 'var(--surface)', color: 'var(--text)' }}>
                        {['Delhivery', 'Bluedart', 'Shiprocket', 'Ekart', 'Amazon', 'Other'].map(c => <option key={c}>{c}</option>)}
                      </select>
                      <button disabled={!pd?.id.trim() || busy === r.id} onClick={() => savePickup(r)} style={{ ...btn(true), opacity: pd?.id.trim() ? 1 : 0.4 }}>{busy === r.id ? 'Saving…' : 'Save pickup'}</button>
                    </>)}
                    {(step === 'insp' || step === 'fix') && onNavigate && <button onClick={goTreatment} style={btn(true)}>{step === 'insp' ? 'Inspect in RTO Treatment' : 'Open RTO Treatment'}</button>}
                    {step === 'ref' && <button disabled={busy === r.id} onClick={() => markRefunded(r)} style={btn(true)}>{busy === r.id ? 'Saving…' : 'Mark refunded'}</button>}
                    <span style={{ marginLeft: 'auto', color: 'var(--text3)', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>See full journey <ArrowRight size={12} /></span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {shown.length > limit && (
          <div style={{ textAlign: 'center' as const }}><button onClick={() => setLimit(l => l + 40)} style={btn(false)}>Show more · {shown.length - limit} left</button></div>
        )}
        {shown.length > 0 && <div style={{ textAlign: 'center' as const, color: 'var(--text3)', fontSize: 12.5 }}>Oldest first · {Math.min(limit, shown.length)} of {shown.length}</div>}
      </>)}

      {view === 'track' && <TrackView rows={rows} orderInfo={orderInfo} trackId={trackId} setTrackId={setTrackId} supabase={supabase} />}
    </div>
  )
}

// ─────────────────────────── Track a return ───────────────────────────
type Ev = { title: string; created_by_email: string | null; created_at: string }
type Stop = { name: string; at: string | null; who: string; state: 'done' | 'missing' | 'todo' | 'skip' | 'bad' }

export function buildStops(r: JRow, ev: Ev[]): Stop[] {
  const stops = buildOpenStops(r, ev)
  if (stageOf(r) !== 'closed') return stops
  // Closed without going back to stock: drop the steps it never reached and end the road there.
  while (stops.length && stops[stops.length - 1].state === 'todo') stops.pop()
  stops.push({ name: 'Closed', at: r.closed_untracked_at || r.cancelled_at, who: r.closed_untracked_at ? 'not tracked through' : 'return cancelled', state: 'bad' })
  return stops
}
function buildOpenStops(r: JRow, ev: Ev[]): Stop[] {
  const find = (re: RegExp) => ev.find(e => re.test(e.title))
  const rto = isRto(r)
  const received = !!r.warehouse_received
  const reqEv = find(/Marked as customer return|Return created|Marked as RTO/)
  const recEv = find(/received/i)
  const stops: Stop[] = []
  stops.push({ name: rto ? 'RTO started' : 'Requested', at: r.created_at, who: login(reqEv?.created_by_email || r.created_by_email), state: 'done' })
  if (rto) {
    stops.push({ name: 'Approved', at: null, who: 'Not needed for RTO', state: 'skip' })
    stops.push({ name: 'Pickup booked', at: null, who: 'Courier brings it back', state: 'skip' })
  } else if (r.coord_state === 'cancelled') {
    stops.push({ name: 'Rejected', at: r.cancelled_at, who: [login(r.rejected_by), r.cancel_reason].filter(Boolean).join(' · ') || 'not saved', state: 'bad' })
    return stops
  } else {
    const past = r.coord_state !== 'coordinating'
    stops.push(r.approved_at ? { name: 'Approved', at: r.approved_at, who: login(r.approved_by), state: 'done' } : { name: 'Approved', at: null, who: past ? 'date not saved' : 'Vishaka / Priyanka', state: past ? 'missing' : 'todo' })
    stops.push(r.pickup_booked_at ? { name: 'Pickup booked', at: r.pickup_booked_at, who: [login(r.pickup_booked_by), r.reverse_tracking_id].filter(Boolean).join(' · '), state: 'done' }
      : r.reverse_tracking_id || received ? { name: 'Pickup booked', at: null, who: r.reverse_tracking_id ? `AWB ${r.reverse_tracking_id} · date not saved` : 'date not saved', state: 'missing' }
      : { name: 'Pickup booked', at: null, who: 'Aadarsh', state: 'todo' })
  }
  stops.push(received ? { name: 'Received', at: r.warehouse_received_at, who: login(recEv?.created_by_email) || 'Hitik', state: r.warehouse_received_at ? 'done' : 'missing' } : { name: 'Received', at: null, who: 'Hitik', state: 'todo' })
  stops.push(r.inspected_at ? { name: 'Inspected', at: r.inspected_at, who: [login(r.inspected_by), r.damage_type].filter(Boolean).join(' · '), state: 'done' } : { name: 'Inspected', at: null, who: 'Rahul', state: 'todo' })
  const scrap = r.treatment_state === 'scrapped' || r.damage_type === 'scrap'
  if (scrap) { stops.push({ name: 'Scrapped', at: r.inspected_at, who: 'not repairable', state: 'bad' }); return stops }
  const fixAt = r.recoated_at || r.repaired_at
  stops.push(r.damage_type === 'sellable' ? { name: 'Fixed', at: null, who: 'not needed', state: 'skip' }
    : fixAt ? { name: r.recoated_at ? 'Recoated' : 'Repaired', at: fixAt, who: r.damage_type || '', state: 'done' }
    : r.repacked_at ? { name: 'Fixed', at: null, who: 'date not saved', state: 'missing' }
    : { name: 'Fixed', at: null, who: r.damage_type ? `${r.damage_type} · warehouse` : 'warehouse', state: 'todo' })
  stops.push(r.repacked_at ? { name: 'In stock', at: r.repacked_at, who: `new box ${r.repacked_barcode || ''}`, state: 'done' } : { name: 'In stock', at: null, who: 'Pack Map', state: 'todo' })
  return stops
}

function TrackView({ rows, orderInfo, trackId, setTrackId, supabase }: {
  rows: JRow[]; orderInfo: Record<string, { date: string | null; sku: string | null }>; trackId: string | null; setTrackId: (id: string | null) => void; supabase: ReturnType<typeof createClient>
}) {
  const [q, setQ] = useState('')
  const [ev, setEv] = useState<Ev[]>([])
  const [photos, setPhotos] = useState<ReturnPhoto[] | undefined>(undefined)
  const inputRef = useRef<HTMLInputElement>(null)
  const r = rows.find(x => x.id === trackId) || null
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase(); if (s.length < 3) return []
    return rows.filter(x => (x.order_id || '').toLowerCase().includes(s) || (x.reverse_tracking_id || '').toLowerCase().includes(s) || (x.frame_barcode || '').toLowerCase().includes(s) || (x.repacked_barcode || '').toLowerCase().includes(s)).slice(0, 12)
  }, [q, rows])
  useEffect(() => { if (!trackId) inputRef.current?.focus() }, [trackId])
  useEffect(() => {
    if (!r?.order_id) { setEv([]); setPhotos(undefined); return }
    let off = false
    supabase.from('dispatch_order_events').select('title, created_by_email, created_at').eq('order_id', r.order_id).in('event_type', ['return', 'call', 'note']).order('created_at').then(({ data }) => { if (!off) setEv((data || []) as Ev[]) })
    loadReturnPhotos(supabase, [r.id]).then(m => { if (!off) setPhotos(m[r.id] || []) })
    return () => { off = true }
  }, [r?.id, r?.order_id, supabase])

  const stops = r ? buildStops(r, ev) : []
  const dated = stops.map((s, i) => ({ i, t: s.at ? new Date(s.at).getTime() : null })).filter(x => x.t != null) as { i: number; t: number }[]
  const gaps: Record<number, number> = {}
  for (let j = 1; j < dated.length; j++) gaps[dated[j].i] = Math.round((dated[j].t - dated[j - 1].t) / DAY)
  const maxGapIdx = Object.entries(gaps).sort((a, b) => b[1] - a[1])[0]
  const total = r?.repacked_at ? Math.round((new Date(r.repacked_at).getTime() - new Date(r.created_at).getTime()) / DAY) : null
  const openFor = r && !r.repacked_at && !ENDED.includes(stageOf(r) as Stage) ? daysSince(r.created_at) : null

  const circle = (s: Stop) => {
    const base = { width: 32, height: 32, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 10px', fontWeight: 600, fontSize: 13, boxSizing: 'border-box' as const }
    if (s.state === 'done') return <div style={{ ...base, background: 'var(--dispatched)', color: '#fff', border: '3px solid var(--surface)' }}><Check size={15} /></div>
    if (s.state === 'missing') return <div style={{ ...base, background: 'var(--surface)', color: 'var(--critical)', border: '2px dashed var(--critical)' }}><HelpCircle size={15} /></div>
    if (s.state === 'bad') return <div style={{ ...base, background: 'var(--critical)', color: '#fff', border: '3px solid var(--surface)' }}><X size={15} /></div>
    if (s.state === 'skip') return <div style={{ ...base, background: 'var(--bg2)', color: 'var(--text3)', border: '3px solid var(--surface)' }}>–</div>
    return <div style={{ ...base, background: 'var(--surface)', border: '2px solid var(--border2)' }} />
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
      <div style={{ position: 'relative' as const, maxWidth: 520 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, ...panel, borderColor: 'var(--border2)', borderRadius: 10, padding: '10px 14px' }}>
          <Search size={15} style={{ color: 'var(--text3)' }} />
          <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)} placeholder="Type an order ID, pickup AWB, frame or box barcode"
            style={{ border: 'none', outline: 'none', flex: 1, fontSize: 14, background: 'transparent', color: 'var(--text)', fontFamily: 'var(--font-sans)' }} />
          {q && <button onClick={() => setQ('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0, display: 'flex' }}><X size={14} /></button>}
        </div>
        {hits.length > 0 && (
          <div style={{ position: 'absolute' as const, top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 30, ...panel, boxShadow: 'var(--shadow-md)', overflow: 'hidden' }}>
            {hits.map(h => (
              <button key={h.id} onClick={() => { setTrackId(h.id); setQ('') }} style={{ width: '100%', textAlign: 'left' as const, padding: '10px 14px', background: 'none', border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'center' }}>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text)' }}>{h.order_id}</span>
                <span style={{ fontSize: 12, color: 'var(--text3)' }}>{isRto(h) ? 'RTO' : 'Customer'} · {fmtDay(h.created_at)}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text2)' }}>{STEPS.find(s => s.k === stageOf(h))?.name || stageOf(h) || ''}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {!r ? (
        <div style={{ ...panel, padding: 40, textAlign: 'center' as const, color: 'var(--text3)' }}>Search for a return, or click any card in “Work by step”, to see its whole journey.</div>
      ) : (
        <div style={{ ...panel, borderRadius: 14, padding: '26px 30px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 20, marginBottom: 30, flexWrap: 'wrap' as const }}>
            <div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 600 }}>{r.order_id}</div>
              <div style={{ color: 'var(--text2)', marginTop: 2, fontSize: 14 }}>
                {[isRto(r) ? 'Courier RTO' : 'Customer return', r.order_id && orderInfo[r.order_id]?.sku, r.order_id && orderInfo[r.order_id]?.date ? `ordered ${fmtDay(orderInfo[r.order_id].date)}` : null,
                  r.platform_reason || r.reason ? `said "${r.platform_reason || r.reason}"` : null, r.actual_reason ? `real reason: ${r.actual_reason}` : null].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div style={{ textAlign: 'right' as const }}>
              {total != null ? (<><b style={{ fontSize: 28, fontFamily: 'var(--font-mono)' }}>{total} days</b><div style={{ color: 'var(--text3)', fontSize: 12.5 }}>request → back in stock</div></>)
                : openFor != null ? (<><b style={{ fontSize: 28, fontFamily: 'var(--font-mono)', color: openFor > 30 ? 'var(--critical)' : 'var(--text)' }}>{openFor} days</b><div style={{ color: 'var(--text3)', fontSize: 12.5 }}>open so far</div></>)
                : <div style={{ color: 'var(--text3)', fontSize: 13 }}>{stageOf(r) === 'rejected' ? 'Request rejected' : stageOf(r) === 'closed' ? 'Closed' : 'Scrapped'}</div>}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${stops.length}, 1fr)`, position: 'relative' as const, margin: '0 10px 6px' }}>
            <div style={{ position: 'absolute' as const, left: `${50 / stops.length}%`, right: `${50 / stops.length}%`, top: 15, height: 3, background: 'var(--border2)' }} />
            {stops.map((s, i) => (
              <div key={i} style={{ textAlign: 'center' as const, position: 'relative' as const, zIndex: 1, padding: '0 4px' }}>
                {circle(s)}
                <div style={{ fontWeight: 600, fontSize: 13, color: s.state === 'todo' ? 'var(--text3)' : 'var(--text)' }}>{s.name}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{s.at ? fmtDay(s.at) : s.state === 'missing' ? 'not saved' : s.state === 'todo' ? 'waiting' : '—'}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>{s.who}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${stops.length}, 1fr)`, margin: '4px 10px 26px' }}>
            {stops.map((_, i) => (
              <span key={i} style={{ fontSize: 11.5, textAlign: 'center' as const, transform: 'translateX(-50%)', color: maxGapIdx && Number(maxGapIdx[0]) === i && gaps[i] > 3 ? 'var(--today)' : 'var(--text3)', fontWeight: maxGapIdx && Number(maxGapIdx[0]) === i && gaps[i] > 3 ? 600 : 400 }}>
                {gaps[i] != null ? `${gaps[i]} day${gaps[i] === 1 ? '' : 's'}` : ''}
              </span>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, borderTop: '1px solid var(--border)', paddingTop: 20 }}>
            <Fact k="Refund" v={isRefunded(r) ? `Done${r.refunded_at ? ` ${fmtDay(r.refunded_at)}` : ''}${r.refunded_at && r.warehouse_received_at && fmtDay(r.refunded_at) === fmtDay(r.warehouse_received_at) ? ', the day it arrived' : ''}` : r.warehouse_received ? 'Pending' : 'After it arrives'} />
            <Fact k="Slowest part" v={maxGapIdx && gaps[Number(maxGapIdx[0])] > 0 ? `Before “${stops[Number(maxGapIdx[0])].name}”, ${maxGapIdx[1]} days` : '—'} />
            <Fact k="Frame" v={r.frame_barcode || '—'} mono />
            <div><div style={{ fontSize: 12, color: 'var(--text3)' }}>Photos</div>
              <div style={{ fontWeight: 600, marginTop: 2, display: 'flex', alignItems: 'center', gap: 8 }}>{photos === undefined ? '…' : photos.length ? <>{photos.length} <ReturnPhotosButton sb={supabase} photos={photos} /></> : 'None added'}</div></div>
          </div>
          {stops.some(s => s.state === 'missing') && (
            <div style={{ marginTop: 20, background: 'var(--surface2)', borderRadius: 10, padding: '12px 16px', color: 'var(--text2)', fontSize: 13 }}>
              The dashed circles are steps that happened but have no date saved, either because they came before that step was tracked (approval and pickup dates start 5 Dec) or because it wasn't recorded. These are the gaps to clear with the team.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Fact({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div><div style={{ fontSize: 12, color: 'var(--text3)' }}>{k}</div><div style={{ fontWeight: 600, marginTop: 2, fontFamily: mono ? 'var(--font-mono)' : undefined }}>{v}</div></div>
}
