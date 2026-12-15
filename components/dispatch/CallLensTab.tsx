'use client'
import { useState, useEffect, useMemo, useCallback, useRef, Fragment } from 'react'
import { createClient } from '@/lib/supabase/client'
import WheelDatePicker from './WheelDatePicker'
import { useExportGate } from './exportGate'
import { fetchAllRows } from './fetchAll'
import { DBOrder } from '@/types'
import { logOrderEvent } from '@/lib/orderEvents'
import { uploadReturnPhotos } from './ReturnPhotos'
import { Phone, MessageCircle, ChevronDown, ChevronRight, Check, ArrowUp, ArrowDown, Filter, X, Users, Lock, Unlock, AlertTriangle, RotateCcw, Download, ExternalLink, CheckCircle, Truck, XCircle, Camera } from 'lucide-react'

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }

const CALLERS = ['Vishaka', 'Priyanka'] as const
const PREDISPATCH_DISPOSITIONS = ['Confirmed', 'WhatsApp-confirmed', 'Cancelled', 'Hold', 'No answer', 'Call back later'] as const
const DELAY_DISPOSITIONS = ['Okay with delay', 'Wants to cancel', 'No answer', 'Call back', 'Escalate'] as const

// Dispositions that require a confirm step + mandatory note before committing.
const CONFIRM_NOTE_DISP = new Set(['Cancelled', 'Hold', 'Wants to cancel'])
// Disposition that requires a mandatory note (no confirm step).
const NOTE_ONLY_DISP = new Set(['Escalate'])
// Dispositions that "lock" an order (greyed at bottom, dropdown disabled).
const LOCKING_DISP = new Set(['Confirmed', 'WhatsApp-confirmed', 'Okay with delay'])

interface CallLog { id: string; order_id: string; queue: string; channel: string; disposition: string | null; note: string | null; caller: string | null; created_at: string }

function deliveryDaysLeft(o: DBOrder): number | null {
  if (!o.promise_date) return null
  const promise = new Date(o.promise_date + 'T00:00:00').getTime()
  const today = new Date(); today.setHours(0, 0, 0, 0)
  return Math.round((promise - today.getTime()) / 86400000)
}

// ── Two independent status dimensions ──
// Confirmation (customer): from confirmation_status.
function confirmationBadge(o: DBOrder): { label: string; fg: string; bg: string } | null {
  switch (o.confirmation_status) {
    case 'confirmed': return { label: 'Confirmed', fg: 'var(--dispatched)', bg: 'var(--dispatched-bg)' }
    case 'whatsapp_confirmed': return { label: 'WhatsApp ✓', fg: '#16a34a', bg: '#f0fdf4' }
    case 'hold': return { label: 'Hold', fg: 'var(--today)', bg: 'var(--today-bg)' }
    case 'cancelled': return { label: 'Cancelled', fg: 'var(--critical)', bg: 'var(--critical-bg)' }
    default: return null
  }
}
// Dispatch (operational): same vocabulary as All Orders tab.
function dispatchStatus(o: DBOrder): { label: string; fg: string; bg: string } {
  if (o.is_cancelled) return { label: 'Cancelled', fg: 'var(--critical)', bg: 'var(--critical-bg)' }
  if (o.is_dispatched) return { label: 'Dispatched', fg: '#7c3aed', bg: '#f5f3ff' }
  if (o.plan_decision === 'hold') return { label: 'Hold', fg: 'var(--today)', bg: 'var(--today-bg)' }
  if (o.plan_decision === 'scheduled' && o.scheduled_date) return { label: `Scheduled · ${fmtDate(o.scheduled_date)}`, fg: '#2563eb', bg: '#eff6ff' }
  if (o.plan_decision === 'scheduled') return { label: 'Scheduled', fg: '#2563eb', bg: '#eff6ff' }
  return { label: 'Imported', fg: 'var(--text2)', bg: 'var(--bg2)' }
}
function fmtDate(d: string | null | undefined) { return d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }) : '—' }
const fmtTime = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const todayStr = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString().slice(0, 10) }

type Queue = 'predispatch' | 'callbacks' | 'delay' | 'returncalls'
interface Row { o: DBOrder }
interface Col { key: string; label: string; type: 'text' | 'category' | 'date' | 'number'; get: (r: Row) => string | number; render?: (r: Row) => React.ReactNode; queues?: Queue[] }

// Platform from the order-id shape (same rules as Recon): Amazon 3-7-7, Flipkart OD…, Website 4-6 digits.
function platformOf(oid: string): string {
  const t = (oid || '').trim()
  if (/^\d{3}-\d{7}-\d{7}$/.test(t)) return 'Amazon'
  if (t.startsWith('OD')) return 'Flipkart'
  if (/^\d{4,6}$/.test(t)) return 'Website'
  return '(other)'
}

