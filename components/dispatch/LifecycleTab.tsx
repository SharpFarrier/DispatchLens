'use client'
import { useState, useEffect, useCallback, useMemo, Fragment } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import DrumDatePicker from './DrumDatePicker'
import { Search, RotateCcw, Ban, History, X, AlertTriangle, Activity, Download, Printer } from 'lucide-react'

const SW_BLOCK = 400   // linkage-check sheet: SW boxes are checked in blocks of 400 serials

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }

// Unified frame→box lifecycle. One record per frame (pieces) joined to the box it
// was packed into (packed_units, via piece_id), PLUS frameless boxes (tables,
// mattress-only, pre-Pack&Map). The browse list is a cohort by generation date
// (default last 7 days); the search box is GLOBAL (any barcode, any date).
// Admin actions (void / dispatched-in-error) act on the box and are carried over
// from the old box-centric tab.

interface Piece {
  id: string; barcode: string; shape: string | null; size: string | null; colour: string | null
  mattress: string | null; status: string; created_at: string | null; picked_at: string | null
  packed_at: string | null; packed_barcode: string | null; error_at: string | null; error_reason: string | null
  cycle?: number | null; returned_at?: string | null; scrapped_at?: string | null; recoat_tag?: string | null
}
// The return record(s) behind a frame or box — drives the "after return" half of the cycle.
interface Ret {
  id: string; order_id: string | null; barcode: string | null; treatment_state: string | null; damage_type: string | null
  warehouse_received_at: string | null; inspected_at: string | null; repaired_at: string | null
  recoated_at: string | null; recoat_tag: string | null; repacked_at: string | null; repacked_barcode: string | null
  closed_untracked_at: string | null; frame_barcode: string | null; reserved_barcode: string | null; created_at: string
}
interface FrameEvent { id: string; cycle: number; event: string; tag_no: string | null; note: string | null; actor: string | null; created_at: string }
interface After { returns: Ret[]; frameEvents: FrameEvent[]; otherBoxes: Box[] }
const DAMAGE: Record<string, string> = { frame: 'Frame damaged', cloth: 'Cloth torn', foam: 'Foam pressed', sellable: 'Sellable as-is', scrap: 'Scrap' }
const EVENT_LABEL: Record<string, string> = { returned: 'Came back', inspected: 'Inspected', repaired: 'Repaired', recoated: 'Recoated', packed: 'Packed again', scrapped: 'Scrapped' }
interface Box {
  id: string; barcode: string; sku: string; status: string; source: string | null; piece_id: string | null
  packed_at: string | null; stocked_at: string | null; dispatched_at: string | null; picked_at: string | null
  returned_at: string | null; rto_at: string | null; error_at: string | null; error_reason: string | null
  voided_at: string | null; void_reason: string | null; prev_status: string | null
  column_code: string | null; picked_courier: string | null; created_at: string | null
}
interface Rec { key: string; frame: Piece | null; box: Box | null }
interface UnitEvent { id: string; from_status: string | null; to_status: string; reason: string | null; created_at: string }

// The six stages Adi tracks (the box's own column-pick is folded into stocked→dispatched).
const STAGES = [
  { key: 'generated',  label: 'Generated',  c: 'var(--text3)',      bg: 'var(--bg2)' },
  { key: 'picked',     label: 'Picked',     c: 'var(--accent)',     bg: 'var(--accent-bg)' },
  { key: 'packed',     label: 'Packed',     c: 'var(--accent)',     bg: 'var(--accent-bg)' },
  { key: 'stocked',    label: 'In Stock',   c: 'var(--dispatched)', bg: 'var(--dispatched-bg)' },
  { key: 'dispatched', label: 'Dispatched', c: 'var(--text2)',      bg: 'var(--bg2)' },
  { key: 'returned',   label: 'Returned',   c: 'var(--today)',      bg: 'var(--today-bg)' },
] as const
type StageKey = typeof STAGES[number]['key']
const SIDE: Record<string, { label: string; c: string; bg: string }> = {
  void:  { label: 'Void',  c: 'var(--text3)',    bg: 'var(--bg2)' },
  repair:   { label: 'In repair', c: 'var(--today)', bg: 'var(--today-bg)' },
  scrapped: { label: 'Scrapped',  c: 'var(--text3)', bg: 'var(--bg2)' },
  error: { label: 'Error', c: 'var(--critical)', bg: 'var(--critical-bg)' },
}

