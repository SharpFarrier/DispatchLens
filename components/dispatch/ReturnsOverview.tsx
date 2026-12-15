'use client'
// Returns overview — requests & decisions, return rate, reasons, how each return ended,
// what returns cost and what comes back. Plus the full returns table (filter + sort per column).
import { useState, useEffect, useMemo, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import WheelDatePicker from './WheelDatePicker'
import { useExportGate } from './exportGate'
import { RefreshCw, X, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react'

type Plat = 'Amazon' | 'Flipkart' | 'Website'
export interface ORow {
  id: string; order_id: string | null; source: string | null; return_type: string | null
  reason: string | null; platform_reason: string | null; actual_reason: string | null
  coord_state: string | null; is_cancelled: boolean | null; closed_untracked_at: string | null
  created_at: string; refund_status: string | null; refunded_at: string | null
  warehouse_received: boolean | null; warehouse_received_at: string | null
  inspected_at: string | null; damage_type: string | null; treatment_state: string | null; repacked_at: string | null
}
const COLS = 'id,order_id,source,return_type,reason,platform_reason,actual_reason,coord_state,is_cancelled,closed_untracked_at,created_at,refund_status,refunded_at,warehouse_received,warehouse_received_at,inspected_at,damage_type,treatment_state,repacked_at'

export const platformOf = (id: string | null): Plat => !id ? 'Website' : /^OD/.test(id) ? 'Flipkart' : /^\d{3}-\d{7}-\d{7}$/.test(id) ? 'Amazon' : 'Website'
export const isRtoO = (r: ORow) => r.return_type === 'rto' || r.source === 'rto' || r.source === 'rto_auto'
export const reasonOf = (r: ORow) => (r.actual_reason || r.platform_reason || r.reason || '').trim() || '(none)'

const US = ['Item damaged due to poor packaging', 'In-transit Damage', 'Different from what was ordered', 'Missing parts or accessories']
const PR = ['Manufacturing Defect', 'Alignment Issue', 'Noise Issue', 'Customer not Satisfied with Quality']
const CU = ['Size Issue', 'No Need', 'No longer needed', 'Self Ship Return', 'Delay in Delivery', 'Customer Refused Delivery']
export type Group = 'Our mistake' | 'Product issue' | 'Customer choice' | 'Unclear'
export const groupOf = (reason: string): Group => US.includes(reason) ? 'Our mistake' : PR.includes(reason) ? 'Product issue' : CU.includes(reason) ? 'Customer choice' : 'Unclear'

export type Decision = 'Waiting' | 'Rejected' | 'Approved' | 'RTO'
export function decisionOf(r: ORow): Decision {
  if (isRtoO(r)) return 'RTO'
  if (r.coord_state === 'coordinating') return 'Waiting'
  if (r.coord_state === 'cancelled' || r.is_cancelled) return 'Rejected'
  return 'Approved'
}
export type Outcome = 'Came back' | 'Rejected, not refunded' | 'Still open' | 'Refunded, not back' | 'Rejected, but refunded'
export function outcomeOf(r: ORow, platRefunded: boolean): Outcome {
  const refd = r.refund_status === 'refunded' || !!r.refunded_at || platRefunded
  const rej = r.coord_state === 'cancelled' || !!r.is_cancelled
  if (r.warehouse_received) return 'Came back'
  if (rej) return refd ? 'Rejected, but refunded' : 'Rejected, not refunded'
  return refd ? 'Refunded, not back' : 'Still open'
}

type Preset = 'thism' | 'lastm' | '3m' | 'all' | 'custom'
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function presetRange(p: Preset, custom: { from: string; to: string }, now = new Date()): { from: string; to: string } {
  const t = iso(now)
  if (p === 'all') return { from: '2000-01-01', to: '2999-12-31' }
  if (p === 'custom') return custom
  if (p === 'thism') return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: t }
  if (p === 'lastm') return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) }
  const f = new Date(now); f.setMonth(f.getMonth() - 3); return { from: iso(f), to: t }
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
const pct = (a: number, b: number) => b ? (a / b * 100).toFixed(1) + '%' : '—'
const fd = (s: string | null | undefined) => s ? `${s.slice(8, 10)} ${MON[+s.slice(5, 7) - 1]}` : ''
const ml = (m: string) => `${MON[+m.slice(5, 7) - 1]} ${m.slice(2, 4)}`

const panel = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12 }
const pill = (on: boolean) => ({ padding: '6px 12px', borderRadius: 20, border: `1px solid ${on ? 'var(--text)' : 'var(--border)'}`, background: on ? 'var(--text)' : 'var(--surface)', color: on ? '#fff' : 'var(--text2)', fontSize: 12.5, fontWeight: 500, cursor: 'pointer' })
const btn = (primary: boolean) => ({ padding: '6px 12px', borderRadius: 8, border: `1px solid ${primary ? 'var(--text)' : 'var(--border2)'}`, background: primary ? 'var(--text)' : 'var(--surface)', color: primary ? '#fff' : 'var(--text)', fontSize: 12.5, fontWeight: 500, cursor: 'pointer' })
const TONE: Record<string, string> = { g: 'var(--dispatched)', a: 'var(--today)', r: 'var(--critical)', m: 'var(--text3)', '': 'var(--text)' }
const th: React.CSSProperties = { textAlign: 'left', fontSize: 12, color: 'var(--text2)', fontWeight: 600, padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--surface2)', whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: '8px 12px', borderBottom: '1px solid var(--border)', fontSize: 13 }
const num: React.CSSProperties = { ...td, textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 12.5 }