export default function CallLensTab({ currentUserEmail, initialQueue }: { currentUserEmail: string; initialQueue?: Queue }) {
  const _xg = useExportGate('calllens', 'CallLens export')
  const supabase = createClient()
  // WhatsApp confirmation status per phone (last 10 digits) — furthest status reached.
  // Unified WhatsApp state per phone: none < sent < delivered < read < replied < changes/confirmed.
  interface WaState { state: string; at: string | null; replyCount: number }
  const [waByPhone, setWaByPhone] = useState<Record<string, WaState>>({})
  const [hideConfirmed, setHideConfirmed] = useState(false)
  const [chatPhone, setChatPhone] = useState<{ phone: string; name: string } | null>(null)
  const [chatMsgs, setChatMsgs] = useState<{ direction: string; text: string; status: string; sent_at: string | null; msg_id: string | null }[]>([])
  const [chatLoading, setChatLoading] = useState(false)

  const classifyInbound = (t: string): 'confirm' | 'changes' | 'other' => {
    const x = (t || '').toLowerCase().trim()
    if (/\bconfirm(ed)?\b/.test(x) || x.includes('\u{1F44D}')) return 'confirm'
    if (/\bchanges?\b/.test(x)) return 'changes'
    return 'other'
  }

  const loadWaStates = useCallback(async () => {
    const outRank: Record<string, number> = { failed: 0, sent: 1, delivered: 2, read: 3 }
    // Paginate — PostgREST caps a plain select at 1000 rows, which silently dropped the newest
    // messages once wa_messages grew past 1000. fetchAllRows pages through everything.
    const rows = await fetchAllRows<{ phone10: string; status: string; direction: string | null; text: string | null; sent_at: string | null }>((from, to) =>
      supabase.from('wa_messages').select('phone10, status, direction, text, sent_at').order('sent_at', { ascending: true }).range(from, to))
    const byPhone: Record<string, { out: number; outAt: string | null; inbound: { text: string; at: string | null }[] }> = {}
    for (const r of rows) {
      if (!r.phone10) continue
      const e = (byPhone[r.phone10] ||= { out: -1, outAt: null, inbound: [] })
      if (r.direction === 'in') e.inbound.push({ text: r.text || '', at: r.sent_at })
      else { const rk = outRank[r.status] ?? -1; if (rk >= e.out) { e.out = rk; e.outAt = r.sent_at } }
    }
    const m: Record<string, WaState> = {}
    for (const [p10, e] of Object.entries(byPhone)) {
      let state = 'none', at = e.outAt
      if (e.out === 1) state = 'sent'; else if (e.out === 2) state = 'delivered'; else if (e.out === 3) state = 'read'; else if (e.out === 0) state = 'failed'
      if (e.inbound.length) {
        const latest = [...e.inbound].reverse().find(x => classifyInbound(x.text) !== 'other')
        if (latest) { const c = classifyInbound(latest.text); state = c === 'confirm' ? 'confirmed' : 'changes'; at = latest.at }
        else { state = 'replied'; at = e.inbound[e.inbound.length - 1].at }
      }
      m[p10] = { state, at, replyCount: e.inbound.length }
    }
    setWaByPhone(m)
  }, [supabase])

  // Load on mount + refresh every 60s so new replies/statuses appear without a page reload.
  useEffect(() => {
    void loadWaStates()
    const id = setInterval(() => { void loadWaStates() }, 60000)
    return () => clearInterval(id)
  }, [loadWaStates])

  const openChat = async (contact: string | null | undefined, name: string) => {
    const p10 = (contact || '').replace(/\D/g, '').slice(-10); if (!p10) return
    setChatPhone({ phone: contact || '', name }); setChatLoading(true); setChatMsgs([])
    const { data } = await supabase.from('wa_messages').select('direction, text, status, sent_at, msg_id').eq('phone10', p10).order('sent_at', { ascending: true })
    setChatMsgs((data || []) as { direction: string; text: string; status: string; sent_at: string | null; msg_id: string | null }[])
    setChatLoading(false)
  }

  const WA_STYLE: Record<string, { label: string; fg: string; bg: string }> = {
    none: { label: '\u2014', fg: 'var(--text3)', bg: 'transparent' },
    sent: { label: 'Sent', fg: 'var(--text3)', bg: 'transparent' },
    failed: { label: 'Failed', fg: 'var(--critical)', bg: 'var(--critical-bg)' },
    delivered: { label: 'Delivered', fg: 'var(--text2)', bg: 'transparent' },
    read: { label: 'Read', fg: 'var(--accent)', bg: 'transparent' },
    replied: { label: 'Replied', fg: 'var(--accent)', bg: 'var(--accent-bg)' },
    changes: { label: 'Changes \u00b7 call', fg: 'var(--critical)', bg: 'var(--critical-bg)' },
    confirmed: { label: 'Confirmed', fg: 'var(--dispatched)', bg: 'var(--dispatched-bg)' },
  }
  const waStateOf = (contact: string | null | undefined) => { const p10 = (contact || '').replace(/\D/g, '').slice(-10); return p10 ? (waByPhone[p10] || { state: 'none', at: null, replyCount: 0 }) : { state: 'none', at: null, replyCount: 0 } }
  const ago = (iso: string | null) => { if (!iso) return ''; const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000); if (s < 3600) return `${Math.floor(s / 60)}m`; if (s < 86400) return `${Math.floor(s / 3600)}h`; return `${Math.floor(s / 86400)}d` }

  const [markDeliver, setMarkDeliver] = useState<DBOrder | null>(null)
  const [markDate, setMarkDate] = useState<string>(() => new Date().toISOString().slice(0, 10))
  const [markSaving, setMarkSaving] = useState(false)
  const [orders, setOrders] = useState<DBOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [queue, setQueue] = useState<Queue>(initialQueue ?? 'predispatch')
  const ACTUAL_REASONS = ['In-transit Damage', 'Manufacturing Defect', 'Delay in Delivery', 'Customer Refused Delivery', 'No Need', 'Not Available', 'Customer not Satisfied with Quality', 'A-Z Claim Received', 'Noise Issue', 'Size Issue', 'Self Ship Return', 'Alignment Issue', 'Other']
  const CANCEL_REASONS = ['Could not contact customer', 'Customer keeping the item', ...ACTUAL_REASONS]
  // Return calls = returns still being coordinated (pending). Approved ones move to the Returns tab.
  interface Coord { id: string; state: string; actualReason: string | null; note: string | null; reason: string | null }
  const [coordReturns, setCoordReturns] = useState<Record<string, Coord>>({})
  const [rcMsg, setRcMsg] = useState<string | null>(null)
  // Photos of the damage the customer shared, added when approving (optional, up to 4).
  const [approvePhotos, setApprovePhotos] = useState<Record<string, File[]>>({})
  const [actualReason, setActualReason] = useState<Record<string, string>>({})
  const [actualNote, setActualNote] = useState<Record<string, string>>({})
  const [cancelFor, setCancelFor] = useState<DBOrder | null>(null)
  const [cancelReasonVal, setCancelReasonVal] = useState<string>('Could not contact customer')
  const [coordMarkedAt, setCoordMarkedAt] = useState<Record<string, string>>({})
  const [revDraft, setRevDraft] = useState<Record<string, string>>({})
  const [coordBusy, setCoordBusy] = useState<string | null>(null)

  const loadCoord = useCallback(async () => {
    const { data } = await supabase.from('returns').select('order_id, id, created_at, coord_state, actual_reason, notes, reason, platform_reason').eq('coord_state', 'coordinating')
    const m: Record<string, Coord> = {}; const t: Record<string, string> = {}
    for (const r of (data || []) as { order_id: string; id: string; created_at: string; coord_state: string; actual_reason: string | null; notes: string | null; reason: string | null; platform_reason: string | null }[]) {
      if (r.order_id) { m[r.order_id] = { id: r.id, state: r.coord_state, actualReason: r.actual_reason, note: r.notes, reason: r.platform_reason || r.reason }; t[r.order_id] = r.created_at }
    }
    setCoordReturns(m); setCoordMarkedAt(t)
  }, [supabase])
  useEffect(() => { void loadCoord() }, [loadCoord])
  const [callsToday, setCallsToday] = useState<number | null>(null)
  const [logs, setLogs] = useState<Record<string, CallLog[]>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  // Disposition draft per order: disposition + note + optional callback date.
  const [dispDraft, setDispDraft] = useState<Record<string, { disp: string; note: string; callbackDate: string }>>({})
  // Which order is in a confirm-step (awaiting the confirm click).
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null)
  // Unlock reason draft per order.
  const [unlockDraft, setUnlockDraft] = useState<Record<string, string>>({})
  const [unlockingFor, setUnlockingFor] = useState<string | null>(null)
  // "Mark as return" confirm (delay cancellation requests).
  const [returningFor, setReturningFor] = useState<string | null>(null)
  // sort + filter
  const [sortKey, setSortKey] = useState<string>('order_date')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [openFilter, setOpenFilter] = useState<string | null>(null)
  const [textFilters, setTextFilters] = useState<Record<string, string>>({})
  const [catFilters, setCatFilters] = useState<Record<string, string[]>>({})
  const [catSearch, setCatSearch] = useState<Record<string, string>>({})
  // Date filters: per column, a set of selected 'YYYY-MM-DD' days (OR match).
  // Plus which year/month nodes are expanded in the tree UI (keyed "col|year", "col|year-month").
  const [dateFilters, setDateFilters] = useState<Record<string, string[]>>({})
  const [dateTreeOpen, setDateTreeOpen] = useState<Record<string, boolean>>({})
  const popRef = useRef<HTMLDivElement>(null)
  // selection + bulk
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkCaller, setBulkCaller] = useState<string>('')
  const [bulkSaving, setBulkSaving] = useState(false)

  useEffect(() => {
    if (!openFilter) return
    const h = (e: MouseEvent) => { if (popRef.current && !popRef.current.contains(e.target as Node)) setOpenFilter(null) }
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h)
  }, [openFilter])

  // Columns the CallLens table + actions actually use (not select('*') of 59 fields).
  const CL_COLS = 'id, order_id, sku, customer_name, contact_number, courier, tracking_number, tracking_status, assigned_caller, confirmation_status, last_disposition, callback_date, cancellation_requested, escalated, is_dispatched, is_cancelled, dispatched_at, order_date, promise_date, dispatch_by_date, scheduled_date, plan_decision, scanned_barcode, oda, delivery_source, whatsapp_sent'

  // Load ONLY the active queue's slice, server-side — not all ~12k orders.
  const [counts, setCounts] = useState({ pre: 0, cb: 0, del: 0, rc: 0 })
  const refreshCounts = useCallback(async () => {
    const co = (q: ReturnType<typeof supabase.from>) => q
    const [pre, cb, del] = await Promise.all([
      supabase.from('dispatch_orders').select('id', { count: 'exact', head: true }).eq('is_dispatched', false).eq('is_cancelled', false).is('callback_date', null),
      supabase.from('dispatch_orders').select('id', { count: 'exact', head: true }).eq('is_dispatched', false).eq('is_cancelled', false).not('callback_date', 'is', null),
      supabase.from('dispatch_orders').select('id', { count: 'exact', head: true }).eq('is_dispatched', true).eq('is_cancelled', false).not('tracking_status', 'in', '(delivered,rto,returned,cancelled,lost)'),
    ])
    void co
    setCounts({ pre: pre.count ?? 0, cb: cb.count ?? 0, del: del.count ?? 0, rc: Object.keys(coordReturns).length })
  }, [supabase, coordReturns])
  useEffect(() => { void refreshCounts() }, [refreshCounts])

  const load = useCallback(async () => {
    setLoading(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const base = (): any => supabase.from('dispatch_orders').select(CL_COLS)
    let rows: DBOrder[] = []
    if (queue === 'returncalls') {
      const ids = Object.keys(coordReturns)
      if (ids.length) {
        rows = await fetchAllRows<DBOrder>((from, to) => base().in('order_id', ids).order('order_date', { ascending: false }).range(from, to) as any)
      }
    } else if (queue === 'delay') {
      // dispatched + still in transit (exclude delivered/rto — the ~11.8k that aren't delays)
      rows = await fetchAllRows<DBOrder>((from, to) => base()
        .eq('is_dispatched', true).eq('is_cancelled', false)
        .not('tracking_status', 'in', '(delivered,rto,returned,cancelled,lost)')
        .order('order_date', { ascending: false }).order('id', { ascending: false }).range(from, to) as any)
    } else {
      // predispatch + callbacks: not dispatched, not cancelled (a few hundred rows)
      rows = await fetchAllRows<DBOrder>((from, to) => base()
        .eq('is_dispatched', false).eq('is_cancelled', false)
        .order('order_date', { ascending: false }).order('id', { ascending: false }).range(from, to) as any)
    }
    setOrders(rows); setLoading(false)
    void refreshCounts()
  }, [supabase, queue, coordReturns, refreshCounts])
  useEffect(() => { void load() }, [load])
  useEffect(() => { setSelected(new Set()); setOpenFilter(null); setConfirmingFor(null); setUnlockingFor(null); setReturningFor(null); setRcMsg(null) }, [queue])

  const notInTransit = useMemo(() => new Set(['delivered', 'rto', 'returned', 'return to origin', 'rto delivered', 'rto initiated', 'cancelled', 'lost']), [])

  // Queue membership.
  const inPreDispatch = useCallback((o: DBOrder) => !o.is_dispatched && !o.is_cancelled && !o.callback_date, [])
  const inCallbacks = useCallback((o: DBOrder) => !!o.callback_date && !o.is_dispatched && !o.is_cancelled, [])
  const inDelay = useCallback((o: DBOrder) => o.is_dispatched && !notInTransit.has((o.tracking_status || '').toLowerCase()), [notInTransit])

  const base: Row[] = useMemo(() => {
    const inReturnCalls = (o: DBOrder) => !!coordReturns[o.order_id]
    const pred = queue === 'predispatch' ? inPreDispatch : queue === 'callbacks' ? inCallbacks : queue === 'returncalls' ? inReturnCalls : inDelay
    let list = orders.filter(pred)
    if (hideConfirmed) list = list.filter(o => waStateOf(o.contact_number).state !== 'confirmed')
    return list.map(o => ({ o }))
  }, [orders, queue, inPreDispatch, inCallbacks, inDelay, coordReturns, hideConfirmed, waByPhone])


  // "locked" = an order that's been actioned into a terminal-for-this-queue confirmation state.
  const isLocked = useCallback((o: DBOrder): boolean => {
    if (queue === 'predispatch') return o.confirmation_status === 'confirmed' || o.confirmation_status === 'whatsapp_confirmed'
    if (queue === 'delay') return o.last_disposition === 'Okay with delay'
    return false
  }, [queue])

  const COLS: Col[] = useMemo(() => [
    { key: 'order_date', label: 'Order Date', type: 'date', get: r => r.o.order_date || '', render: r => fmtDate(r.o.order_date) },
    { key: 'dispatch_by', label: 'Dispatch By', type: 'date', get: r => r.o.dispatch_by_date || '', render: r => { const d = r.o.dispatch_by_date; if (!d) return <span style={{ color: 'var(--text3)' }}>—</span>; const overdue = d < todayStr(); const due = d === todayStr(); return <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: overdue ? 'var(--critical)' : due ? 'var(--today)' : 'var(--text2)' }}>{new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span> } },
    { key: 'callback_date', label: 'Callback', type: 'date', queues: ['callbacks'], get: r => r.o.callback_date || '', render: r => { const d = r.o.callback_date; if (!d) return '—'; const overdue = d < todayStr(); const due = d === todayStr(); return <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: overdue ? 'var(--critical)' : due ? 'var(--today)' : 'var(--text2)' }}>{overdue ? `${fmtDate(d)} · overdue` : due ? `${fmtDate(d)} · today` : fmtDate(d)}</span> } },
    { key: 'order_id', label: 'Order', type: 'text', get: r => r.o.order_id },
    { key: 'platform', label: 'Platform', type: 'category', get: r => platformOf(r.o.order_id), render: r => { const p = platformOf(r.o.order_id); const c = p === 'Amazon' ? { fg: '#b45309', bg: '#fef3c7' } : p === 'Flipkart' ? { fg: '#2563eb', bg: '#eff6ff' } : p === 'Website' ? { fg: '#7c3aed', bg: '#f5f3ff' } : { fg: 'var(--text3)', bg: 'var(--bg2)' }; return <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 700, color: c.fg, background: c.bg, padding: '2px 7px', borderRadius: 4 }}>{p}</span> } },
    { key: 'tracking', label: 'AWB', type: 'text', get: r => r.o.tracking_number || '', render: r => r.o.tracking_number ? <a href={r.o.courier === 'Bluedart' ? `https://www.bluedart.com/trackdartresultthirdparty?trackFor=0&trackNo=${r.o.tracking_number}` : `https://www.delhivery.com/track/package/${r.o.tracking_number}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)', textDecoration: 'none' }} onMouseEnter={e => (e.currentTarget.style.textDecoration = 'underline')} onMouseLeave={e => (e.currentTarget.style.textDecoration = 'none')}>{r.o.tracking_number} <ExternalLink size={9} /></a> : <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span> },
    { key: 'customer', label: 'Customer', type: 'text', get: r => r.o.customer_name || '' },
    { key: 'courier', label: 'Courier', type: 'category', get: r => r.o.courier || '(none)' },
    { key: 'ret_reason', label: 'Return reason', type: 'category', queues: ['returncalls'], get: r => coordReturns[r.o.order_id]?.reason || '(none)', render: r => { const c = coordReturns[r.o.order_id]; if (!c?.reason) return <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span>; return <span style={{ fontSize: 11.5, color: 'var(--text2)', whiteSpace: 'normal' as const, display: 'inline-block', maxWidth: 220 }}><b>{c.reason}</b>{c.note ? <> — <span style={{ fontStyle: 'italic' as const }}>{c.note}</span></> : null}</span> } },
    { key: 'ret_marked', label: 'Return on', type: 'date', queues: ['returncalls'], get: r => coordMarkedAt[r.o.order_id] || '', render: r => fmtDate(coordMarkedAt[r.o.order_id]) },
    { key: 'sku', label: 'SKU', type: 'category', get: r => r.o.sku || '(none)' },
    { key: 'oda', label: 'ODA', type: 'category', get: r => r.o.oda === 'ODA' ? 'ODA' : '(no)', render: r => r.o.oda === 'ODA' ? <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--today)', background: 'var(--today-bg)', padding: '2px 7px', borderRadius: 4 }}>ODA</span> : <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span> },
    { key: 'contact', label: 'Contact', type: 'text', get: r => r.o.contact_number || '', render: r => r.o.contact_number ? <a href={`tel:${r.o.contact_number}`} style={{ color: 'var(--accent)', textDecoration: 'none' }}>{r.o.contact_number}</a> : '—' },
    { key: 'confirmation', label: 'Confirmation', type: 'category', queues: ['predispatch', 'callbacks'], get: r => confirmationBadge(r.o)?.label || '(pending)', render: r => { const b = confirmationBadge(r.o); return b ? <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: b.fg, background: b.bg, padding: '2px 7px', borderRadius: 4 }}>{b.label}</span> : <span style={{ color: 'var(--text3)', fontSize: 11 }}>pending</span> } },
    { key: 'dispatch', label: 'Dispatch', type: 'category', get: r => dispatchStatus(r.o).label, render: r => { const s = dispatchStatus(r.o); return <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: s.fg, background: s.bg, padding: '2px 7px', borderRadius: 4 }}>{s.label}</span> } },
    { key: 'flags', label: 'Flags', type: 'category', queues: ['delay'], get: r => r.o.cancellation_requested ? 'Cancellation requested' : r.o.escalated ? 'Escalated' : '(none)', render: r => (<span style={{ display: 'inline-flex', gap: 4 }}>
        {r.o.cancellation_requested && <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--critical)', background: 'var(--critical-bg)', padding: '2px 7px', borderRadius: 4 }}>Cancel req</span>}
        {r.o.escalated && <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: '#b45309', background: '#fff7ed', padding: '2px 7px', borderRadius: 4 }}>Escalated</span>}
        {!r.o.cancellation_requested && !r.o.escalated && <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span>}
      </span>) },
    { key: 'promise', label: 'Promise', type: 'date', queues: ['delay'], get: r => r.o.promise_date || '', render: r => fmtDate(r.o.promise_date) },
    { key: 'dispatched', label: 'Dispatched', type: 'date', queues: ['delay'], get: r => r.o.dispatched_at || '', render: r => fmtDate(r.o.dispatched_at) },
    { key: 'delivery', label: 'Delivery', type: 'number', queues: ['delay'], get: r => { const d = deliveryDaysLeft(r.o); return d === null ? 9999 : d }, render: r => { const dl = deliveryDaysLeft(r.o); if (dl === null) return '—'; const c = dl < 0 ? 'var(--critical)' : dl <= 1 ? 'var(--today)' : 'var(--dispatched)'; const t = dl < 0 ? `${Math.abs(dl)}d overdue` : dl === 0 ? 'due today' : `${dl}d left`; return <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: c }}>{t}</span> } },
    { key: 'caller', label: 'Caller', type: 'category', get: r => r.o.assigned_caller || '(none)' },
    { key: 'last_disposition', label: 'Last disp.', type: 'category', get: r => r.o.last_disposition || '(none)', render: r => r.o.last_disposition ? <span style={{ fontSize: 11, color: 'var(--text2)' }}>{r.o.last_disposition}</span> : <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span> },
  ], [coordReturns, coordMarkedAt])

  const activeCols = useMemo(() => COLS.filter(c => !c.queues || c.queues.includes(queue)), [COLS, queue])
  const colByKey = useMemo(() => Object.fromEntries(COLS.map(c => [c.key, c])), [COLS])

  const catOptions = useMemo(() => {
    const m: Record<string, string[]> = {}
    for (const c of activeCols) if (c.type === 'category') {
      const set = new Set<string>()
      for (const r of base) set.add(String(c.get(r)) || '(blank)')
      m[c.key] = Array.from(set).sort()
    }
    return m
  }, [activeCols, base])

  // Normalize any date value ('YYYY-MM-DD' or an ISO timestamp) to 'YYYY-MM-DD'.
  const toDay = (v: string | number): string => { const s = String(v || ''); return s ? s.slice(0, 10) : '' }

  // Build a Year -> Month -> Day tree of the actual dates present in each date column.
  const dateTrees = useMemo(() => {
    const m: Record<string, Record<string, Record<string, Set<string>>>> = {}
    for (const c of activeCols) if (c.type === 'date') {
      const tree: Record<string, Record<string, Set<string>>> = {}
      for (const r of base) {
        const day = toDay(c.get(r) as string | number)
        if (!day || day.length < 10) continue
        const [y, mo] = [day.slice(0, 4), day.slice(5, 7)]
        ;(tree[y] ??= {})[mo] ??= new Set<string>()
        tree[y][mo].add(day)
      }
      m[c.key] = tree
    }
    return m
  }, [activeCols, base])

  const rows = useMemo(() => {
    let out = base.filter(r => {
      for (const key in textFilters) { const v = textFilters[key]; if (!v) continue; const col = colByKey[key]; if (col && !String(col.get(r)).toLowerCase().includes(v.toLowerCase())) return false }
      for (const key in catFilters) { const a = catFilters[key]; if (!a || !a.length) continue; const col = colByKey[key]; if (col && !a.includes(String(col.get(r)) || '(blank)')) return false }
      for (const key in dateFilters) { const days = dateFilters[key]; if (!days || !days.length) continue; const col = colByKey[key]; if (col && !days.includes(toDay(col.get(r) as string | number))) return false }
      return true
    })
    // Sort — but always push locked rows to the bottom.
    const col = colByKey[sortKey]
    out = [...out].sort((a, b) => {
      const la = isLocked(a.o) ? 1 : 0, lb = isLocked(b.o) ? 1 : 0
      if (la !== lb) return la - lb  // locked go last
      if (!col) return 0
      const va = col.get(a), vb = col.get(b)
      const cmp = col.type === 'number' ? (va as number) - (vb as number) : String(va).localeCompare(String(vb))
      return sortDir === 'asc' ? cmp : -cmp
    })
    return out
  }, [base, colByKey, textFilters, catFilters, dateFilters, sortKey, sortDir, isLocked])

  // Calls logged today (IST) for the current queue — throughput KPI (not column-filtered).
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const now = new Date()
      const istNow = new Date(now.getTime() + 5.5 * 3600 * 1000)
      const startMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 0, 0, 0) - 5.5 * 3600 * 1000
      const { count } = await supabase.from('call_logs').select('id', { count: 'exact', head: true }).eq('queue', queue).gte('created_at', new Date(startMs).toISOString())
      if (!cancelled && typeof count === 'number') setCallsToday(count)
    })()
    return () => { cancelled = true }
  }, [queue, supabase])

  // KPI cards: reflect the current queue AND the active column filters (computed from `rows`).
  const kpis = useMemo<{ label: string; value: number | string; fg: string; bg: string }[]>(() => {
    const today = todayStr()
    const n = (f: (o: DBOrder) => boolean) => rows.filter(r => f(r.o)).length
    const callsCard = { label: 'Calls today', value: callsToday ?? '—', fg: 'var(--accent)', bg: 'var(--accent-bg)' }
    if (queue === 'callbacks') return [
      { label: 'In queue', value: rows.length, fg: 'var(--text)', bg: 'var(--bg2)' },
      { label: 'Due today', value: n(o => o.callback_date === today), fg: 'var(--today)', bg: 'var(--today-bg)' },
      { label: 'Overdue', value: n(o => !!o.callback_date && o.callback_date < today), fg: 'var(--critical)', bg: 'var(--critical-bg)' },
      { label: 'Upcoming', value: n(o => !!o.callback_date && o.callback_date > today), fg: 'var(--text)', bg: 'var(--bg2)' },
      callsCard,
    ]
    if (queue === 'delay') return [
      { label: 'In queue', value: rows.length, fg: 'var(--text)', bg: 'var(--bg2)' },
      { label: 'Okay with delay', value: n(o => o.last_disposition === 'Okay with delay'), fg: 'var(--dispatched)', bg: 'var(--dispatched-bg)' },
      { label: 'Cancel requested', value: n(o => !!o.cancellation_requested), fg: 'var(--critical)', bg: 'var(--critical-bg)' },
      { label: 'Escalated', value: n(o => !!o.escalated), fg: '#b45309', bg: '#fff7ed' },
      { label: 'Delivery overdue', value: n(o => { const d = deliveryDaysLeft(o); return d !== null && d < 0 }), fg: 'var(--critical)', bg: 'var(--critical-bg)' },
      callsCard,
    ]
    const confirmed = (o: DBOrder) => o.confirmation_status === 'confirmed' || o.confirmation_status === 'whatsapp_confirmed'
    return [
      { label: 'In queue', value: rows.length, fg: 'var(--text)', bg: 'var(--bg2)' },
      { label: 'Confirmed', value: n(confirmed), fg: 'var(--dispatched)', bg: 'var(--dispatched-bg)' },
      { label: 'To call', value: n(o => !confirmed(o)), fg: 'var(--today)', bg: 'var(--today-bg)' },
      { label: 'Overdue', value: n(o => !!o.dispatch_by_date && o.dispatch_by_date < today), fg: 'var(--critical)', bg: 'var(--critical-bg)' },
      callsCard,
    ]
  }, [rows, queue, callsToday])

  const toggleSort = (key: string) => { if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortKey(key); setSortDir('asc') } }
  const hasFilter = (key: string) => !!textFilters[key] || (catFilters[key]?.length ?? 0) > 0 || (dateFilters[key]?.length ?? 0) > 0
  const anyFilter = Object.values(textFilters).some(Boolean) || Object.values(catFilters).some(a => a?.length) || Object.values(dateFilters).some(a => a?.length)
  const clearAll = () => { setTextFilters({}); setCatFilters({}); setDateFilters({}) }

  // ── Date-tree filter helpers ──
  const monthName = (mo: string) => ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][parseInt(mo, 10)] || mo
  const dayNum = (day: string) => parseInt(day.slice(8, 10), 10)
  const toggleDays = (colKey: string, days: string[], on: boolean) => {
    setDateFilters(prev => {
      const cur = new Set(prev[colKey] || [])
      if (on) days.forEach(d => cur.add(d)); else days.forEach(d => cur.delete(d))
      return { ...prev, [colKey]: Array.from(cur) }
    })
  }
  const daysUnder = (tree: Record<string, Record<string, Set<string>>>, y?: string, mo?: string): string[] => {
    const out: string[] = []
    for (const yy in tree) { if (y && yy !== y) continue
      for (const mm in tree[yy]) { if (mo && mm !== mo) continue; tree[yy][mm].forEach(d => out.push(d)) } }
    return out
  }
  const allChecked = (colKey: string, days: string[]) => { const sel = new Set(dateFilters[colKey] || []); return days.length > 0 && days.every(d => sel.has(d)) }
  const someChecked = (colKey: string, days: string[]) => { const sel = new Set(dateFilters[colKey] || []); return days.some(d => sel.has(d)) }
  const treeNodeOpen = (k: string) => dateTreeOpen[k] ?? false
  const toggleNode = (k: string) => setDateTreeOpen(prev => ({ ...prev, [k]: !(prev[k] ?? false) }))

  const allFilteredIds = useMemo(() => rows.map(r => r.o.order_id), [rows])
  const allSelected = allFilteredIds.length > 0 && allFilteredIds.every(id => selected.has(id))
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(allFilteredIds))
  const toggleRow = (id: string) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const bulkReassign = async () => {
    if (!bulkCaller || selected.size === 0) return
    setBulkSaving(true)
    try {
      const ids = Array.from(selected); const now = new Date().toISOString()
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200)
        await supabase.from('dispatch_orders').update({ assigned_caller: bulkCaller, updated_at: now }).in('order_id', chunk)
        chunk.forEach(oid => void logOrderEvent(oid, 'note', `Caller assigned · ${bulkCaller}`))
      }
      setOrders(prev => prev.map(o => selected.has(o.order_id) ? { ...o, assigned_caller: bulkCaller } as DBOrder : o))
      setSelected(new Set()); setBulkCaller('')
    } finally { setBulkSaving(false) }
  }

  const loadLogs = useCallback(async (orderId: string) => {
    const { data } = await supabase.from('call_logs').select('*').eq('order_id', orderId).order('created_at', { ascending: false })
    setLogs(prev => ({ ...prev, [orderId]: (data as CallLog[]) || [] }))
  }, [supabase])
  const toggleExpand = (orderId: string) => { if (expanded === orderId) { setExpanded(null); return } setExpanded(orderId); if (!logs[orderId]) loadLogs(orderId) }

  const dispositions = queue === 'delay' ? DELAY_DISPOSITIONS : PREDISPATCH_DISPOSITIONS

  const draftFor = (id: string) => dispDraft[id] || { disp: '', note: '', callbackDate: '' }
  const setDraft = (id: string, patch: Partial<{ disp: string; note: string; callbackDate: string }>) =>
    setDispDraft(prev => ({ ...prev, [id]: { ...draftFor(id), ...patch } }))

  const confirmMarkDelivered = async () => {
    if (!markDeliver) return
    setMarkSaving(true)
    try {
      const o = markDeliver
      await supabase.from('dispatch_orders').update({
        tracking_status: 'delivered', delivered_at: markDate,
        manual_delivered_at: new Date().toISOString(), delivery_source: 'manual',
      }).eq('order_id', o.order_id)
      void logOrderEvent(o.order_id, 'note', `Manually marked delivered on ${markDate} (courier tracking override, excluded from OTDR)`, null)
      setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, tracking_status: 'delivered', delivered_at: markDate, delivery_source: 'manual' } as DBOrder : x))
      setMarkDeliver(null); setMarkDate(new Date().toISOString().slice(0, 10))
    } finally { setMarkSaving(false) }
  }

  const logDisposition = async (o: DBOrder, disp: string, note: string, channel = 'call') => {
    await supabase.from('call_logs').insert({ order_id: o.order_id, queue, channel, disposition: disp, note: note || null, caller: o.assigned_caller || null, created_by_email: currentUserEmail })
    // Also record it on the order's history timeline so calls show in Order History.
    void logOrderEvent(o.order_id, 'call', `Call · ${disp}${channel !== 'call' ? ` (${channel})` : ''}`, note || null)
  }

  // Commit a disposition (after any confirm/note gating already satisfied).
  const commitDisposition = async (o: DBOrder) => {
    const d = draftFor(o.order_id)
    if (!d.disp) return
    setSaving(o.order_id)
    try {
      const now = new Date().toISOString()
      const patch: Record<string, unknown> = { last_disposition: d.disp, last_disposition_at: now, updated_at: now }

      if (queue === 'predispatch' || queue === 'callbacks') {
        if (d.disp === 'Confirmed') { patch.confirmation_status = 'confirmed'; patch.confirmation_at = now; patch.callback_date = null }
        else if (d.disp === 'WhatsApp-confirmed') { patch.confirmation_status = 'whatsapp_confirmed'; patch.confirmation_at = now; patch.callback_date = null }
        else if (d.disp === 'Cancelled') { patch.confirmation_status = 'cancelled'; patch.confirmation_at = now; patch.is_cancelled = true; patch.manual_cancelled = true; patch.manual_cancelled_at = now; patch.callback_date = null }
        else if (d.disp === 'Hold') { patch.confirmation_status = 'hold'; patch.confirmation_at = now; patch.plan_decision = 'hold'; patch.scheduled_date = null; patch.callback_date = null }
        else if (d.disp === 'No answer') { /* log only */ }
        else if (d.disp === 'Call back later') { patch.callback_date = d.callbackDate || todayStr() }
      } else { // delay
        if (d.disp === 'Okay with delay') { /* lock via last_disposition */ }
        else if (d.disp === 'Wants to cancel') { patch.cancellation_requested = true; patch.cancellation_requested_at = now }
        else if (d.disp === 'No answer') { /* log only */ }
        else if (d.disp === 'Call back') { patch.callback_date = d.callbackDate || todayStr() }
        else if (d.disp === 'Escalate') { patch.escalated = true; patch.escalated_at = now }
      }

      await logDisposition(o, d.disp, d.note)
      await supabase.from('dispatch_orders').update(patch).eq('order_id', o.order_id)
      // Mirror the disposition onto the order lifecycle timeline (history panel).
      {
        const disp = d.disp
        const noteBits = [d.note || null, d.callbackDate ? `callback ${d.callbackDate}` : null].filter(Boolean).join(' · ') || null
        let evtType = 'note', evtTitle = `CallLens · ${disp}`
        if (disp === 'Hold') { evtType = 'hold'; evtTitle = 'Marked On Hold (CallLens)' }
        else if (disp === 'Cancelled') { evtType = 'cancelled'; evtTitle = 'Cancelled (CallLens)' }
        else if (disp === 'Confirmed' || disp === 'WhatsApp-confirmed') { evtType = 'note'; evtTitle = `Order confirmed (${disp === 'WhatsApp-confirmed' ? 'WhatsApp' : 'call'})` }
        else if (disp === 'Call back later' || disp === 'Call back') { evtType = 'note'; evtTitle = 'Callback scheduled' }
        else if (disp === 'Wants to cancel') { evtType = 'note'; evtTitle = 'Cancellation requested (CallLens)' }
        else if (disp === 'Escalate') { evtType = 'note'; evtTitle = 'Escalated (CallLens)' }
        else if (disp === 'Okay with delay') { evtType = 'note'; evtTitle = 'Customer okay with delay' }
        else if (disp === 'No answer') { evtType = 'note'; evtTitle = 'Call — no answer' }
        void logOrderEvent(o.order_id, evtType, evtTitle, noteBits)
      }
      setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, ...patch } as DBOrder : x))
      setDispDraft(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setConfirmingFor(null)
      if (logs[o.order_id]) loadLogs(o.order_id)
    } finally { setSaving(null) }
  }

  // Called on Save click — routes through confirm-step / note gating.
  const onSaveDisposition = (o: DBOrder) => {
    const d = draftFor(o.order_id)
    if (!d.disp) return
    if ((CONFIRM_NOTE_DISP.has(d.disp) || NOTE_ONLY_DISP.has(d.disp)) && !d.note.trim()) return // note required
    if (CONFIRM_NOTE_DISP.has(d.disp) && confirmingFor !== o.order_id) { setConfirmingFor(o.order_id); return } // ask confirm
    commitDisposition(o)
  }

  // Unlock a confirmed (locked) order with mandatory reason.
  const unlockOrder = async (o: DBOrder) => {
    const reason = (unlockDraft[o.order_id] || '').trim()
    if (!reason) return
    setSaving(o.order_id)
    try {
      const now = new Date().toISOString()
      await logDisposition(o, 'Unlocked', reason)
      const patch = { confirmation_status: null, confirmation_at: null, last_disposition: 'Unlocked', last_disposition_at: now, updated_at: now }
      await supabase.from('dispatch_orders').update(patch).eq('order_id', o.order_id)
      setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, ...patch } as DBOrder : x))
      setUnlockingFor(null); setUnlockDraft(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      if (logs[o.order_id]) loadLogs(o.order_id)
    } finally { setSaving(null) }
  }

  // Return calls: confirm pickup — save reverse AWB, move the return to picked_up (-> Returns tab).
  // STEP A — Approve the return (after the call). Sets the actual reason; NO reverse AWB yet.
  const approveReturn = async (o: DBOrder) => {
    const c = coordReturns[o.order_id]; const reason = (actualReason[o.order_id] || '').trim(); const note = (actualNote[o.order_id] || '').trim()
    if (!c || !reason) return
    setCoordBusy(o.order_id)
    try {
      const now = new Date().toISOString()
      const files = approvePhotos[o.order_id] || []
      let nPhotos = 0
      if (files.length) {
        try { nPhotos = await uploadReturnPhotos(supabase, files, { returnId: c.id, orderId: o.order_id, stage: 'approval', actor: currentUserEmail }) }
        catch (e) { setRcMsg(`Photo upload failed — return not approved: ${(e as Error).message}`); return }
      }
      // Keep the note typed when the return was raised; add the approval note after it.
      const notes = [c.note, note ? `Approval: ${note}` : null].filter(Boolean).join(' · ') || null
      await supabase.from('returns').update({ actual_reason: reason, notes, coord_state: 'approved', approved_at: now, approved_by: currentUserEmail || null, updated_at: now }).eq('id', c.id)
      void logOrderEvent(o.order_id, 'note', `Return approved · actual reason: ${reason}${note ? ` (${note})` : ''} · moved to Returns for pickup`, null)
      // Approved returns leave Return calls; pickup is entered in the Returns tab.
      setCoordReturns(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setRcMsg(`✓ ${o.order_id} approved${nPhotos ? ` with ${nPhotos} photo${nPhotos === 1 ? '' : 's'}` : ''} — moved to the Returns tab for pickup`)
      setApprovePhotos(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setActualReason(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setActualNote(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
    } finally { setCoordBusy(null) }
  }
  // STEP B — Mark picked up (later). Adds the reverse AWB; moves to Returns tab.
  const confirmPickup = async (o: DBOrder) => {
    const c = coordReturns[o.order_id]; const rev = (revDraft[o.order_id] || '').trim()
    if (!c || c.state !== 'approved' || !rev) return
    setCoordBusy(o.order_id)
    try {
      const now = new Date().toISOString()
      await supabase.from('returns').update({ reverse_tracking_id: rev, coord_state: 'picked_up', pickup_booked_at: now, pickup_booked_by: currentUserEmail || null, updated_at: now }).eq('id', c.id)
      void logOrderEvent(o.order_id, 'note', `Return picked up · reverse AWB ${rev} → ready for refund`, null)
      setCoordReturns(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setRevDraft(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
    } finally { setCoordBusy(null) }
  }
  // Return calls: customer cancelled the return — close it, log to history, revert the order.
  const cancelReturn = async (o: DBOrder, cancelReason: string) => {
    const c = coordReturns[o.order_id]; if (!c || !cancelReason) return
    setCoordBusy(o.order_id)
    try {
      const now = new Date().toISOString()
      await supabase.from('returns').update({ coord_state: 'cancelled', cancel_reason: cancelReason, cancelled_at: now, rejected_by: currentUserEmail || null, updated_at: now }).eq('id', c.id)
      await supabase.from('dispatch_orders').update({ tracking_status: 'delivered', last_disposition: 'Return cancelled', last_disposition_at: now, updated_at: now }).eq('order_id', o.order_id)
      void logOrderEvent(o.order_id, 'note', `Return cancelled — ${cancelReason} — closed, no refund`, null)
      setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, tracking_status: 'delivered' } as DBOrder : x))
      setCoordReturns(prev => { const n = { ...prev }; delete n[o.order_id]; return n })
      setCancelFor(null)
    } finally { setCoordBusy(null) }
  }

  // Logistics: mark a cancellation-requested order as a return (confirm-gated).
  const markAsReturn = async (o: DBOrder) => {
    setSaving(o.order_id)
    try {
      const now = new Date().toISOString()
      const { data: { user } } = await supabase.auth.getUser()
      await supabase.from('returns').upsert({
        order_id: o.order_id, source: 'rto', return_type: 'rto',
        reason: 'Customer return request',
        barcode: o.scanned_barcode || null,
        reverse_tracking_id: null,
        reverse_courier: o.courier || null,
        // In transit: the courier brings it back (RTO) — no pickup to coordinate, so it
        // goes straight to the Returns tab instead of Return calls.
        coord_state: null,
        notes: 'Marked as return while in transit — courier RTO',
        created_by: user?.id ?? null, created_by_email: user?.email ?? null,
        updated_at: now,
      }, { onConflict: 'order_id' })
      await logDisposition(o, 'Marked as return', 'Logistics confirmed RTO / return')
      // Clear the cancellation-requested flag; the return record now owns it.
      // Set tracking_status to 'rto' so the order leaves the delay queue (which
      // excludes rto) and the Returns tab takes over.
      const patch = { cancellation_requested: false, tracking_status: 'rto', last_disposition: 'Marked as return', last_disposition_at: now, updated_at: now }
      await supabase.from('dispatch_orders').update(patch).eq('order_id', o.order_id)
      setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, ...patch } as DBOrder : x))
      setReturningFor(null)
      if (logs[o.order_id]) loadLogs(o.order_id)
    } finally { setSaving(null) }
  }

  const setCaller = async (o: DBOrder, caller: string) => {
    await supabase.from('dispatch_orders').update({ assigned_caller: caller, updated_at: new Date().toISOString() }).eq('order_id', o.order_id)
    setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, assigned_caller: caller } as DBOrder : x))
  }
  const toggleWhatsapp = async (o: DBOrder) => {
    const now = new Date().toISOString(); const next = !o.whatsapp_sent
    await supabase.from('dispatch_orders').update({ whatsapp_sent: next, whatsapp_sent_at: next ? now : null, updated_at: now }).eq('order_id', o.order_id)
    if (next) await supabase.from('call_logs').insert({ order_id: o.order_id, queue, channel: 'whatsapp', disposition: 'WhatsApp sent', caller: o.assigned_caller || null, created_by_email: currentUserEmail })
    if (next) void logOrderEvent(o.order_id, 'note', 'WhatsApp message sent')
    setOrders(prev => prev.map(x => x.order_id === o.order_id ? { ...x, whatsapp_sent: next } as DBOrder : x))
    if (logs[o.order_id]) loadLogs(o.order_id)
  }

  const totalCols = activeCols.length + 4 // checkbox + WA + Disposition + log

  // Export the currently shown rows (respects active filters/sort; if no filter, exports the whole table).
  const exportCsv = () => {
    const cols = activeCols
    const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const header = cols.map(c => c.label)
    const lines = rows.map(r => cols.map(c => esc(c.get(r))).join(','))
    const csv = [header.join(','), ...lines].join('\n')
    return csv
  }

  const QueueBtn = ({ q, label, n }: { q: Queue; label: string; n: number }) => (
    <button onClick={() => setQueue(q)} style={{ padding: '6px 12px', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: queue === q ? 'var(--surface)' : 'transparent', color: queue === q ? 'var(--text)' : 'var(--text3)', boxShadow: queue === q ? '0 1px 2px rgba(0,0,0,0.08)' : 'none' }}>
      {label} <b style={{ color: queue === q ? 'var(--accent)' : 'var(--text3)' }}>{n}</b>
    </button>
  )

  const deliverModal = markDeliver ? (
    <div onClick={() => !markSaving && setMarkDeliver(null)} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', padding: 20, width: 320, maxWidth: '100%' }}>
        <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Mark delivered</div>
        <div style={{ fontSize: 12.5, color: 'var(--text2)', marginBottom: 14 }}>Order <span style={{ fontFamily: 'var(--font-mono)' }}>{markDeliver.order_id}</span> — pick the delivery date.</div>
        <WheelDatePicker value={markDate} onChange={setMarkDate} />
        <div style={{ fontSize: 12.5, color: 'var(--text2)', margin: '14px 0 12px' }}>Mark this order delivered on <b>{new Date(markDate + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</b>? This overrides courier tracking.</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={() => setMarkDeliver(null)} disabled={markSaving} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
          <button onClick={confirmMarkDelivered} disabled={markSaving} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--dispatched)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>{markSaving ? 'Saving…' : 'Confirm delivered'}</button>
        </div>
      </div>
    </div>
  ) : null

  return (
    <>
    {deliverModal}
      {cancelFor && (
        <div onClick={() => !coordBusy && setCancelFor(null)} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 210, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', padding: 18, width: 320, maxWidth: '100%' }}>
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Cancel this return?</div>
            <div style={{ fontSize: 12.5, color: 'var(--text2)', marginBottom: 12 }}>Order <span style={{ fontFamily: 'var(--font-mono)' }}>{cancelFor.order_id}</span> — record why the request is being cancelled.</div>
            <select value={cancelReasonVal} onChange={e => setCancelReasonVal(e.target.value)}
              style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, outline: 'none', marginBottom: 14 }}>
              {CANCEL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setCancelFor(null)} disabled={coordBusy === cancelFor.order_id} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Back</button>
              <button onClick={() => void cancelReturn(cancelFor, cancelReasonVal)} disabled={coordBusy === cancelFor.order_id || !cancelReasonVal} style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>{coordBusy === cancelFor.order_id ? 'Cancelling…' : 'Cancel return'}</button>
            </div>
          </div>
        </div>
      )}
      {chatPhone && (
        <div onClick={() => setChatPhone(null)} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ width: 360, maxWidth: '100%', maxHeight: '70vh', display: 'flex', flexDirection: 'column' as const, background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', overflow: 'hidden' as const }}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div><div style={{ fontSize: 13, fontWeight: 600 }}>{chatPhone.name || 'Customer'}</div><div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{chatPhone.phone}</div></div>
              <button onClick={() => setChatPhone(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)' }}><XCircle size={18} /></button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto' as const, padding: 14, display: 'flex', flexDirection: 'column' as const, gap: 8, background: 'var(--bg2)' }}>
              {chatLoading ? <div style={{ fontSize: 12, color: 'var(--text3)', textAlign: 'center' as const }}>Loading…</div> : chatMsgs.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text3)', textAlign: 'center' as const }}>No messages.</div> : (() => {
                // Collapse a message's sent/delivered/read (same msg_id) into ONE bubble with the furthest status.
                const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3 }
                type Bubble = { inbound: boolean; text: string; status: string; at: string | null }
                const bubbles: Bubble[] = []
                const outByMsg: Record<string, Bubble> = {}
                for (const m of chatMsgs) {
                  if (m.direction === 'in') { bubbles.push({ inbound: true, text: m.text || '', status: '', at: m.sent_at }); continue }
                  const key = m.msg_id || `${m.text}|${m.sent_at}`
                  const ex = outByMsg[key]
                  if (!ex) { const b: Bubble = { inbound: false, text: m.text || '', status: m.status, at: m.sent_at }; outByMsg[key] = b; bubbles.push(b) }
                  else { if ((rank[m.status] ?? 0) > (rank[ex.status] ?? 0)) ex.status = m.status; if (!ex.text && m.text) ex.text = m.text }
                }
                bubbles.sort((a, b) => new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime())
                const clean = (t: string) => t.replace(/\*([^*]+)\*/g, '$1')  // strip WhatsApp *bold* markers for display
                return bubbles.map((b, i) => (
                  <div key={i} style={{ alignSelf: b.inbound ? 'flex-start' : 'flex-end', maxWidth: '82%', background: b.inbound ? 'var(--surface)' : 'var(--dispatched-bg)', border: b.inbound ? '1px solid var(--border)' : 'none', borderRadius: b.inbound ? '12px 12px 12px 2px' : '12px 12px 2px 12px', padding: '7px 10px', fontSize: 12, whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const }}>
                    {b.text ? clean(b.text) : (b.inbound ? '—' : 'Template message')}
                    <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 4 }}>{b.inbound ? 'Customer' : 'You'}{b.status && !b.inbound ? ` \u00b7 ${b.status}` : ''}{b.at ? ` \u00b7 ${new Date(b.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</div>
                  </div>
                ))
              })()}
            </div>
            <div style={{ padding: '8px 14px', borderTop: '1px solid var(--border)', fontSize: 10, color: 'var(--text3)', textAlign: 'center' as const }}>Read-only \u00b7 reply in Interakt</div>
          </div>
        </div>
      )}
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' as const }}>
        <h1 style={{ fontSize: 20, fontWeight: 700 }}>CallLens</h1>
        <div style={{ display: 'flex', gap: 3, background: 'var(--bg2)', padding: 3, borderRadius: 7 }}>
          <QueueBtn q="predispatch" label="Pre-dispatch confirm" n={counts.pre} />
          <QueueBtn q="callbacks" label="Callbacks" n={counts.cb} />
          <QueueBtn q="delay" label="Delay check" n={counts.del} />
          <QueueBtn q="returncalls" label="Return calls" n={counts.rc} />
          <button onClick={() => setHideConfirmed(v => !v)} title="Hide orders the customer confirmed on WhatsApp" style={{ marginLeft: 8, padding: '5px 11px', borderRadius: 20, border: `1px solid ${hideConfirmed ? 'var(--accent)' : 'var(--border)'}`, background: hideConfirmed ? 'var(--accent-bg)' : 'var(--surface)', color: hideConfirmed ? 'var(--accent)' : 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}><CheckCircle size={12} /> Hide WhatsApp-confirmed</button>
        </div>
        {queue === 'returncalls' && rcMsg && <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', borderRadius: 20, padding: '4px 11px' }}>{rcMsg}</span>}
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text3)' }}>{loading ? 'loading…' : `${rows.length} shown`}</span>
        {anyFilter && <button onClick={clearAll} style={{ padding: '5px 11px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', fontSize: 12, fontWeight: 500, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}><X size={12} /> Clear filters</button>}
        <button onClick={() => _xg.handleExport({ rowCount: rows.length, summary: anyFilter ? 'filtered' : undefined, getCsv: exportCsv, filename: `calllens-${queue}-${todayStr()}.csv` })} disabled={loading || !rows.length || _xg.disabled} title={anyFilter ? 'Export the filtered rows' : 'Export all rows shown'} style={{ marginLeft: 'auto', padding: '5px 11px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: rows.length ? 'var(--text2)' : 'var(--text3)', fontSize: 12, fontWeight: 600, cursor: rows.length ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Download size={12} /> {_xg.status === 'none' || _xg.status === 'owner' ? _xg.label + (anyFilter ? ' (filtered)' : '') : _xg.label}</button>
      </div>

      {/* KPI cards — reflect the current queue AND the active column filters */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
        {kpis.map(k => (
          <div key={k.label} style={{ background: k.bg, borderRadius: 8, padding: '10px 14px', border: '1px solid var(--border)' }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: k.fg, fontFamily: 'var(--font-mono)' }}>{k.value}</div>
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>{k.label}</div>
          </div>
        ))}
      </div>

      {selected.size > 0 && (
        <div style={{ ...card, padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12, background: 'var(--accent-bg)', border: '1px solid var(--accent)' }}>
          <Users size={15} style={{ color: 'var(--accent)' }} />
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--accent)' }}>{selected.size} selected</span>
          <span style={{ fontSize: 13, color: 'var(--text2)' }}>Reassign to</span>
          <select value={bulkCaller} onChange={e => setBulkCaller(e.target.value)} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, cursor: 'pointer' }}>
            <option value="">Choose caller…</option>{CALLERS.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button onClick={bulkReassign} disabled={!bulkCaller || bulkSaving} style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: bulkCaller ? 'var(--accent)' : 'var(--bg2)', color: bulkCaller ? '#fff' : 'var(--text3)', fontSize: 13, fontWeight: 700, cursor: bulkCaller ? 'pointer' : 'not-allowed' }}>{bulkSaving ? 'Reassigning…' : 'Reassign'}</button>
          <button onClick={() => setSelected(new Set())} style={{ marginLeft: 'auto', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', fontSize: 12, cursor: 'pointer' }}>Clear</button>
        </div>
      )}

      <div style={{ ...card, overflow: 'visible' }}>
        <div style={{ overflowX: 'auto' as const, overflowY: 'auto' as const, maxHeight: 'calc(100vh - 260px)', borderRadius: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12, minWidth: 1250 }}>
            <thead style={{ position: 'sticky' as const, top: 0, zIndex: 30 }}>
              <tr style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
                <th style={{ padding: '8px 10px', background: 'var(--bg2)', width: 34 }}><input type="checkbox" checked={allSelected} onChange={toggleSelectAll} title="Select all filtered" /></th>
                {activeCols.map(col => (
                  <th key={col.key} style={{ padding: '8px 10px', textAlign: 'left' as const, background: 'var(--bg2)', whiteSpace: 'nowrap' as const, position: 'relative' as const, userSelect: 'none' as const }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span onClick={() => toggleSort(col.key)} style={{ cursor: 'pointer', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: sortKey === col.key ? 'var(--accent)' : 'var(--text3)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        {col.label}{sortKey === col.key && (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                      </span>
                      <button onClick={() => setOpenFilter(openFilter === col.key ? null : col.key)} title="Filter" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 1, display: 'inline-flex', color: hasFilter(col.key) ? 'var(--accent)' : 'var(--text3)', opacity: hasFilter(col.key) ? 1 : 0.45 }}><Filter size={11} /></button>
                    </div>
                    {openFilter === col.key && (
                      <div ref={popRef} style={{ position: 'absolute' as const, top: '100%', left: 0, marginTop: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 7, boxShadow: '0 6px 20px rgba(0,0,0,0.14)', padding: 10, zIndex: 50, minWidth: 170, textAlign: 'left' as const, fontFamily: 'var(--font-sans)' }}>
                        {col.type === 'category' ? (() => {
                          const all = catOptions[col.key] || []
                          const q = (catSearch[col.key] || '').toLowerCase()
                          const shown = q ? all.filter(o => o.toLowerCase().includes(q)) : all
                          const cur = catFilters[col.key] || []
                          const allShownOn = shown.length > 0 && shown.every(o => cur.includes(o))
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 5, minWidth: 180 }}>
                              {all.length > 8 && (
                                <input autoFocus value={catSearch[col.key] || ''} onChange={e => setCatSearch(prev => ({ ...prev, [col.key]: e.target.value }))} placeholder={`Search ${col.label}…`} style={{ padding: '5px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12, outline: 'none', boxSizing: 'border-box' as const }} />
                              )}
                              <div style={{ display: 'flex', gap: 10, padding: '1px 2px' }}>
                                <button onClick={() => setCatFilters(prev => { const merged = Array.from(new Set([...(prev[col.key] || []), ...shown])); return { ...prev, [col.key]: merged } })} style={{ background: 'none', border: 'none', color: 'var(--accent)', fontSize: 11, fontWeight: 600, cursor: 'pointer', padding: 0 }}>{allShownOn ? 'All shown ✓' : 'Select all'}</button>
                                {cur.length > 0 && <button onClick={() => setCatFilters(prev => ({ ...prev, [col.key]: [] }))} style={{ background: 'none', border: 'none', color: 'var(--text3)', fontSize: 11, fontWeight: 600, cursor: 'pointer', padding: 0 }}>Clear</button>}
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 3, maxHeight: 220, overflowY: 'auto' as const }}>
                                {shown.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text3)', padding: '2px 0' }}>No matches</div> : shown.map(opt => { const on = cur.includes(opt); return (
                                  <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text2)', cursor: 'pointer', padding: '2px 0' }}>
                                    <input type="checkbox" checked={on} onChange={() => setCatFilters(prev => { const c = prev[col.key] || []; const next = c.includes(opt) ? c.filter(x => x !== opt) : [...c, opt]; return { ...prev, [col.key]: next } })} />{opt}
                                  </label>) })}
                              </div>
                            </div>
                          )
                        })() : col.type === 'date' ? (
                          (() => {
                            const tree = dateTrees[col.key] || {}
                            const years = Object.keys(tree).sort((a, b) => b.localeCompare(a))
                            if (!years.length) return <div style={{ fontSize: 12, color: 'var(--text3)', padding: '2px 0' }}>No dates</div>
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 1, maxHeight: 280, overflowY: 'auto' as const, minWidth: 180 }}>
                                {(dateFilters[col.key]?.length ?? 0) > 0 && (
                                  <button onClick={() => setDateFilters(prev => ({ ...prev, [col.key]: [] }))} style={{ alignSelf: 'flex-start', background: 'none', border: 'none', color: 'var(--accent)', fontSize: 11, fontWeight: 600, cursor: 'pointer', padding: '0 0 4px' }}>Clear</button>
                                )}
                                {years.map(y => {
                                  const yKey = `${col.key}|${y}`, yDays = daysUnder(tree, y)
                                  const months = Object.keys(tree[y]).sort((a, b) => b.localeCompare(a))
                                  return (
                                    <div key={y}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 0' }}>
                                        <span onClick={() => toggleNode(yKey)} style={{ cursor: 'pointer', color: 'var(--text3)', display: 'inline-flex', width: 12 }}>{treeNodeOpen(yKey) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                                        <input type="checkbox" checked={allChecked(col.key, yDays)} ref={el => { if (el) el.indeterminate = !allChecked(col.key, yDays) && someChecked(col.key, yDays) }} onChange={e => toggleDays(col.key, yDays, e.target.checked)} />
                                        <span onClick={() => toggleNode(yKey)} style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{y}</span>
                                      </div>
                                      {treeNodeOpen(yKey) && months.map(mo => {
                                        const mKey = `${col.key}|${y}-${mo}`, mDays = daysUnder(tree, y, mo)
                                        const days = Array.from(tree[y][mo]).sort((a, b) => b.localeCompare(a))
                                        return (
                                          <div key={mo} style={{ marginLeft: 17 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 0' }}>
                                              <span onClick={() => toggleNode(mKey)} style={{ cursor: 'pointer', color: 'var(--text3)', display: 'inline-flex', width: 12 }}>{treeNodeOpen(mKey) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                                              <input type="checkbox" checked={allChecked(col.key, mDays)} ref={el => { if (el) el.indeterminate = !allChecked(col.key, mDays) && someChecked(col.key, mDays) }} onChange={e => toggleDays(col.key, mDays, e.target.checked)} />
                                              <span onClick={() => toggleNode(mKey)} style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--text2)' }}>{monthName(mo)}</span>
                                            </div>
                                            {treeNodeOpen(mKey) && days.map(d => {
                                              const on = (dateFilters[col.key] || []).includes(d)
                                              return (
                                                <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 17, padding: '2px 0', fontSize: 12, color: 'var(--text2)', cursor: 'pointer', fontFamily: 'var(--font-mono)' }}>
                                                  <input type="checkbox" checked={on} onChange={() => toggleDays(col.key, [d], !on)} />{dayNum(d)}
                                                </label>
                                              )
                                            })}
                                          </div>
                                        )
                                      })}
                                    </div>
                                  )
                                })}
                              </div>
                            )
                          })()
                        ) : (
                          <input autoFocus value={textFilters[col.key] || ''} onChange={e => setTextFilters(prev => ({ ...prev, [col.key]: e.target.value }))} placeholder={`Filter ${col.label}…`} style={{ width: '100%', padding: '6px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12, outline: 'none', boxSizing: 'border-box' as const }} />
                        )}
                      </div>
                    )}
                  </th>
                ))}
                {['WhatsApp', 'Disposition', ''].map((h, i) => <th key={i} style={{ padding: '8px 10px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)' }}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={totalCols} style={{ padding: 40, textAlign: 'center' as const, color: 'var(--text3)' }}>Loading…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={totalCols} style={{ padding: 40, textAlign: 'center' as const, color: 'var(--text3)' }}>No orders in this queue.</td></tr>
              ) : rows.map((r, i) => {
                const o = r.o
                const d = draftFor(o.order_id)
                const open = expanded === o.order_id
                const sel = selected.has(o.order_id)
                const locked = isLocked(o)
                const inConfirm = confirmingFor === o.order_id
                const inUnlock = unlockingFor === o.order_id
                const inReturn = returningFor === o.order_id
                const noteRequired = CONFIRM_NOTE_DISP.has(d.disp) || NOTE_ONLY_DISP.has(d.disp)
                const showCallbackDate = d.disp === 'Call back later' || d.disp === 'Call back'
                return (
                  <Fragment key={o.id}>
                    <tr style={{ borderBottom: open ? 'none' : '1px solid var(--border)', background: sel ? 'var(--accent-bg)' : locked ? 'var(--bg2)' : (i % 2 === 0 ? 'transparent' : 'var(--bg2)'), opacity: locked ? 0.6 : 1 }}>
                      <td style={{ padding: '8px 10px' }}><input type="checkbox" checked={sel} onChange={() => toggleRow(o.order_id)} /></td>
                      {activeCols.map(col => (
                        <td key={col.key} style={{ padding: '8px 10px', fontFamily: col.key === 'customer' ? 'var(--font-sans)' : 'var(--font-mono)', fontSize: 11, whiteSpace: 'nowrap' as const, color: 'var(--text)', maxWidth: col.key === 'customer' ? 150 : undefined, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {col.key === 'caller' ? (
                            <select value={o.assigned_caller || ''} onChange={e => setCaller(o, e.target.value)} style={{ fontSize: 11, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', cursor: 'pointer' }}>
                              <option value="">—</option>{CALLERS.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                          ) : col.render ? col.render(r) : String(col.get(r))}
                        </td>
                      ))}
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' as const }}>
                        {(() => { const w = waStateOf(o.contact_number); const st = WA_STYLE[w.state] || WA_STYLE.none; return (
                          <span title={`WhatsApp: ${w.state}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: st.fg, background: st.bg, border: st.bg === 'transparent' ? 'none' : `1px solid ${st.fg}`, padding: st.bg === 'transparent' ? '0' : '2px 8px', borderRadius: 20, whiteSpace: 'nowrap' as const }}>{st.label}{w.at && w.state !== 'none' ? ` \u00b7 ${ago(w.at)}` : ''}</span>
                        ) })()}
                        <button onClick={() => void openChat(o.contact_number, o.customer_name || '')} disabled={waStateOf(o.contact_number).state === 'none'} title="View WhatsApp conversation"
                          style={{ marginLeft: 6, background: 'none', border: `1px solid ${waStateOf(o.contact_number).replyCount > 0 ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 6, padding: '2px 7px', color: waStateOf(o.contact_number).state === 'none' ? 'var(--text3)' : waStateOf(o.contact_number).replyCount > 0 ? 'var(--accent)' : 'var(--text2)', cursor: waStateOf(o.contact_number).state === 'none' ? 'default' : 'pointer', fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'middle', opacity: waStateOf(o.contact_number).state === 'none' ? 0.4 : 1 }}>
                          <MessageCircle size={12} />{waStateOf(o.contact_number).replyCount > 0 ? ` ${waStateOf(o.contact_number).replyCount}` : ''}
                        </button>
                        {queue === 'delay' && o.delivery_source === 'manual' && <span title="Manually marked delivered" style={{ fontSize: 10, color: 'var(--text3)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 6px' }}>manual</span>}
                        {queue === 'delay' && o.tracking_status !== 'delivered' && <button onClick={() => { setMarkDate(new Date().toISOString().slice(0, 10)); setMarkDeliver(o) }} title="Mark delivered (courier didn't update)" style={{ background: 'none', border: '1px solid var(--dispatched)', borderRadius: 5, padding: '2px 7px', color: 'var(--dispatched)', fontSize: 11, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}><CheckCircle size={11} /> Mark delivered</button>}
                        {queue === 'returncalls' && (() => {
                          const c = coordReturns[o.order_id]; const approved = c?.state === 'approved'
                          const inp = { padding: '5px 9px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, outline: 'none' as const }
                          return (
                          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 7, minWidth: 300 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' as const }}>
                              {o.contact_number && <a href={`tel:${o.contact_number}`} title="Call customer" style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--accent)', textDecoration: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '3px 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Phone size={12} /> {o.contact_number}</a>}
                              {approved && <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', borderRadius: 20, padding: '3px 9px' }}>✓ Approved · awaiting pickup</span>}
                              {approved && c?.actualReason && <span style={{ fontSize: 11, color: 'var(--text2)' }}>Reason: <b>{c.actualReason}</b>{c.note ? <> — <span style={{ fontStyle: 'italic' as const }}>{c.note}</span></> : null}</span>}
                            </div>
                            {!approved ? (
                              // STEP A — call, set actual reason, Approve / Cancel
                              <>
                                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' as const }}>
                                  <select value={actualReason[o.order_id] || ''} onChange={e => setActualReason(prev => ({ ...prev, [o.order_id]: e.target.value }))} title="Actual reason (required to approve)"
                                    style={{ ...inp, minWidth: 160, border: `1px solid ${(actualReason[o.order_id] || '').trim() ? 'var(--border)' : '#fecaca'}`, color: (actualReason[o.order_id] || '') ? 'var(--text)' : 'var(--text3)' }}>
                                    <option value="">Actual reason…</option>
                                    {ACTUAL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                                  </select>
                                  <input value={actualNote[o.order_id] || ''} onChange={e => setActualNote(prev => ({ ...prev, [o.order_id]: e.target.value }))} placeholder="Note (optional)" style={{ ...inp, flex: 1, minWidth: 120 }} />
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' as const }}>
                                  <label style={{ ...inp, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text2)', fontWeight: 600 }}>
                                    <Camera size={13} /> {(approvePhotos[o.order_id] || []).length ? 'Add more photos' : 'Add damage photos'}
                                    <input type="file" accept="image/*" multiple onChange={e => { const picked = Array.from(e.target.files || []); e.target.value = ''; setApprovePhotos(prev => ({ ...prev, [o.order_id]: [...(prev[o.order_id] || []), ...picked].slice(0, 4) })) }} style={{ display: 'none' }} />
                                  </label>
                                  {(approvePhotos[o.order_id] || []).map((f, i) => (
                                    <span key={i} style={{ fontSize: 11, color: 'var(--text2)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 5, padding: '3px 7px', display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 150 }}>
                                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{f.name}</span>
                                      <button onClick={() => setApprovePhotos(prev => ({ ...prev, [o.order_id]: (prev[o.order_id] || []).filter((_, j) => j !== i) }))} aria-label="Remove photo" style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0, display: 'flex' }}><X size={11} /></button>
                                    </span>
                                  ))}
                                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>optional · up to 4</span>
                                </div>
                                <div style={{ display: 'flex', gap: 7 }}>
                                  {(() => { const ok = !!(actualReason[o.order_id] || '').trim(); return (
                                  <button onClick={() => void approveReturn(o)} disabled={coordBusy === o.order_id || !ok} title="Approve the return (adds the actual reason). Pickup/reverse AWB is a later step."
                                    style={{ border: `1px solid ${ok ? 'var(--dispatched)' : 'var(--border)'}`, borderRadius: 6, padding: '6px 12px', background: 'var(--surface)', color: ok ? 'var(--dispatched)' : 'var(--text3)', fontSize: 12, fontWeight: 600, cursor: ok ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircle size={13} /> Approve</button>
                                  ) })()}
                                  <button onClick={() => { setCancelReasonVal('Could not contact customer'); setCancelFor(o) }} disabled={coordBusy === o.order_id} title="Cancel the return request"
                                    style={{ border: '1px solid #fecaca', borderRadius: 6, padding: '6px 12px', background: 'var(--surface)', color: 'var(--critical)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}><XCircle size={13} /> Cancel return</button>
                                </div>
                              </>
                            ) : (
                              // STEP B — piece picked up: add reverse AWB, Mark picked up / Cancel
                              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' as const }}>
                                <input value={revDraft[o.order_id] || ''} onChange={e => setRevDraft(prev => ({ ...prev, [o.order_id]: e.target.value }))} placeholder="Reverse tracking ID" style={{ ...inp, minWidth: 160, fontFamily: 'var(--font-mono)' }} />
                                {(() => { const ok = !!(revDraft[o.order_id] || '').trim(); return (
                                <button onClick={() => void confirmPickup(o)} disabled={coordBusy === o.order_id || !ok} title="Mark picked up → moves to Returns for refund"
                                  style={{ border: `1px solid ${ok ? 'var(--dispatched)' : 'var(--border)'}`, borderRadius: 6, padding: '6px 12px', background: 'var(--surface)', color: ok ? 'var(--dispatched)' : 'var(--text3)', fontSize: 12, fontWeight: 600, cursor: ok ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 4 }}><Truck size={13} /> Mark picked up</button>
                                ) })()}
                                <button onClick={() => { setCancelReasonVal('Could not contact customer'); setCancelFor(o) }} disabled={coordBusy === o.order_id} title="Cancel the return request"
                                  style={{ border: '1px solid #fecaca', borderRadius: 6, padding: '6px 12px', background: 'var(--surface)', color: 'var(--critical)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}><XCircle size={13} /> Cancel return</button>
                              </div>
                            )}
                          </div>
                          ) })()}
                      </td>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' as const, minWidth: 260 }}>
                        {locked ? (
                          // Locked → show lock + unlock affordance.
                          inUnlock ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <input autoFocus value={unlockDraft[o.order_id] || ''} onChange={e => setUnlockDraft(prev => ({ ...prev, [o.order_id]: e.target.value }))} placeholder="reason to reopen (required)…" style={{ fontSize: 11, padding: '4px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', width: 170, outline: 'none' }} />
                              <button onClick={() => unlockOrder(o)} disabled={saving === o.order_id || !(unlockDraft[o.order_id] || '').trim()} style={{ padding: '4px 8px', borderRadius: 5, border: 'none', background: (unlockDraft[o.order_id] || '').trim() ? 'var(--accent)' : 'var(--bg2)', color: (unlockDraft[o.order_id] || '').trim() ? '#fff' : 'var(--text3)', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>Reopen</button>
                              <button onClick={() => setUnlockingFor(null)} style={{ padding: '4px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', fontSize: 11, cursor: 'pointer' }}>Cancel</button>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text3)', fontSize: 11 }}>
                              <Lock size={12} /> <span>{o.last_disposition || 'Actioned'}</span>
                              <button onClick={() => setUnlockingFor(o.order_id)} title="Reopen with reason" style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 5, padding: '2px 6px', color: 'var(--accent)', fontSize: 11, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Unlock size={11} /> Reopen</button>
                            </div>
                          )
                        ) : inConfirm ? (
                          // Confirm step for Cancelled / Hold / Wants to cancel.
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--critical-bg)', border: '1px solid #fecaca', borderRadius: 6, padding: '4px 8px' }}>
                            <AlertTriangle size={13} style={{ color: 'var(--critical)' }} />
                            <span style={{ fontSize: 11, color: 'var(--critical)', fontWeight: 600 }}>Confirm “{d.disp}”?</span>
                            <button onClick={() => commitDisposition(o)} disabled={saving === o.order_id} style={{ padding: '4px 9px', borderRadius: 5, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>{saving === o.order_id ? '…' : 'Yes'}</button>
                            <button onClick={() => setConfirmingFor(null)} style={{ padding: '4px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', fontSize: 11, cursor: 'pointer' }}>Back</button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' as const }}>
                            <select value={d.disp} onChange={e => setDraft(o.order_id, { disp: e.target.value })} style={{ fontSize: 11, padding: '4px 7px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}>
                              <option value="">{o.last_disposition ? `↻ ${o.last_disposition}` : 'Set disposition…'}</option>
                              {dispositions.map(dp => <option key={dp} value={dp}>{dp}</option>)}
                            </select>
                            {d.disp && (<>
                              {showCallbackDate && <input type="date" value={d.callbackDate} onChange={e => setDraft(o.order_id, { callbackDate: e.target.value })} title="Callback date (optional)" style={{ fontSize: 11, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)' }} />}
                              <input value={d.note} onChange={e => setDraft(o.order_id, { note: e.target.value })} placeholder={noteRequired ? 'note (required)…' : 'note…'} style={{ fontSize: 11, padding: '4px 7px', borderRadius: 5, border: `1px solid ${noteRequired && !d.note.trim() ? '#fecaca' : 'var(--border)'}`, background: 'var(--bg)', color: 'var(--text)', width: 120, outline: 'none' }} />
                              <button onClick={() => onSaveDisposition(o)} disabled={saving === o.order_id || (noteRequired && !d.note.trim())} style={{ padding: '4px 8px', borderRadius: 5, border: 'none', background: (noteRequired && !d.note.trim()) ? 'var(--bg2)' : 'var(--accent)', color: (noteRequired && !d.note.trim()) ? 'var(--text3)' : '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}><Check size={11} /> {saving === o.order_id ? '…' : 'Save'}</button>
                            </>)}
                            {/* Logistics: Mark as return for cancellation-requested delay orders */}
                            {queue === 'delay' && o.cancellation_requested && !d.disp && (
                              inReturn ? (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--today-bg)', border: '1px solid #fed7aa', borderRadius: 6, padding: '3px 7px' }}>
                                  <span style={{ fontSize: 11, color: 'var(--today)', fontWeight: 600 }}>Create return?</span>
                                  <button onClick={() => markAsReturn(o)} disabled={saving === o.order_id} style={{ padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--today)', color: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>{saving === o.order_id ? '…' : 'Confirm'}</button>
                                  <button onClick={() => setReturningFor(null)} style={{ padding: '3px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', fontSize: 11, cursor: 'pointer' }}>Back</button>
                                </span>
                              ) : (
                                <button onClick={() => setReturningFor(o.order_id)} title="Logistics: coordinate RTO then create the return" style={{ padding: '4px 9px', borderRadius: 5, border: '1px solid #fed7aa', background: 'var(--today-bg)', color: 'var(--today)', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}><RotateCcw size={11} /> Mark as return</button>
                              )
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' as const }}>
                        <button onClick={() => toggleExpand(o.order_id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11 }}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} log</button>
                      </td>
                    </tr>
                    {open && (
                      <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
                        <td colSpan={totalCols} style={{ padding: '4px 12px 14px 40px' }}>
                          {!logs[o.order_id] ? <span style={{ fontSize: 12, color: 'var(--text3)' }}>Loading history…</span>
                            : logs[o.order_id].length === 0 ? <span style={{ fontSize: 12, color: 'var(--text3)' }}>No calls or messages logged yet.</span>
                            : <div style={{ borderLeft: '2px solid var(--border)', paddingLeft: 14, display: 'flex', flexDirection: 'column' as const, gap: 6 }}>
                                {logs[o.order_id].map(l => (
                                  <div key={l.id} style={{ fontSize: 12, color: 'var(--text2)', display: 'flex', alignItems: 'baseline', gap: 8 }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', color: l.channel === 'whatsapp' ? '#16a34a' : 'var(--accent)' }}>{l.channel === 'whatsapp' ? <MessageCircle size={12} /> : <Phone size={12} />}</span>
                                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>{fmtTime(l.created_at)}</span>
                                    <span style={{ fontWeight: 600 }}>{l.disposition}</span>
                                    {l.note && <span style={{ color: 'var(--text3)' }}>· {l.note}</span>}
                                    {l.caller && <span style={{ color: 'var(--text3)', fontSize: 11 }}>· {l.caller}</span>}
                                  </div>
                                ))}
                              </div>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
    </>
  )
}