const IST = 'Asia/Kolkata'
const istYmd = (dt: Date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt)
const addDaysYmd = (ymd: string, n: number) => { const d = new Date(ymd + 'T00:00:00+05:30'); d.setDate(d.getDate() + n); return istYmd(d) }
const sinceIso = (ymd: string) => new Date(ymd + 'T00:00:00+05:30').toISOString()
const untilIso = (ymd: string) => new Date(ymd + 'T23:59:59.999+05:30').toISOString()
const fmt = (t: string | null) => t ? new Date(t).toLocaleString('en-IN', { timeZone: IST, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : null

// Stage timestamps for a record (frame half + box half).
function stageTimes(r: Rec): Record<StageKey, string | null> {
  const f = r.frame, b = r.box
  return {
    generated:  f?.created_at ?? b?.created_at ?? null,
    picked:     f?.picked_at ?? null,
    packed:     f?.packed_at ?? b?.packed_at ?? null,
    stocked:    b?.stocked_at ?? null,
    dispatched: b?.dispatched_at ?? null,
    returned:   b?.returned_at ?? b?.rto_at ?? null,
  }
}
// Current furthest stage (with side-states taking priority).
function currentStage(r: Rec): string {
  if (r.box?.status === 'void') return 'void'
  if (r.frame?.status === 'scrapped') return 'scrapped'
  if (r.frame?.status === 'returned') return 'repair'
  if (r.box?.error_at || r.frame?.status === 'error') return 'error'
  const t = stageTimes(r)
  for (let i = STAGES.length - 1; i >= 0; i--) { if (t[STAGES[i].key]) return STAGES[i].key }
  return 'generated'
}
function badgeFor(stage: string) {
  const s = STAGES.find(x => x.key === stage) || SIDE[stage]
  return s || { label: stage, c: 'var(--text3)', bg: 'var(--bg2)' }
}

export default function LifecycleTab({ userId, isOwner = false }: { userId: string; isOwner?: boolean }) {
  const supabase = createClient()
  const today = istYmd()
  const [from, setFrom] = useState(addDaysYmd(today, -6))
  const [to, setTo] = useState(today)
  const [preset, setPreset] = useState<'7d' | '30d' | '90d' | 'custom'>('7d')
  const [records, setRecords] = useState<Rec[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [searchRecs, setSearchRecs] = useState<Rec[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [stageFilter, setStageFilter] = useState<string | null>(null)
  const [selected, setSelected] = useState<Rec | null>(null)
  const [events, setEvents] = useState<Record<string, UnitEvent[]>>({})
  const [after, setAfter] = useState<Record<string, After>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [voidModal, setVoidModal] = useState<Box | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [errorModal, setErrorModal] = useState<Box | null>(null)
  const [errorReason, setErrorReason] = useState('')
  const [msg, setMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null)

  // Linkage-check sheet — SW boxes grouped into blocks of 400 serials.
  const [swBoxes, setSwBoxes] = useState<{ id: string; seq: number | null; barcode: string; sku: string; piece_id: string | null }[]>([])
  const [blockSel, setBlockSel] = useState(1)
  const [sheetMode, setSheetMode] = useState<'full' | 'exceptions'>('full')
  const [sheetBusy, setSheetBusy] = useState(false)

  const flash = (text: string, type: 'success' | 'error' = 'success') => { setMsg({ text, type }); setTimeout(() => setMsg(null), 3500) }

  // Fetch rows where `col` is in a possibly-large id list, chunked.
  const chunkIn = useCallback(async <T,>(table: string, col: string, ids: string[]): Promise<T[]> => {
    const out: T[] = []
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await supabase.from(table).select('*').in(col, ids.slice(i, i + 200))
      if (data) out.push(...(data as T[]))
    }
    return out
  }, [supabase])

  // Given some frames + some boxes, fetch the complementary halves and stitch into records.
  const completeAndStitch = useCallback(async (frames: Piece[], boxes: Box[]): Promise<Rec[]> => {
    const frameById = new Map(frames.map(f => [f.id, f]))
    const missFrameIds = [...new Set(boxes.map(b => b.piece_id).filter((x): x is string => !!x).filter(id => !frameById.has(id)))]
    for (const f of await chunkIn<Piece>('pieces', 'id', missFrameIds)) frameById.set(f.id, f)
    const haveByPiece = new Map(boxes.filter(b => b.piece_id).map(b => [b.piece_id as string, b]))
    const missBoxFrameIds = [...frameById.keys()].filter(id => !haveByPiece.has(id))
    const moreBoxes = await chunkIn<Box>('packed_units', 'piece_id', missBoxFrameIds)
    const allBoxes = [...boxes]
    for (const b of moreBoxes) if (!allBoxes.some(x => x.id === b.id)) allBoxes.push(b)
    const boxByPiece = new Map(allBoxes.filter(b => b.piece_id).map(b => [b.piece_id as string, b]))
    // Fallback: a frame packed to an SW box whose back-link (piece_id) never landed
    // (e.g. a dropped connection mid-map) — resolve the box by the frame's
    // packed_barcode so it still shows as packed instead of "not yet packed".
    const haveBarcodes = new Set(allBoxes.map(b => b.barcode))
    const orphanCodes = [...new Set([...frameById.values()]
      .filter(f => f.packed_barcode && /^SW-/i.test(f.packed_barcode) && !boxByPiece.get(f.id) && !haveBarcodes.has(f.packed_barcode))
      .map(f => f.packed_barcode as string))]
    for (const b of await chunkIn<Box>('packed_units', 'barcode', orphanCodes)) if (!allBoxes.some(x => x.id === b.id)) allBoxes.push(b)
    const boxByBarcode = new Map(allBoxes.map(b => [b.barcode, b]))
    const recs: Rec[] = []
    const usedBoxIds = new Set<string>()
    for (const f of frameById.values()) {
      // A frame on its 2nd+ cycle has older boxes still pointing at it — its CURRENT box is
      // only the one it says it is packed in (none while it waits in coated stock).
      const box = (f.cycle || 1) > 1
        ? (f.packed_barcode ? boxByBarcode.get(f.packed_barcode) || null : null)
        : (boxByPiece.get(f.id) || (f.packed_barcode ? boxByBarcode.get(f.packed_barcode) || null : null))
      if (box) usedBoxIds.add(box.id)
      recs.push({ key: 'f-' + f.id, frame: f, box })
    }
    for (const b of allBoxes) if (!b.piece_id && !usedBoxIds.has(b.id)) recs.push({ key: 'b-' + b.id, frame: null, box: b })
    return recs
  }, [chunkIn])

  // Browse cohort: frames generated in the window + frameless boxes created in the window.
  const loadWindow = useCallback(async () => {
    setLoading(true)
    const s = sinceIso(from), u = untilIso(to)
    const [frames, framelessBoxes] = await Promise.all([
      fetchAllRows<Piece>((f, t) => supabase.from('pieces').select('*').gte('created_at', s).lte('created_at', u).order('created_at', { ascending: false }).order('id', { ascending: false }).range(f, t)),
      fetchAllRows<Box>((f, t) => supabase.from('packed_units').select('*').is('piece_id', null).gte('created_at', s).lte('created_at', u).order('created_at', { ascending: false }).order('id', { ascending: false }).range(f, t)),
    ])
    const recs = await completeAndStitch(frames, framelessBoxes)
    recs.sort((a, b) => (stageTimes(b).generated || '').localeCompare(stageTimes(a).generated || ''))
    setRecords(recs)
    setLoading(false)
  }, [supabase, from, to, completeAndStitch])

  useEffect(() => { loadWindow() }, [loadWindow])

  // Load all SW boxes once for the linkage-check sheet; default to the current block.
  useEffect(() => { (async () => {
    const rows = await fetchAllRows<{ id: string; seq: number | null; barcode: string; sku: string; piece_id: string | null }>(
      (f, t) => supabase.from('packed_units').select('id, seq, barcode, sku, piece_id').like('barcode', 'SW-%').order('seq', { ascending: true }).range(f, t))
    setSwBoxes(rows || [])
    const maxSeq = (rows || []).reduce((mx, b) => Math.max(mx, b.seq || 0), 0)
    setBlockSel(Math.max(1, Math.ceil(maxSeq / SW_BLOCK)))
  })() }, [supabase])

  // Global search — any barcode (frame or box), ignoring the date window.
  const runSearch = useCallback(async (raw: string) => {
    const q = raw.trim()
    if (!q) { setSearchRecs(null); return }
    setSearching(true)
    const [frames, boxes] = await Promise.all([
      fetchAllRows<Piece>((f, t) => supabase.from('pieces').select('*').ilike('barcode', `%${q}%`).range(f, t)),
      fetchAllRows<Box>((f, t) => supabase.from('packed_units').select('*').or(`barcode.ilike.%${q}%,sku.ilike.%${q}%`).range(f, t)),
    ])
    const recs = await completeAndStitch(frames, boxes)
    recs.sort((a, b) => (stageTimes(b).generated || '').localeCompare(stageTimes(a).generated || ''))
    setSearchRecs(recs.slice(0, 500))
    setSearching(false)
  }, [supabase, completeAndStitch])

  // Debounce the search box.
  useEffect(() => {
    const h = setTimeout(() => { void runSearch(query) }, 300)
    return () => clearTimeout(h)
  }, [query, runSearch])

  const active = searchRecs !== null ? searchRecs : records
  const list = useMemo(() => {
    if (!stageFilter) return active
    return active.filter(r => { const t = stageTimes(r); return stageFilter === 'generated' ? true : !!t[stageFilter as StageKey] })
  }, [active, stageFilter])

  // Funnel "reached" counts over the active set (cumulative, so count == filtered length).
  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const st of STAGES) c[st.key] = active.filter(r => st.key === 'generated' ? true : !!stageTimes(r)[st.key]).length
    return c
  }, [active])

  const pickPreset = (p: '7d' | '30d' | '90d') => {
    setPreset(p); const t = istYmd()
    setTo(t); setFrom(addDaysYmd(t, p === '7d' ? -6 : p === '30d' ? -29 : -89))
  }

  async function selectRec(r: Rec) {
    setSelected(r)
    if (r.box && !events[r.box.id]) {
      const { data } = await supabase.from('packed_unit_events').select('id, from_status, to_status, reason, created_at').eq('packed_unit_id', r.box.id).order('created_at')
      setEvents(prev => ({ ...prev, [r.box!.id]: (data as UnitEvent[]) || [] }))
    }
    // After-return half: the return record(s), the frame's cycle history, and its earlier boxes.
    const RET_COLS = 'id, order_id, barcode, treatment_state, damage_type, warehouse_received_at, inspected_at, repaired_at, recoated_at, recoat_tag, repacked_at, repacked_barcode, closed_untracked_at, frame_barcode, reserved_barcode, created_at'
    const [byFrame, byBox, fe, ob] = await Promise.all([
      r.frame ? supabase.from('returns').select(RET_COLS).eq('piece_id', r.frame.id) : Promise.resolve({ data: [] }),
      r.box ? supabase.from('returns').select(RET_COLS).eq('barcode', r.box.barcode) : Promise.resolve({ data: [] }),
      r.frame ? supabase.from('piece_events').select('id, cycle, event, tag_no, note, actor, created_at').eq('piece_id', r.frame.id).order('created_at') : Promise.resolve({ data: [] }),
      r.frame ? supabase.from('packed_units').select('*').eq('piece_id', r.frame.id) : Promise.resolve({ data: [] }),
    ])
    const seen = new Set<string>()
    const rets = [...((byFrame.data as Ret[]) || []), ...((byBox.data as Ret[]) || [])].filter(x => !seen.has(x.id) && !!seen.add(x.id))
      .sort((a, b) => (a.warehouse_received_at || a.created_at).localeCompare(b.warehouse_received_at || b.created_at))
    setAfter(prev => ({ ...prev, [r.key]: {
      returns: rets, frameEvents: (fe.data as FrameEvent[]) || [],
      otherBoxes: ((ob.data as Box[]) || []).filter(b => b.id !== r.box?.id).sort((a, b) => (a.packed_at || '').localeCompare(b.packed_at || '')),
    } }))
  }

  // Keep a mutated box in sync across records + selection.
  const patchBox = (boxId: string, patch: Partial<Box>) => {
    const apply = (r: Rec): Rec => r.box && r.box.id === boxId ? { ...r, box: { ...r.box, ...patch } } : r
    setRecords(prev => prev.map(apply))
    setSearchRecs(prev => prev ? prev.map(apply) : prev)
    setSelected(prev => prev && prev.box && prev.box.id === boxId ? { ...prev, box: { ...prev.box, ...patch } } : prev)
  }

  async function logEvent(b: Box, fromS: string, toS: string, reason: string | null) {
    await supabase.from('packed_unit_events').insert({ packed_unit_id: b.id, barcode: b.barcode, from_status: fromS, to_status: toS, reason, actor: userId })
  }

  async function doVoid() {
    const b = voidModal
    if (!b) return
    if (b.status === 'dispatched') { flash('Cannot void a dispatched barcode — dispatch is final.', 'error'); return }
    if (!voidReason.trim()) { flash('Give a reason for voiding', 'error'); return }
    setBusy(b.id)
    const now = new Date().toISOString()
    const { error } = await supabase.from('packed_units').update({ status: 'void', prev_status: b.status, voided_at: now, voided_by: userId, void_reason: voidReason.trim() }).eq('id', b.id)
    if (error) { flash('Error: ' + error.message, 'error'); setBusy(null); return }
    await logEvent(b, b.status, 'void', voidReason.trim())
    patchBox(b.id, { status: 'void', prev_status: b.status, voided_at: now, void_reason: voidReason.trim() })
    setEvents(prev => { const c = { ...prev }; delete c[b.id]; return c })
    flash(`${b.barcode} voided — removed from stock`)
    setVoidModal(null); setVoidReason(''); setBusy(null)
  }

  async function unVoid(b: Box) {
    setBusy(b.id)
    const back = b.prev_status || 'stocked'
    const { error } = await supabase.from('packed_units').update({ status: back, voided_at: null, voided_by: null, void_reason: null, prev_status: null }).eq('id', b.id)
    if (error) { flash('Error: ' + error.message, 'error'); setBusy(null); return }
    await logEvent(b, 'void', back, 'un-voided')
    patchBox(b.id, { status: back, void_reason: null, voided_at: null })
    setEvents(prev => { const c = { ...prev }; delete c[b.id]; return c })
    flash(`${b.barcode} restored`)
    setBusy(null)
  }

  async function markDispatchedInError() {
    const b = errorModal
    if (!b) return
    if (!errorReason.trim()) { flash('Give a reason', 'error'); return }
    setBusy(b.id)
    const now = new Date().toISOString()
    const { error } = await supabase.from('packed_units').update({ status: 'dispatched_in_error', prev_status: b.status, void_reason: errorReason.trim(), voided_at: now, voided_by: userId }).eq('id', b.id)
    if (error) { flash('Error: ' + error.message, 'error'); setBusy(null); return }
    await logEvent(b, b.status, 'dispatched_in_error', errorReason.trim())
    // Order-side reversal: the barcode was flagged dispatched in error → send the order back to Plan.
    const { data: linkedOrders } = await supabase.from('dispatch_orders').select('id, order_id').eq('scanned_barcode', b.barcode).eq('is_dispatched', true)
    let reversed = 0
    for (const o of (linkedOrders || [])) {
      const { error: revErr } = await supabase.from('dispatch_orders').update({
        is_dispatched: false, dispatched_at: null, scan_verified: false, scan_verified_at: null, scanned_barcode: null,
        plan_decision: 'undecided', scheduled_date: null, tracking_number: null, lr_number: null, tracking_status: null,
        dispatch_generated_at: null, dispatch_gen_status: null, dispatch_gen_error: null, updated_at: now,
      }).eq('id', o.id)
      if (!revErr) {
        reversed++
        try { await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: o.order_id, event_type: 'dispatch_error', title: `Un-dispatched — barcode ${b.barcode} marked dispatched-in-error · ${errorReason.trim()}`, note: null }) }) } catch { /* best-effort */ }
      }
    }
    patchBox(b.id, { status: 'dispatched_in_error' })
    setEvents(prev => { const c = { ...prev }; delete c[b.id]; return c })
    flash(reversed > 0 ? `${b.barcode} marked dispatched-in-error · ${reversed} order${reversed === 1 ? '' : 's'} back to Plan` : `${b.barcode} marked dispatched-in-error`)
    setErrorModal(null); setErrorReason(''); setBusy(null)
  }

  const idChips = (r: Rec) => {
    const f = r.frame
    const parts = f ? [f.shape, f.size, f.colour, f.mattress].filter(Boolean) : (r.box ? [r.box.sku] : [])
    return parts as string[]
  }
  const stepMeta = (r: Rec, key: StageKey): string => {
    if (key === 'packed') return r.box ? `→ ${r.box.barcode}` : ''
    if (key === 'stocked') return r.box?.column_code ? `Col ${r.box.column_code}` : ''
    if (key === 'dispatched') return r.box?.picked_courier || ''
    return ''
  }

  // Export exactly what's shown (current window / search, plus any stage filter), one row
  // per frame→box record with every stage timestamp. Dates as IST "YYYY-MM-DD HH:mm".
  const csvDate = (t: string | null) => t
    ? new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t)).replace(',', '')
    : ''
  const exportCsv = () => {
    if (!list.length) return
    const esc = (v: string | null | undefined) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const header = ['Frame barcode', 'Box barcode', 'Type', 'SKU', 'Shape', 'Size', 'Colour', 'Mattress', 'Current stage', 'Generated', 'Picked', 'Packed', 'In stock', 'Dispatched', 'Returned', 'Column', 'Courier', 'Note']
    const body = list.map(r => {
      const t = stageTimes(r), f = r.frame, b = r.box
      const note = b?.void_reason || b?.error_reason || f?.error_reason || ''
      return [
        f?.barcode || '', b?.barcode || '', f ? 'frame' : 'frameless box',
        b?.sku || '', f?.shape || '', f?.size || '', f?.colour || '', f?.mattress || '',
        badgeFor(currentStage(r)).label,
        csvDate(t.generated), csvDate(t.picked), csvDate(t.packed), csvDate(t.stocked), csvDate(t.dispatched), csvDate(t.returned),
        b?.column_code || '', b?.picked_courier || '', note,
      ].map(esc).join(',')
    })
    const csv = [header.join(','), ...body].join('\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const scope = searchRecs !== null ? 'search' : `${from}_to_${to}`
    a.href = url
    a.download = `lifecycle_${scope}${stageFilter ? '_' + stageFilter : ''}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  // Blocks of 400 SW serials, with how many are generated so far in each.
  const swBlocks = useMemo(() => {
    const maxSeq = swBoxes.reduce((mx, b) => Math.max(mx, b.seq || 0), 0)
    const n = Math.max(1, Math.ceil(maxSeq / SW_BLOCK))
    const arr: { no: number; lo: number; hi: number; count: number }[] = []
    for (let i = 1; i <= n; i++) {
      const lo = (i - 1) * SW_BLOCK + 1, hi = i * SW_BLOCK
      arr.push({ no: i, lo, hi, count: swBoxes.filter(b => (b.seq || 0) >= lo && (b.seq || 0) <= hi).length })
    }
    return arr
  }, [swBoxes])
  const swCode = (n: number) => 'SW-' + String(n).padStart(5, '0')

  // Build + print the linkage-check sheet for the selected block (full or exceptions).
  const printLinkageSheet = async () => {
    const blk = swBlocks.find(b => b.no === blockSel); if (!blk) return
    setSheetBusy(true)
    try {
      const boxes = swBoxes.filter(b => (b.seq || 0) >= blk.lo && (b.seq || 0) <= blk.hi).sort((a, b) => (a.seq || 0) - (b.seq || 0))
      const pieceIds = [...new Set(boxes.map(b => b.piece_id).filter((x): x is string => !!x))]
      const frames = await chunkIn<Piece>('pieces', 'id', pieceIds)
      const frameById = new Map(frames.map(f => [f.id, f]))
      const claim = new Map<string, number>()
      for (const b of swBoxes) if (b.piece_id) claim.set(b.piece_id, (claim.get(b.piece_id) || 0) + 1)
      type SRow = { seq: number; box: string; frame: string; detail: string; status: 'linked' | 'pending' | 'missing' | 'mismatch' | 'double' }
      const rows: SRow[] = boxes.map(b => {
        const f = b.piece_id ? frameById.get(b.piece_id) : undefined
        let status: SRow['status'] = 'linked', frame = '', detail = ''
        if (!b.piece_id) status = 'pending'
        else if (!f) { status = 'missing'; detail = 'linked frame not found' }
        else {
          frame = f.barcode; detail = [f.shape, f.size, f.colour, f.mattress].filter(Boolean).join(' · ')
          if ((claim.get(b.piece_id) || 0) > 1) { status = 'double'; detail = `frame linked to more than one box` }
          else if (f.packed_barcode && f.packed_barcode !== b.barcode) { status = 'mismatch'; detail = `frame says ${f.packed_barcode}` }
        }
        return { seq: b.seq || 0, box: b.barcode, frame, detail, status }
      })
      const linked = rows.filter(r => r.status === 'linked').length
      const pending = rows.filter(r => r.status === 'pending').length
      const problem = rows.length - linked - pending
      const show = sheetMode === 'exceptions' ? rows.filter(r => r.status !== 'linked') : rows
      const esc = (s: string) => (s || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as Record<string, string>)[c])
      const flag = (st: SRow['status']) => st === 'linked' ? '<span class="ck">&#10003;</span>'
        : st === 'pending' ? '<span class="pd">&#9679; not packed</span>'
        : st === 'missing' ? '<span class="xx">&#10007; no frame</span>'
        : st === 'mismatch' ? '<span class="xx">&#10007; mismatch</span>' : '<span class="xx">&#10007; dup frame</span>'
      const body = show.map(r => `<tr class="${r.status !== 'linked' ? 'ex' : ''}"><td>${r.seq}</td><td class="mono">${esc(r.box)}</td><td class="mono">${esc(r.frame) || '&mdash;'}</td><td>${esc(r.detail) || '&mdash;'}</td><td>${flag(r.status)}</td><td></td></tr>`).join('')
      const now = new Date().toLocaleString('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Linkage check — Block ${blk.no}</title><style>
*{box-sizing:border-box}body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1B1917;margin:24px;font-size:12px}
.head{display:flex;justify-content:space-between;border-bottom:2px solid #1B1917;padding-bottom:8px}
.brand{font-size:16px;font-weight:800}.brand small{display:block;font-size:10px;color:#6B655D;text-transform:uppercase;letter-spacing:.4px;font-weight:600;margin-top:2px}
.meta{text-align:right;font-size:10.5px;color:#6B655D;line-height:1.6}.meta b{color:#1B1917}
.sum{display:flex;gap:20px;margin:10px 0 12px;font-size:12px}.sum b{font-size:15px;display:block}
.ok b{color:#15803D}.pend b{color:#92400E}.bad b{color:#B91C1C}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #C9C4BC;padding:5px 7px;text-align:left;vertical-align:top}
th{background:#F4F3F1;font-size:9.5px;text-transform:uppercase;letter-spacing:.3px;color:#6B655D}
td.mono{font-family:ui-monospace,Menlo,monospace;font-weight:600}
.ck{color:#15803D;font-weight:800}.xx{color:#B91C1C;font-weight:800}.pd{color:#92400E;font-weight:700}
tr.ex td{background:#FBEDE4}
.note{font-size:10.5px;color:#B91C1C;margin:10px 0 2px;font-weight:600}
.sign{display:flex;gap:40px;margin-top:22px;font-size:10.5px;color:#6B655D}.sign .f{flex:1}.sign .ln{border-bottom:1px solid #1B1917;height:24px;margin-bottom:4px}
@media print{body{margin:0}}
</style></head><body>
<div class="head"><div class="brand">Honey Touch<small>SW Box &rarr; Frame Linkage Check</small></div>
<div class="meta">Block <b>${blk.no}</b> &nbsp; ${swCode(blk.lo)} &rarr; ${swCode(blk.hi)}<br>Generated so far: <b>${blk.count} / ${SW_BLOCK}</b><br>Printed <b>${now}</b> &middot; ${sheetMode === 'exceptions' ? 'exceptions only' : 'full block'}</div></div>
<div class="sum"><div class="ok"><b>${linked}</b>linked</div><div class="pend"><b>${pending}</b>not yet packed</div><div class="bad"><b>${problem}</b>problem</div></div>
<table><thead><tr><th style="width:28px">#</th><th>SW box</th><th>Frame</th><th>Frame detail</th><th style="width:72px">Linked</th><th>Remarks / explanation</th></tr></thead><tbody>${body || '<tr><td colspan="6" style="text-align:center;color:#6B655D">No rows</td></tr>'}</tbody></table>
<div class="note">Every &#10007; box needs a written explanation above, signed by the generating operator.</div>
<div class="sign"><div class="f"><div class="ln"></div>Checked by (name)</div><div class="f"><div class="ln"></div>Signature</div><div class="f" style="max-width:150px"><div class="ln"></div>Date</div></div>
</body></html>`
      const w = window.open('', '_blank', 'width=900,height=720')
      if (!w) { flash('Allow pop-ups to print the sheet', 'error'); return }
      w.document.write(html); w.document.close(); w.focus()
      setTimeout(() => w.print(), 400)
    } catch (e) { flash('Sheet failed: ' + (e as Error).message, 'error') }
    setSheetBusy(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 16 }}>
      {msg && (
        <div style={{ position: 'fixed' as const, bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 1000, padding: '10px 20px', borderRadius: 20, fontSize: 13, fontWeight: 700, boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
          background: msg.type === 'error' ? 'var(--critical-bg)' : 'var(--dispatched-bg)', color: msg.type === 'error' ? 'var(--critical)' : 'var(--dispatched)', border: `1px solid ${msg.type === 'error' ? '#fecaca' : '#bbf7d0'}` }}>{msg.text}</div>
      )}

      <div>
        <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', margin: 0 }}>Frame Lifecycle</h2>
        <p style={{ fontSize: 12, color: 'var(--text3)', margin: '4px 0 0' }}>Follow any frame from barcode generated → picked → packed → stocked → dispatched → returned, then on through inspection → repair / recoat → repacked. Tap a row to see every cycle. Browse is a cohort by generation date; search is global.</p>
      </div>

      {/* Linkage check sheet */}
      <div style={{ ...card, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>Linkage check</span>
        <select value={blockSel} onChange={e => setBlockSel(Number(e.target.value))}
          style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13 }}>
          {swBlocks.length === 0 && <option value={1}>No SW boxes yet</option>}
          {swBlocks.map(b => <option key={b.no} value={b.no}>Block {b.no} · {swCode(b.lo)}–{swCode(b.hi)} · {b.count}/{SW_BLOCK}</option>)}
        </select>
        <div style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
          {(['full', 'exceptions'] as const).map(mo => (
            <button key={mo} onClick={() => setSheetMode(mo)} style={{ padding: '7px 12px', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: sheetMode === mo ? 'var(--accent)' : 'var(--surface)', color: sheetMode === mo ? '#fff' : 'var(--text3)' }}>{mo === 'full' ? 'Full block' : 'Exceptions only'}</button>
          ))}
        </div>
        <button onClick={printLinkageSheet} disabled={sheetBusy || !swBlocks.length}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: (sheetBusy || !swBlocks.length) ? 'not-allowed' : 'pointer', opacity: (sheetBusy || !swBlocks.length) ? 0.5 : 1 }}>
          <Printer size={14} /> {sheetBusy ? 'Preparing…' : 'Print sheet'}
        </button>
        <span style={{ fontSize: 11.5, color: 'var(--text3)' }}>Print at every 400 boxes; unlinked rows need a signed explanation.</span>
      </div>

      {/* Date range */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' as const }}>
        {(['7d', '30d', '90d'] as const).map(p => (
          <button key={p} onClick={() => pickPreset(p)} style={chip(preset === p)}>{p === '7d' ? 'Last 7 days' : p === '30d' ? 'Last 30 days' : 'Last 90 days'}</button>
        ))}
        <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 4 }}>or</span>
        <DrumDatePicker value={from} onChange={v => { setFrom(v); setPreset('custom') }} placeholder="From" />
        <span style={{ fontSize: 12, color: 'var(--text3)' }}>→</span>
        <DrumDatePicker value={to} min={from} onChange={v => { setTo(v); setPreset('custom') }} placeholder="To" />
      </div>

      {/* Funnel */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
        {STAGES.map(st => {
          const n = counts[st.key] || 0
          const pct = counts.generated ? Math.round((n / counts.generated) * 100) : 0
          const on = stageFilter === st.key
          return (
            <button key={st.key} onClick={() => setStageFilter(on ? null : st.key)} style={{ ...stageTile, borderColor: on ? 'var(--accent)' : 'var(--border)', boxShadow: on ? '0 0 0 2px var(--accent-bg)' : 'none' }}>
              <div style={{ fontFamily: 'DM Mono', fontSize: 20, fontWeight: 500, color: 'var(--text)' }}>{n}</div>
              <div style={{ fontSize: 10, textTransform: 'uppercase' as const, letterSpacing: '.05em', color: 'var(--text3)' }}>{st.label}</div>
              <div style={{ height: 3, borderRadius: 2, marginTop: 7, background: 'var(--border)' }}><div style={{ height: '100%', borderRadius: 2, width: `${pct}%`, background: st.key === 'returned' ? 'var(--today)' : 'var(--accent)' }} /></div>
            </button>
          )
        })}
      </div>

      {/* Search */}
      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px' }}>
        <Search size={15} style={{ color: 'var(--text3)' }} />
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search any frame barcode or SW serial (all dates)…"
          style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', padding: '11px 0', fontSize: 14, color: 'var(--text)', fontFamily: 'DM Mono' }} />
        {searching && <span style={{ fontSize: 11, color: 'var(--text3)' }}>searching…</span>}
        {query && <button onClick={() => setQuery('')} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text3)', display: 'flex' }}><X size={15} /></button>}
      </div>

      {/* Selected detail */}
      {selected && (() => {
        const r = selected, t = stageTimes(r), stage = currentStage(r), bdg = badgeFor(stage)
        const headCode = r.frame?.barcode || r.box?.barcode || '—'
        return (
          <div style={{ ...card, padding: 18 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap' as const }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ fontFamily: 'DM Mono', fontWeight: 600, fontSize: 17, color: 'var(--text)' }}>{headCode}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const, marginTop: 6 }}>
                  {idChips(r).map((c, i) => <span key={i} style={{ fontSize: 11.5, color: 'var(--text2)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px' }}>{c}</span>)}
                  {!r.frame && r.box && <span style={{ fontSize: 11, color: 'var(--text3)' }}>· frameless box</span>}
                  {(r.frame?.cycle || 1) > 1 && <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)', background: 'var(--accent-bg)', borderRadius: 6, padding: '2px 8px' }}>Cycle {r.frame?.cycle}</span>}
                </div>
              </div>
              <div style={{ textAlign: 'right' as const }}>
                <div style={{ fontSize: 10, textTransform: 'uppercase' as const, letterSpacing: '.05em', color: 'var(--text3)' }}>Packed into box</div>
                <div style={{ fontFamily: 'DM Mono', fontWeight: 600, fontSize: 15, color: 'var(--accent)' }}>{r.box?.barcode || '— not yet packed'}</div>
                <div style={{ marginTop: 6 }}><StatusBadge stage={stage} /></div>
              </div>
            </div>

            {/* Stepper */}
            <div style={{ display: 'flex', marginTop: 18, overflowX: 'auto' as const, paddingBottom: 4 }}>
              {STAGES.map((st, i) => {
                const at = t[st.key], done = !!at, isRet = st.key === 'returned' && done
                const meta = done ? stepMeta(r, st.key) : ''
                return (
                  <div key={st.key} style={{ flex: 1, minWidth: 128, position: 'relative' as const, padding: '0 4px' }}>
                    {i < STAGES.length - 1 && <div style={{ position: 'absolute' as const, top: 13, left: '50%', width: '100%', height: 2, background: done ? 'var(--accent)' : 'var(--border)', zIndex: 0 }} />}
                    <div style={{ width: 26, height: 26, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 700, position: 'relative' as const, zIndex: 1,
                      background: done ? (isRet ? 'var(--today)' : 'var(--accent)') : 'var(--surface)', border: `2px solid ${done ? (isRet ? 'var(--today)' : 'var(--accent)') : 'var(--border)'}`, color: done ? '#fff' : 'var(--text3)' }}>{done ? '✓' : ''}</div>
                    <div style={{ fontSize: 12, fontWeight: done ? 600 : 500, color: done ? 'var(--text)' : 'var(--text3)', marginTop: 9 }}>{st.label}</div>
                    <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'DM Mono', marginTop: 2 }}>{fmt(at) || '—'}</div>
                    {meta && <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 3 }}>{meta}</div>}
                  </div>
                )
              })}
            </div>

            {(r.box?.void_reason || r.box?.error_reason || r.frame?.error_reason) && (
              <div style={{ fontSize: 11, color: 'var(--critical)', marginTop: 10 }}>{r.box?.void_reason ? `Void: ${r.box.void_reason}` : r.box?.error_reason ? `Error: ${r.box.error_reason}` : `Frame error: ${r.frame?.error_reason}`}</div>
            )}

            {/* After return — inspection → repair / recoat → repacked / scrapped */}
            {(after[r.key]?.returns || []).map(rt => {
              const scrapped = rt.treatment_state === 'scrapped'
              const closed = !!rt.closed_untracked_at
              const midLabel = rt.treatment_state === 'routed_raw' ? 'Recoated' : rt.damage_type === 'sellable' ? 'No repair needed' : 'Repaired'
              const midAt = rt.treatment_state === 'routed_raw' ? rt.recoated_at : (rt.repaired_at || rt.recoated_at)
              const midDone = !!midAt || (rt.damage_type === 'sellable' && !!rt.inspected_at)
              const steps: { label: string; at: string | null; done: boolean; meta: string; warn?: boolean }[] = [
                { label: 'Received back', at: rt.warehouse_received_at, done: !!rt.warehouse_received_at, meta: rt.order_id ? `order ${rt.order_id}` : '' },
                { label: 'Inspected', at: rt.inspected_at, done: !!rt.inspected_at, meta: DAMAGE[rt.damage_type || ''] || '' },
                ...(scrapped ? [] : [{ label: midLabel, at: midAt, done: midDone, meta: rt.recoat_tag ? `tag ${rt.recoat_tag}` : '' }]),
                scrapped ? { label: 'Scrapped', at: rt.inspected_at, done: true, meta: '', warn: true }
                  : closed ? { label: 'Closed · not tracked', at: rt.closed_untracked_at, done: true, meta: 'repaired and sold before tracking began', warn: true }
                  : { label: 'Repacked', at: rt.repacked_at, done: !!rt.repacked_at, meta: rt.repacked_barcode ? `→ ${rt.repacked_barcode}` : '' },
              ]
              return (
                <div key={rt.id} style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 10 }}>
                    After return{rt.frame_barcode ? ` · frame ${rt.frame_barcode}` : rt.reserved_barcode ? ` · no frame number (reserved ${rt.reserved_barcode})` : ' · no frame number'}
                  </div>
                  <div style={{ display: 'flex', overflowX: 'auto' as const, paddingBottom: 4 }}>
                    {steps.map((sp, i) => {
                      const col = sp.warn ? 'var(--text3)' : 'var(--today)'
                      return (
                        <div key={i} style={{ flex: 1, minWidth: 128, position: 'relative' as const, padding: '0 4px' }}>
                          {i < steps.length - 1 && <div style={{ position: 'absolute' as const, top: 13, left: '50%', width: '100%', height: 2, background: sp.done ? 'var(--today)' : 'var(--border)', zIndex: 0 }} />}
                          <div style={{ width: 26, height: 26, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 700, position: 'relative' as const, zIndex: 1,
                            background: sp.done ? col : 'var(--surface)', border: `2px solid ${sp.done ? col : 'var(--border)'}`, color: sp.done ? '#fff' : 'var(--text3)' }}>{sp.done ? '✓' : ''}</div>
                          <div style={{ fontSize: 12, fontWeight: sp.done ? 600 : 500, color: sp.done ? 'var(--text)' : 'var(--text3)', marginTop: 9 }}>{sp.label}</div>
                          <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'DM Mono', marginTop: 2 }}>{fmt(sp.at) || '—'}</div>
                          {sp.meta && <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 3 }}>{sp.meta}</div>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}

            {/* Earlier boxes this frame was packed into (previous cycles) */}
            {(after[r.key]?.otherBoxes || []).length > 0 && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 6 }}>Other boxes for this frame</div>
                {after[r.key].otherBoxes.map(b => (
                  <div key={b.id} style={{ fontSize: 11.5, color: 'var(--text2)', display: 'flex', gap: 8 }}>
                    <span style={{ fontFamily: 'DM Mono', fontWeight: 600 }}>{b.barcode}</span>
                    <span>{b.status}</span>
                    <span style={{ color: 'var(--text3)' }}>packed {fmt(b.packed_at) || '—'}{b.dispatched_at ? ` · dispatched ${fmt(b.dispatched_at)}` : ''}{(b.returned_at || b.rto_at) ? ` · returned ${fmt(b.returned_at || b.rto_at)}` : ''}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Frame cycle history */}
            {(after[r.key]?.frameEvents || []).length > 0 && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 6 }}><History size={12} /> Frame history</div>
                {after[r.key].frameEvents.map(ev => (
                  <div key={ev.id} style={{ fontSize: 11, color: 'var(--text2)', display: 'flex', gap: 8 }}>
                    <span style={{ fontFamily: 'DM Mono', color: 'var(--text3)' }}>{fmt(ev.created_at)}</span>
                    <span>cycle {ev.cycle} · <b>{EVENT_LABEL[ev.event] || ev.event}</b>{ev.tag_no ? ` · tag ${ev.tag_no}` : ''}{ev.note ? ` · ${ev.note}` : ''}{ev.actor ? ` · ${ev.actor}` : ''}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Event log */}
            {r.box && events[r.box.id] && events[r.box.id].length > 0 && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 6 }}><History size={12} /> Box history</div>
                {events[r.box.id].map(ev => (
                  <div key={ev.id} style={{ fontSize: 11, color: 'var(--text2)', display: 'flex', gap: 8 }}>
                    <span style={{ fontFamily: 'DM Mono', color: 'var(--text3)' }}>{fmt(ev.created_at)}</span>
                    <span>{ev.from_status ? `${ev.from_status} → ` : ''}<b>{ev.to_status}</b>{ev.reason ? ` · ${ev.reason}` : ''}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Admin actions (box-level) */}
            {r.box && (
              <div style={{ marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap' as const, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                {r.box.status === 'void' ? (
                  <button disabled={busy === r.box.id} onClick={() => unVoid(r.box!)} style={actionBtn('var(--accent)')}><RotateCcw size={12} /> Un-void</button>
                ) : r.box.status === 'dispatched' ? (
                  isOwner && <button disabled={busy === r.box.id} onClick={() => setErrorModal(r.box)} style={actionBtn('var(--today)')}><AlertTriangle size={12} /> Dispatched in error</button>
                ) : (r.box.status === 'dispatched_in_error' || r.box.status === 'order_deleted' || r.box.status === 'returned_closed') ? (
                  <span style={{ fontSize: 11, color: 'var(--text3)' }}>closed</span>
                ) : (
                  <button disabled={busy === r.box.id} onClick={() => { setVoidModal(r.box); setVoidReason('') }} style={actionBtn('var(--critical)')}><Ban size={12} /> Void box</button>
                )}
              </div>
            )}
          </div>
        )
      })()}

      {/* List */}
      {loading ? (
        <div style={{ ...card, padding: 48, textAlign: 'center' as const, color: 'var(--text3)' }}>Loading…</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11, color: 'var(--text3)', padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>
            <span>{searchRecs !== null ? `Search · ${list.length} match${list.length === 1 ? '' : 'es'}` : `Showing ${list.length}${list.length === 500 ? '+' : ''} frame${list.length === 1 ? '' : 's'}`}{stageFilter ? ` · reached ${badgeFor(stageFilter).label}` : ''}</span>
            <button onClick={exportCsv} disabled={!list.length} title="Download the rows shown as CSV"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: list.length ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontWeight: 700, cursor: list.length ? 'pointer' : 'default', opacity: list.length ? 1 : 0.5 }}>
              <Download size={12} /> Export CSV
            </button>
          </div>
          <div style={{ maxHeight: 560, overflowY: 'auto' as const }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13 }}>
              <tbody>
                {list.map(r => {
                  const stage = currentStage(r)
                  return (
                    <Fragment key={r.key}>
                      <tr onClick={() => selectRec(r)} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer', background: selected?.key === r.key ? 'var(--bg2)' : undefined }}>
                        <td style={{ padding: '9px 12px' }}>
                          <div style={{ fontFamily: 'DM Mono', fontWeight: 700, color: 'var(--text)' }}>{r.frame?.barcode || r.box?.barcode}</div>
                          <div style={{ fontSize: 11, color: 'var(--text3)' }}>{r.frame ? [r.frame.shape, r.frame.size, r.frame.colour, r.frame.mattress].filter(Boolean).join(' · ') : (r.box?.sku || '')}{!r.frame && r.box ? ' · frameless box' : ''}</div>
                        </td>
                        <td style={{ padding: '9px 12px', whiteSpace: 'nowrap' as const }}><span style={{ fontFamily: 'DM Mono', fontSize: 12, color: 'var(--text2)' }}>{r.frame && r.box ? r.box.barcode : '—'}</span></td>
                        <td style={{ padding: '9px 12px', textAlign: 'right' as const, width: 1 }}><StatusBadge stage={stage} /></td>
                      </tr>
                    </Fragment>
                  )
                })}
                {list.length === 0 && <tr><td colSpan={3} style={{ padding: 32, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}><Activity size={18} style={{ opacity: .4, display: 'block', margin: '0 auto 8px' }} />{searchRecs !== null ? 'No barcode matches.' : 'Nothing in this window.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Void modal */}
      {voidModal && (
        <div onClick={() => setVoidModal(null)} style={modalWrap}>
          <div onClick={e => e.stopPropagation()} style={{ ...card, padding: 20, maxWidth: 440, width: '100%', display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Void {voidModal.barcode}?</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.5 }}>Voiding removes this box from inventory permanently — it stops counting as stock and can&apos;t be dispatched. The record is kept with your reason, and an owner can un-void it.</div>
            <input value={voidReason} onChange={e => setVoidReason(e.target.value)} autoFocus placeholder="Reason (required)" style={modalInput} />
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setVoidModal(null)} style={{ padding: '8px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
              <button onClick={doVoid} disabled={busy === voidModal.id} style={{ padding: '8px 16px', borderRadius: 7, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Void box</button>
            </div>
          </div>
        </div>
      )}

      {/* Dispatched-in-error modal */}
      {errorModal && (
        <div onClick={() => setErrorModal(null)} style={modalWrap}>
          <div onClick={e => e.stopPropagation()} style={{ ...card, padding: 20, maxWidth: 440, width: '100%', display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>Mark {errorModal.barcode} dispatched-in-error?</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.5 }}>Use ONLY when a barcode was flagged dispatched but never physically shipped. It closes the box to a distinct terminal state and sends any linked order back to Plan. Dispatch is otherwise final.</div>
            <input value={errorReason} onChange={e => setErrorReason(e.target.value)} autoFocus placeholder="Reason (required)" style={modalInput} />
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setErrorModal(null)} style={{ padding: '8px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
              <button onClick={markDispatchedInError} disabled={busy === errorModal.id} style={{ padding: '8px 16px', borderRadius: 7, border: 'none', background: 'var(--today)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Mark in error</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function StatusBadge({ stage }: { stage: string }) {
  const m = badgeFor(stage)
  return <span style={{ fontSize: 10, fontFamily: 'DM Mono', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em', color: m.c, background: m.bg, padding: '2px 7px', borderRadius: 4, whiteSpace: 'nowrap' as const }}>{m.label}</span>
}
function chip(active: boolean) {
  return { padding: '5px 11px', borderRadius: 16, border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`, background: active ? 'var(--accent)' : 'var(--surface)', color: active ? '#fff' : 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' as const } as const
}
const stageTile: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 11, padding: '11px 12px', cursor: 'pointer', textAlign: 'left' as const }
function actionBtn(color: string) {
  return { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 6, border: `1px solid ${color}`, background: 'var(--surface)', color, fontSize: 11, fontWeight: 600, cursor: 'pointer' } as const
}
const modalWrap: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }
const modalInput: React.CSSProperties = { width: '100%', padding: '10px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, outline: 'none', boxSizing: 'border-box' }