function Kpi({ tone = '', label, value, sub, dashed, onClick, active }: { tone?: string; label: string; value: string | number; sub: string; dashed?: boolean; onClick?: () => void; active?: boolean }) {
  return (
    <div onClick={onClick} style={{ ...panel, padding: '14px 16px', borderStyle: dashed ? 'dashed' : 'solid', cursor: onClick ? 'pointer' : 'default', borderColor: active ? 'var(--text)' : 'var(--border)', boxShadow: active ? '0 0 0 1px var(--text)' : 'none' }}>
      <div style={{ fontSize: 12.5, color: 'var(--text2)', fontWeight: 500 }}>{label}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 26, fontWeight: 600, lineHeight: 1.2, marginTop: 4, color: TONE[tone] }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--text3)' }}>{sub}</div>
    </div>
  )
}
function Section({ no, title, q, children }: { no: string; title: string; q: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)', border: '1px solid var(--border2)', borderRadius: 6, padding: '0 6px' }}>{no}</span>
        <span style={{ fontSize: 16, fontWeight: 600 }}>{title}</span>
        <span style={{ color: 'var(--text3)', fontSize: 13 }}>{q}</span>
      </div>
      {children}
    </div>
  )
}
const grid = (n: number) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${n >= 5 ? 170 : 200}px, 1fr))`, gap: 10 })
const Bar = ({ w, color }: { w: number; color: string }) => <div style={{ height: 8, borderRadius: 4, background: 'var(--bg2)', overflow: 'hidden', minWidth: 80 }}><div style={{ width: `${Math.max(0, Math.min(100, w))}%`, height: '100%', background: color }} /></div>
const GROUP_TONE: Record<Group, { bg: string; fg: string }> = {
  'Our mistake': { bg: 'var(--critical-bg)', fg: 'var(--critical)' }, 'Product issue': { bg: 'var(--today-bg)', fg: 'var(--today)' },
  'Customer choice': { bg: 'var(--bg2)', fg: 'var(--text2)' }, 'Unclear': { bg: 'var(--surface2)', fg: 'var(--text3)' },
}

// ── Table row shape ──
interface TRow { id: string; order: string; plat: Plat; type: 'Customer' | 'RTO'; req: string; decision: Decision; reason: string; group: Group; refund: string; refundKind: string; amt: number; bed: string; recAt: string | null; outcome: Outcome }
type ColKey = 'order' | 'plat' | 'type' | 'req' | 'decision' | 'reason' | 'group' | 'refund' | 'bed' | 'outcome'
const TCOLS: { k: ColKey; l: string; t: 'text' | 'cat' | 'month' }[] = [
  { k: 'order', l: 'Order', t: 'text' }, { k: 'plat', l: 'Platform', t: 'cat' }, { k: 'type', l: 'Type', t: 'cat' }, { k: 'req', l: 'Requested', t: 'month' },
  { k: 'decision', l: 'Decision', t: 'cat' }, { k: 'reason', l: 'Reason', t: 'cat' }, { k: 'group', l: 'Group', t: 'cat' }, { k: 'refund', l: 'Refund', t: 'cat' },
  { k: 'bed', l: 'Bed', t: 'cat' }, { k: 'outcome', l: 'Outcome', t: 'cat' },
]
const tval = (r: TRow, k: ColKey) => k === 'req' ? r.req.slice(0, 7) : k === 'refund' ? r.refundKind : k === 'bed' ? r.bed : String(r[k])

export default function ReturnsOverview({ onTrack }: { onTrack?: (returnId: string) => void }) {
  const supabase = useMemo(() => createClient(), [])
  const xg = useExportGate('returns_overview', 'Returns overview export')
  const [rows, setRows] = useState<ORow[]>([])
  const [orderInfo, setOrderInfo] = useState<Record<string, { sku: string | null; date: string | null }>>({})
  const [refunds, setRefunds] = useState<Record<string, { amt: number; any: boolean }>>({})
  const [counts, setCounts] = useState<{ m: string; plat: Plat; sku: string | null; n: number }[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [preset, setPreset] = useState<Preset>('3m')
  const [custom, setCustom] = useState(() => presetRange('3m', { from: '', to: '' }))
  const [draft, setDraft] = useState(custom)
  const [popOpen, setPopOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true); setErr(null)
    try {
      const all = await fetchAllRows<ORow>((f, t) => supabase.from('returns').select(COLS).neq('source', 'cancelled').order('created_at').order('id').range(f, t))
      setRows(all)
      const ids = Array.from(new Set(all.map(r => r.order_id).filter(Boolean) as string[]))
      const info: Record<string, { sku: string | null; date: string | null }> = {}
      // 100 orders per request keeps multi-box orders (up to 8 rows each) under the 1,000-row cap.
      for (let i = 0; i < ids.length; i += 100) {
        const { data } = await supabase.from('dispatch_orders').select('order_id, order_date, sku').in('order_id', ids.slice(i, i + 100))
        for (const o of (data || []) as { order_id: string; order_date: string | null; sku: string | null }[]) {
          const c = info[o.order_id]
          if (!c) info[o.order_id] = { sku: o.sku, date: o.order_date }
          else if (o.order_date && (!c.date || o.order_date < c.date)) c.date = o.order_date
        }
      }
      setOrderInfo(info)
      // Platform refunds: Amazon refund principal/tax/shipping lines (amount), Flipkart return lines (presence only).
      type S = { order_id: string; platform: string; amount: number }
      const amz = await fetchAllRows<S>((f, t) => supabase.from('settlements').select('order_id, platform, amount').eq('platform', 'amazon').eq('transaction_type', 'Refund')
        .in('amount_description', ['Principal', 'Product Tax', 'Shipping', 'Shipping tax']).order('id').range(f, t))
      const fk = await fetchAllRows<S>((f, t) => supabase.from('settlements').select('order_id, platform, amount').eq('platform', 'flipkart').in('transaction_type', ['Customer Return', 'Logistics Return']).order('id').range(f, t))
      const ref: Record<string, { amt: number; any: boolean }> = {}
      for (const s of amz) { if (!s.order_id) continue; const c = ref[s.order_id] || (ref[s.order_id] = { amt: 0, any: true }); c.amt += -Number(s.amount || 0) }
      for (const s of fk) { if (!s.order_id) continue; ref[s.order_id] = ref[s.order_id] || { amt: 0, any: true } }
      setRefunds(ref)
      // The server returns at most 1,000 rows per request, so page through the counts in a fixed order.
      type Cnt = { m: string; plat: string; sku: string | null; n: number }
      const cnt = await fetchAllRows<Cnt>((f, t) => supabase.rpc('returns_order_counts', { p_from: '2026-07-01' })
        .order('m').order('plat').order('sku', { nullsFirst: true }).range(f, t))
      setCounts(cnt.map(c => ({ m: c.m, plat: c.plat as Plat, sku: c.sku, n: Number(c.n) })))
    } catch (e) { setErr((e as Error).message) }
    setLoading(false)
  }, [supabase])
  useEffect(() => { load() }, [load])

  const range = useMemo(() => presetRange(preset, custom), [preset, custom])
  const inR = useCallback((d: string | null | undefined) => !!d && d.slice(0, 10) >= range.from && d.slice(0, 10) <= range.to, [range])
  const W = useMemo(() => rows.filter(r => inR(r.created_at)), [rows, inR])
  const platRef = useCallback((r: ORow) => !!(r.order_id && refunds[r.order_id]?.any), [refunds])
  const amtOf = useCallback((r: ORow) => (r.order_id && refunds[r.order_id]?.amt) || 0, [refunds])

  // ── Table state ──
  const [F, setF] = useState<Partial<Record<ColKey, string | string[]>>>({})
  const [sort, setSort] = useState<{ k: ColKey; d: 1 | -1 }>({ k: 'req', d: -1 })
  const [openCol, setOpenCol] = useState<ColKey | null>(null)
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(0) }, [F, sort, range])
  useEffect(() => { if (!openCol) return; const h = () => setOpenCol(null); document.addEventListener('click', h); return () => document.removeEventListener('click', h) }, [openCol])
  const setCat = (k: ColKey, v: string) => setF(p => (Array.isArray(p[k]) && (p[k] as string[]).length === 1 && (p[k] as string[])[0] === v) ? (({ [k]: _drop, ...rest }) => rest)(p) : { ...p, [k]: [v] })
  const isOn = (k: ColKey, v: string) => Array.isArray(F[k]) && (F[k] as string[]).length === 1 && (F[k] as string[])[0] === v
  const jumpTo = (k: ColKey, v: string) => { setCat(k, v); setTimeout(() => document.getElementById('ro-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }

  const T: TRow[] = useMemo(() => W.map(r => {
    const reason = reasonOf(r), amt = amtOf(r), plat = platformOf(r.order_id)
    const dl = r.refund_status === 'refunded' || !!r.refunded_at
    const refund = amt ? `Amazon ${inr(amt)}` : platRef(r) && plat === 'Flipkart' ? 'Flipkart processed' : dl ? 'Marked refunded' : platRef(r) ? 'Platform refunded' : r.refund_status === 'not_needed' ? 'No refund needed' : 'Not refunded'
    return {
      id: r.id, order: r.order_id || '(no order)', plat, type: isRtoO(r) ? 'RTO' : 'Customer', req: r.created_at.slice(0, 10), decision: decisionOf(r), reason, group: groupOf(reason),
      refund, refundKind: amt ? 'Amazon settlement' : refund, amt, bed: r.warehouse_received ? 'Received' : 'Not received', recAt: r.warehouse_received_at, outcome: outcomeOf(r, platRef(r)),
    }
  }), [W, amtOf, platRef])
  const tFiltered = useCallback((skip?: ColKey) => T.filter(r => TCOLS.every(c => {
    if (c.k === skip) return true
    const f = F[c.k]; if (!f || (Array.isArray(f) && !f.length)) return true
    if (typeof f === 'string') return r[c.k].toString().toLowerCase().includes(f.toLowerCase())
    return f.includes(tval(r, c.k))
  })), [T, F])
  const tRows = useMemo(() => {
    const out = tFiltered()
    out.sort((a, b) => { const x = sort.k === 'refund' ? a.amt : a[sort.k], y = sort.k === 'refund' ? b.amt : b[sort.k]; return (x > y ? 1 : x < y ? -1 : 0) * sort.d })
    return out
  }, [tFiltered, sort])
  const PS = 50, pages = Math.max(1, Math.ceil(tRows.length / PS))

  // ── A. Requests ──
  const C = W.filter(r => !isRtoO(r)), RT = W.filter(isRtoO)
  const waiting = C.filter(r => decisionOf(r) === 'Waiting'), rejected = C.filter(r => decisionOf(r) === 'Rejected'), approved = C.filter(r => decisionOf(r) === 'Approved')
  const approvedOld = approved.filter(r => !r.coord_state).length
  const wait7 = waiting.filter(r => Date.now() - new Date(r.created_at).getTime() > 7 * 86400000).length

  // ── 1. Return rate (by order date) ──
  const OW = counts.filter(c => `${c.m}-01` >= range.from.slice(0, 7) + '-01' && `${c.m}-01` <= range.to)
  const RO = rows.filter(r => { const d = r.order_id ? orderInfo[r.order_id]?.date : null; return !!d && d >= range.from.slice(0, 7) + '-01' && d <= range.to })
  const ordN = OW.reduce((s, c) => s + c.n, 0)
  const roC = RO.filter(r => !isRtoO(r)).length, roR = RO.filter(isRtoO).length
  const byPlat = (['Amazon', 'Flipkart', 'Website'] as Plat[]).map(p => {
    const n = OW.filter(c => c.plat === p).reduce((s, c) => s + c.n, 0)
    const rr = RO.filter(r => platformOf(r.order_id) === p)
    return { p, n, c: rr.filter(r => !isRtoO(r)).length, x: rr.filter(isRtoO).length }
  })
  const maxRate = Math.max(0.0001, ...byPlat.map(b => b.n ? (b.c + b.x) / b.n : 0))
  const months = Array.from(new Set(OW.map(c => c.m))).sort()
  const byMonth = months.map(m => {
    const n = OW.filter(c => c.m === m).reduce((s, c) => s + c.n, 0)
    const rr = RO.filter(r => (orderInfo[r.order_id!]?.date || '').startsWith(m))
    return { m, n, c: rr.filter(r => !isRtoO(r)).length, x: rr.filter(isRtoO).length }
  })
  const skuMap: Record<string, { n: number; c: number; x: number; reasons: Record<string, number> }> = {}
  for (const c of OW) { if (!c.sku) continue; (skuMap[c.sku] ||= { n: 0, c: 0, x: 0, reasons: {} }).n += c.n }
  for (const r of RO) { const s = r.order_id ? orderInfo[r.order_id]?.sku : null; if (!s || !skuMap[s]) continue; if (isRtoO(r)) skuMap[s].x++; else { skuMap[s].c++; const k = reasonOf(r); skuMap[s].reasons[k] = (skuMap[s].reasons[k] || 0) + 1 } }
  const topSku = Object.entries(skuMap).filter(([, v]) => v.n >= 20).sort((a, b) => (b[1].c + b[1].x) / b[1].n - (a[1].c + a[1].x) / a[1].n).slice(0, 8)

  // ── 2. Why ──
  const groups: Record<Group, number> = { 'Our mistake': 0, 'Product issue': 0, 'Customer choice': 0, 'Unclear': 0 }
  const reasons: Record<string, number> = {}
  for (const r of C) { const k = reasonOf(r); groups[groupOf(k)]++; reasons[k] = (reasons[k] || 0) + 1 }
  const maxReason = Math.max(1, ...Object.values(reasons))

  // ── 3. Ended properly ──
  const oc = (o: Outcome) => W.filter(r => outcomeOf(r, platRef(r)) === o)
  const back = oc('Came back'), rejOk = oc('Rejected, not refunded'), open = oc('Still open'), rnb = oc('Refunded, not back'), rr2 = oc('Rejected, but refunded')
  const sumAmt = (a: ORow[]) => a.reduce((s, r) => s + amtOf(r), 0)

  // ── 4. Cost ──
  const paid = W.filter(r => r.refund_status === 'refunded' || !!r.refunded_at || platRef(r))
  const scrapped = W.filter(r => r.treatment_state === 'scrapped' || r.damage_type === 'scrap')

  // ── 5. What we get back ──
  const stock = back.filter(r => r.repacked_at)
  const scrBack = back.filter(r => r.treatment_state === 'scrapped' || r.damage_type === 'scrap')
  const waitInsp = back.filter(r => !r.inspected_at && !r.closed_untracked_at)
  const restockDays = stock.filter(r => r.warehouse_received_at).map(r => (new Date(r.repacked_at!).getTime() - new Date(r.warehouse_received_at!).getTime()) / 86400000)
  const avgRestock = restockDays.length ? Math.round(restockDays.reduce((a, b) => a + b, 0) / restockDays.length) : null

  const rangeLabel = preset === 'all' ? 'All time' : `${fd(range.from)} ${range.from.slice(0, 4)} → ${fd(range.to)} ${range.to.slice(0, 4)}`

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 26 }}>
      {/* Date filter */}
      <div style={{ ...panel, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', flexWrap: 'wrap' as const, position: 'relative' as const }}>
        <span style={{ fontSize: 12.5, color: 'var(--text3)' }}>Requested</span>
        {([['thism', 'This month'], ['lastm', 'Last month'], ['3m', 'Last 3 months'], ['all', 'All time']] as const).map(([k, l]) => <button key={k} onClick={() => setPreset(k)} style={pill(preset === k)}>{l}</button>)}
        <button onClick={() => { setDraft(range.from < '2001' ? presetRange('3m', custom) : range); setPopOpen(o => !o) }} style={pill(preset === 'custom')}>Custom ▾</button>
        <span style={{ marginLeft: 'auto', fontSize: 12.5, color: 'var(--text3)' }}>{rangeLabel}</span>
        <button onClick={load} title="Reload" style={{ ...btn(false), display: 'flex', padding: '6px 9px' }}><RefreshCw size={13} /></button>
        {popOpen && (
          <div style={{ position: 'absolute' as const, top: 'calc(100% + 6px)', right: 16, zIndex: 40, ...panel, borderColor: 'var(--border2)', boxShadow: 'var(--shadow-md)', padding: 18, display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
            <div style={{ display: 'flex', gap: 18 }}>
              <div><div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', marginBottom: 8 }}>FROM</div><WheelDatePicker value={draft.from} onChange={v => setDraft(d => ({ ...d, from: v }))} /></div>
              <div><div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', marginBottom: 8 }}>TO</div><WheelDatePicker value={draft.to} onChange={v => setDraft(d => ({ ...d, to: v }))} /></div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={() => setPopOpen(false)} style={btn(false)}>Cancel</button>
              <button onClick={() => { setCustom(draft.from <= draft.to ? draft : { from: draft.to, to: draft.from }); setPreset('custom'); setPopOpen(false) }} style={btn(true)}>Apply</button>
            </div>
          </div>
        )}
      </div>
      {err && <div style={{ color: 'var(--critical)', fontSize: 13 }}>Could not load everything: {err}</div>}
      {loading && !rows.length && <div style={{ color: 'var(--text3)' }}>Loading returns…</div>}

      <Section no="A" title="Requests" q="How many came in, and what did we decide?">
        <div style={grid(5)}>
          <Kpi label="Requests received" value={C.length} sub="customer return requests" onClick={() => jumpTo('type', 'Customer')} active={isOn('type', 'Customer')} />
          <Kpi tone="g" label="Approved" value={approved.length} sub={`${pct(approved.length, C.length)} of requests`} onClick={() => jumpTo('decision', 'Approved')} active={isOn('decision', 'Approved')} />
          <Kpi tone="r" label="Rejected" value={rejected.length} sub={`${pct(rejected.length, C.length)} · customer kept it`} onClick={() => jumpTo('decision', 'Rejected')} active={isOn('decision', 'Rejected')} />
          <Kpi tone="a" label="Waiting for a decision" value={waiting.length} sub={`${wait7} waiting over 7 days`} onClick={() => jumpTo('decision', 'Waiting')} active={isOn('decision', 'Waiting')} />
          <Kpi tone="m" label="Courier RTOs" value={RT.length} sub="no request; came back undelivered" onClick={() => jumpTo('type', 'RTO')} active={isOn('type', 'RTO')} />
        </div>
        {approvedOld > 0 && <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 8 }}>{approvedOld} of the approved were logged before CallLens approvals existed, so they count as approved.</div>}
      </Section>

      <Section no="1" title="Return rate" q="How many orders come back, and is it getting better?">
        <div style={grid(4)}>
          <Kpi label="Orders shipped" value={ordN.toLocaleString('en-IN')} sub="ordered in this range" />
          <Kpi tone="r" label="Return rate" value={pct(roC + roR, ordN)} sub={`${roC + roR} of those orders came back`} />
          <Kpi label="Customer returns" value={pct(roC, ordN)} sub={`${roC} orders`} />
          <Kpi label="Courier RTO" value={pct(roR, ordN)} sub={`${roR} orders`} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 12, marginTop: 12 }}>
          <Box title="By platform">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>Platform</th><th style={{ ...th, textAlign: 'right' }}>Orders</th><th style={{ ...th, textAlign: 'right' }}>Customer</th><th style={{ ...th, textAlign: 'right' }}>RTO</th><th style={{ ...th, textAlign: 'right' }}>Total</th><th style={th} /></tr></thead>
              <tbody>{byPlat.map(b => <tr key={b.p}><td style={td}>{b.p}</td><td style={num}>{b.n.toLocaleString('en-IN')}</td><td style={num}>{pct(b.c, b.n)}</td><td style={num}>{pct(b.x, b.n)}</td><td style={{ ...num, fontWeight: 700 }}>{pct(b.c + b.x, b.n)}</td><td style={td}><Bar w={b.n ? (b.c + b.x) / b.n / maxRate * 100 : 0} color="var(--critical)" /></td></tr>)}</tbody></table>
          </Box>
          <Box title="By order month" hint="recent months are still filling up">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>Month</th><th style={{ ...th, textAlign: 'right' }}>Orders</th><th style={{ ...th, textAlign: 'right' }}>Customer</th><th style={{ ...th, textAlign: 'right' }}>RTO</th><th style={{ ...th, textAlign: 'right' }}>Total</th></tr></thead>
              <tbody>{byMonth.map(b => <tr key={b.m}><td style={td}>{ml(b.m)}</td><td style={num}>{b.n.toLocaleString('en-IN')}</td><td style={num}>{pct(b.c, b.n)}</td><td style={num}>{pct(b.x, b.n)}</td><td style={{ ...num, fontWeight: 700 }}>{pct(b.c + b.x, b.n)}</td></tr>)}</tbody></table>
          </Box>
        </div>
        <div style={{ marginTop: 12 }}>
          <Box title="SKUs with the highest return rate" hint="at least 20 orders">
            {topSku.length ? (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>SKU</th><th style={{ ...th, textAlign: 'right' }}>Orders</th><th style={{ ...th, textAlign: 'right' }}>Customer returns</th><th style={{ ...th, textAlign: 'right' }}>RTO</th><th style={{ ...th, textAlign: 'right' }}>Return rate</th><th style={th}>Top reason</th></tr></thead>
                <tbody>{topSku.map(([k, v]) => { const tr = Object.entries(v.reasons).sort((a, b) => b[1] - a[1])[0]; return (
                  <tr key={k}><td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{k}</td><td style={num}>{v.n}</td><td style={num}>{v.c}</td><td style={num}>{v.x}</td><td style={{ ...num, fontWeight: 700 }}>{pct(v.c + v.x, v.n)}</td><td style={td}>{tr ? <>{tr[0]} <span style={{ color: 'var(--text3)', fontSize: 12 }}>({tr[1]})</span></> : <span style={{ color: 'var(--text3)' }}>—</span>}</td></tr>) })}</tbody></table>
            ) : <div style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>Not enough orders in this range.</div>}
          </Box>
        </div>
      </Section>

      <Section no="2" title="Why they come back" q="How many are our fault, and could have been prevented?">
        <div style={grid(4)}>
          <Kpi tone="r" label="Our mistake" value={groups['Our mistake']} sub={`${pct(groups['Our mistake'], C.length)} · packing, transit, wrong or missing items`} onClick={() => jumpTo('group', 'Our mistake')} active={isOn('group', 'Our mistake')} />
          <Kpi tone="a" label="Product issue" value={groups['Product issue']} sub={`${pct(groups['Product issue'], C.length)} · defects, alignment, quality`} onClick={() => jumpTo('group', 'Product issue')} active={isOn('group', 'Product issue')} />
          <Kpi label="Customer choice" value={groups['Customer choice']} sub={`${pct(groups['Customer choice'], C.length)} · size, no longer needed`} onClick={() => jumpTo('group', 'Customer choice')} active={isOn('group', 'Customer choice')} />
          <Kpi tone="m" label="Unclear" value={groups['Unclear']} sub={`${pct(groups['Unclear'], C.length)} · "Other", A-to-Z, not reviewed`} onClick={() => jumpTo('group', 'Unclear')} active={isOn('group', 'Unclear')} />
        </div>
        <div style={{ marginTop: 12 }}>
          <Box title="Reasons" hint="customer returns · actual reason from the call where we have it">
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>Reason</th><th style={th}>Group</th><th style={{ ...th, textAlign: 'right' }}>Returns</th><th style={{ ...th, textAlign: 'right' }}>Share</th><th style={th} /></tr></thead>
              <tbody>{Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => { const g = groupOf(k); return (
                <tr key={k} onClick={() => jumpTo('reason', k)} style={{ cursor: 'pointer' }}><td style={td}>{k}</td><td style={td}><span style={{ fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: GROUP_TONE[g].bg, color: GROUP_TONE[g].fg, whiteSpace: 'nowrap' as const }}>{g}</span></td>
                  <td style={num}>{v}</td><td style={num}>{pct(v, C.length)}</td><td style={{ ...td, width: '28%' }}><Bar w={v / maxReason * 100} color={g === 'Our mistake' ? 'var(--critical)' : g === 'Product issue' ? 'var(--today)' : 'var(--border2)'} /></td></tr>) })}</tbody></table>
          </Box>
        </div>
      </Section>

      <Section no="3" title="Did every return end properly?" q="Either the bed came back, or the customer wasn't refunded.">
        <div style={grid(5)}>
          <Kpi tone="g" label="Came back" value={back.length} sub={`${pct(back.length, W.length)} of all returns`} onClick={() => jumpTo('outcome', 'Came back')} active={isOn('outcome', 'Came back')} />
          <Kpi tone="g" label="Rejected, not refunded" value={rejOk.length} sub="nothing owed" onClick={() => jumpTo('outcome', 'Rejected, not refunded')} active={isOn('outcome', 'Rejected, not refunded')} />
          <Kpi tone="a" label="Still open" value={open.length} sub="not back, not refunded yet" onClick={() => jumpTo('outcome', 'Still open')} active={isOn('outcome', 'Still open')} />
          <Kpi tone="r" label="Refunded, not back" value={rnb.length} sub={`${inr(sumAmt(rnb))} on Amazon`} onClick={() => jumpTo('outcome', 'Refunded, not back')} active={isOn('outcome', 'Refunded, not back')} />
          <Kpi tone="r" label="Rejected, but refunded" value={rr2.length} sub={`${inr(sumAmt(rr2))} on Amazon`} onClick={() => jumpTo('outcome', 'Rejected, but refunded')} active={isOn('outcome', 'Rejected, but refunded')} />
        </div>
      </Section>

      <Section no="4" title="What returns cost us" q="Money lost on each return.">
        <div style={grid(4)}>
          <Kpi label="Refunds paid" value={inr(sumAmt(paid))} sub={`${paid.length} refunds · amount known for Amazon only`} />
          <Kpi tone="r" label="Lost without the bed" value={inr(sumAmt(rnb) + sumAmt(rr2))} sub={`${rnb.length + rr2.length} returns · from section 3`} />
          <Kpi tone="m" dashed label="Freight both ways" value="—" sub="needs courier bills in Recon" />
          <Kpi tone="m" dashed label="Scrapped beds" value="₹ —" sub={`${scrapped.length} scrapped · needs a cost price per SKU`} />
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 8 }}>Dashed cards need data DispatchLens doesn&apos;t have yet: courier bills for freight, and a cost price per SKU for scrapped beds.</div>
      </Section>

      <Section no="5" title="What we get back" q="How much of what comes back is sold again?">
        <div style={grid(5)}>
          <Kpi label="Received" value={back.length} sub="came back to the warehouse" />
          <Kpi tone="g" label="Back in stock" value={stock.length} sub={`${pct(stock.length, back.length)} of received · repacked`} />
          <Kpi tone="r" label="Scrapped" value={scrBack.length} sub={`${pct(scrBack.length, back.length)} of received`} />
          <Kpi tone="a" label="Waiting for inspection" value={waitInsp.length} sub="stock sitting idle" />
          <Kpi label="Days to restock" value={avgRestock == null ? '—' : `${avgRestock} d`} sub="received → repacked, average" />
        </div>
      </Section>

      {/* ── Full table ── */}
      <div id="ro-table" style={{ ...panel, overflow: 'visible' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' as const }}>
          <span style={{ fontWeight: 600 }}>All returns</span>
          <span style={{ color: 'var(--text3)', fontSize: 13 }}>{tRows.length.toLocaleString('en-IN')} of {T.length.toLocaleString('en-IN')}</span>
          {Object.entries(F).filter(([, v]) => v && (!Array.isArray(v) || v.length)).map(([k, v]) => {
            const col = TCOLS.find(c => c.k === k)!
            const txt = typeof v === 'string' ? `"${v}"` : (v as string[]).length > 2 ? `${(v as string[]).length} selected` : (v as string[]).map(x => col.t === 'month' ? ml(x) : x).join(', ')
            return <span key={k} style={{ fontSize: 12, background: 'var(--accent-bg)', color: 'var(--accent)', padding: '3px 8px 3px 10px', borderRadius: 12, display: 'inline-flex', gap: 6, alignItems: 'center' }}>{col.l}: {txt}<X size={12} style={{ cursor: 'pointer' }} onClick={() => setF(p => { const n = { ...p }; delete n[k as ColKey]; return n })} /></span>
          })}
          <span style={{ marginLeft: 'auto' }} />
          {Object.keys(F).length > 0 && <button onClick={() => setF({})} style={btn(false)}>Clear filters</button>}
          <button disabled={!tRows.length || xg.disabled} onClick={() => xg.handleExport({ rowCount: tRows.length, summary: Object.keys(F).length ? 'filtered' : undefined, getCsv: () => csvOf(tRows), filename: `returns-overview-${new Date().toISOString().slice(0, 10)}.csv` })} style={btn(false)}>{xg.label}</button>
        </div>
        <div style={{ overflowX: 'auto' as const }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1100 }}>
            <thead><tr>{TCOLS.map(c => (
              <th key={c.k} style={{ ...th, padding: 0, position: 'relative' as const }}>
                <div onClick={e => { e.stopPropagation(); setOpenCol(o => o === c.k ? null : c.k) }} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '10px 12px', cursor: 'pointer', color: F[c.k] ? 'var(--accent)' : undefined }}>
                  {c.l}{sort.k === c.k ? (sort.d > 0 ? <ArrowUp size={11} /> : <ArrowDown size={11} />) : <ArrowUpDown size={11} style={{ color: 'var(--text3)' }} />}{F[c.k] ? <span style={{ fontSize: 9 }}>●</span> : null}
                </div>
                {openCol === c.k && <ColMenu col={c} pool={tFiltered(c.k)} value={F[c.k]} onSort={d => { setSort({ k: c.k, d }); setOpenCol(null) }}
                  onApply={v => { setF(p => { const n = { ...p }; if (v == null || (Array.isArray(v) && !v.length) || v === '') delete n[c.k]; else n[c.k] = v; return n }); if (c.t !== 'text') setOpenCol(null) }} />}
              </th>))}</tr></thead>
            <tbody>
              {tRows.slice(page * PS, page * PS + PS).map(r => {
                const otone = r.outcome === 'Came back' || r.outcome === 'Rejected, not refunded' ? 'g' : r.outcome === 'Still open' ? 'a' : 'r'
                return (
                  <tr key={r.id} onClick={() => onTrack?.(r.id)} style={{ cursor: onTrack ? 'pointer' : 'default' }}>
                    <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{r.order}</td><td style={td}>{r.plat}</td><td style={td}>{r.type}</td>
                    <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize: 12.5, whiteSpace: 'nowrap' as const }}>{fd(r.req)}</td><td style={td}>{r.decision}</td><td style={td}>{r.reason}</td>
                    <td style={td}><span style={{ fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: GROUP_TONE[r.group].bg, color: GROUP_TONE[r.group].fg, whiteSpace: 'nowrap' as const }}>{r.group}</span></td>
                    <td style={{ ...td, whiteSpace: 'nowrap' as const }}>{r.refund === 'Not refunded' ? <span style={{ color: 'var(--text3)', fontSize: 12 }}>Not refunded</span> : r.refund}</td>
                    <td style={{ ...td, whiteSpace: 'nowrap' as const }}>{r.bed === 'Received' ? <>Received <span style={{ color: 'var(--text3)', fontSize: 12 }}>{fd(r.recAt)}</span></> : <span style={{ color: 'var(--text3)', fontSize: 12 }}>Not received</span>}</td>
                    <td style={td}><span style={{ fontSize: 11.5, fontWeight: 500, padding: '2px 8px', borderRadius: 10, whiteSpace: 'nowrap' as const, background: otone === 'g' ? 'var(--dispatched-bg)' : otone === 'a' ? 'var(--today-bg)' : 'var(--critical-bg)', color: otone === 'g' ? 'var(--dispatched)' : otone === 'a' ? 'var(--today)' : 'var(--critical)' }}>{r.outcome}</span></td>
                  </tr>)
              })}
              {!tRows.length && <tr><td colSpan={TCOLS.length} style={{ ...td, textAlign: 'center' as const, color: 'var(--text3)', padding: 26 }}>No returns match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', color: 'var(--text3)', fontSize: 13 }}>
          <span>Page {page + 1} of {pages}{onTrack ? ' · click a row to see its journey' : ''}</span>
          <span style={{ display: 'flex', gap: 6 }}><button disabled={page === 0} onClick={() => setPage(p => p - 1)} style={btn(false)}>‹ Prev</button><button disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)} style={btn(false)}>Next ›</button></span>
        </div>
      </div>
    </div>
  )
}

function Box({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ ...panel, overflow: 'hidden' }}>
      <div style={{ padding: '12px 16px', fontWeight: 600, borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'baseline' }}>{title}{hint && <span style={{ fontWeight: 400, color: 'var(--text3)', fontSize: 12.5 }}>{hint}</span>}</div>
      {children}
    </div>
  )
}

function ColMenu({ col, pool, value, onSort, onApply }: { col: { k: ColKey; l: string; t: 'text' | 'cat' | 'month' }; pool: TRow[]; value: string | string[] | undefined; onSort: (d: 1 | -1) => void; onApply: (v: string | string[] | null) => void }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Set<string>>(() => new Set(Array.isArray(value) ? value : []))
  const counts: Record<string, number> = {}
  if (col.t !== 'text') for (const r of pool) { const v = tval(r, col.k); counts[v] = (counts[v] || 0) + 1 }
  let keys = Object.keys(counts).sort(); if (col.t === 'month') keys.reverse()
  const labels = col.t === 'month' ? ['Oldest first', 'Newest first'] : col.k === 'refund' ? ['Amount: low → high', 'Amount: high → low'] : ['A → Z', 'Z → A']
  return (
    <div onClick={e => e.stopPropagation()} style={{ position: 'absolute' as const, top: '100%', left: 0, zIndex: 30, background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 10, boxShadow: 'var(--shadow-md)', width: 250, padding: 8, fontWeight: 400, color: 'var(--text)', whiteSpace: 'normal' as const }}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <button onClick={() => onSort(1)} style={{ ...btn(false), flex: 1 }}>{labels[0]}</button>
        <button onClick={() => onSort(-1)} style={{ ...btn(false), flex: 1 }}>{labels[1]}</button>
      </div>
      {col.t === 'text' ? (
        <input autoFocus defaultValue={typeof value === 'string' ? value : ''} onChange={e => onApply(e.target.value || null)} placeholder="Contains…"
          style={{ width: '100%', padding: '7px 9px', border: '1px solid var(--border2)', borderRadius: 8, fontSize: 13, fontFamily: 'var(--font-sans)', background: 'var(--surface)', color: 'var(--text)' }} />
      ) : (<>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search values…" style={{ width: '100%', padding: '7px 9px', border: '1px solid var(--border2)', borderRadius: 8, fontSize: 13, fontFamily: 'var(--font-sans)', background: 'var(--surface)', color: 'var(--text)' }} />
        <div style={{ maxHeight: 230, overflowY: 'auto' as const, marginTop: 6 }}>
          {keys.filter(k => k.toLowerCase().includes(q.toLowerCase())).map(k => (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', fontSize: 13, cursor: 'pointer', borderRadius: 6 }}>
              <input type="checkbox" checked={sel.has(k)} onChange={e => setSel(s => { const n = new Set(s); if (e.target.checked) n.add(k); else n.delete(k); return n })} />
              {col.t === 'month' ? ml(k) : k}<span style={{ marginLeft: 'auto', color: 'var(--text3)', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{counts[k]}</span>
            </label>))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
          <button onClick={() => onApply(null)} style={btn(false)}>Clear</button>
          <button onClick={() => onApply(Array.from(sel))} style={btn(true)}>Apply</button>
        </div>
      </>)}
    </div>
  )
}

function csvOf(rows: TRow[]): string {
  const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const head = ['Order', 'Platform', 'Type', 'Requested', 'Decision', 'Reason', 'Group', 'Refund', 'Amazon refund amount', 'Bed', 'Received on', 'Outcome']
  const lines = rows.map(r => [r.order, r.plat, r.type, r.req, r.decision, r.reason, r.group, r.refund, r.amt || '', r.bed, r.recAt?.slice(0, 10) || '', r.outcome].map(esc).join(','))
  return [head.join(','), ...lines].join('\n')
}
