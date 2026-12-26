'use client'
import { useState, useMemo, useEffect, useCallback, Fragment, type ReactNode } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { format } from 'date-fns'
import { Spinner, EmptyState, ColourDot, Th } from './warehouse-ui'
import { useSort, useDayGroups } from './warehouse-hooks'
import FramePicker, { type FrameItem } from './FramePicker'
import LineItemList, { getItemErrors } from './LineItemList'
import { shareLabelsPDF, type LabelPiece } from './labelGenerator'
import DoneOnPicker, { todayYmd, doneOnTimestamp, enteredLate } from './DoneOnPicker'
import { type CycleFrame, frameLabel, lookupFrame, markRecoated, openReturnForFrame } from '@/lib/frameCycle'

// A returned frame going through the oven again. The metal tag travels with it on the trolley
// so the SAME frame number can be pasted back on afterwards.
interface RecoatRow { frame: CycleFrame; tag: string; returnId: string | null; orderId: string | null }

const TABS = ['entry', 'log'] as const
const COL_COUNT = 6

interface CoatingItem {
  id?: string; shape: string; size: string | null; mattress: string | null
  colour: string; pieces: number; trolley_id: string; trolley_label: string | null
  created_at: string; [k: string]: unknown
}

const sectionTitle = { fontSize: 13, fontWeight: 600, color: 'var(--text2)', marginBottom: 8 }
const inputField = { width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14, boxSizing: 'border-box' as const }

export default function CoatingTab({ userId }: { userId: string }) {
  const supabase = useMemo(() => createClient(), [])
  const [tab, setTab] = useState<'entry' | 'log'>('entry')
  const [lineItems, setLineItems] = useState<FrameItem[]>([])
  const [label, setLabel] = useState('')
  const [temp, setTemp] = useState('')
  const [duration, setDuration] = useState('')
  const [notes, setNotes] = useState('')
  // Day the trolley actually went through the oven (up to 15 days back); the real entry time goes to entered_at.
  const [doneOn, setDoneOn] = useState(todayYmd())
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState<{ msg: string; type: string } | null>(null)
  const [invalidIndices, setInvalidIndices] = useState<number[]>([])
  const [viewMode, setViewMode] = useState<'all' | 'day'>('all')
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({})
  const [lastLabels, setLastLabels] = useState<LabelPiece[] | null>(null)
  const [reprintingId, setReprintingId] = useState<string | null>(null)

  const [trolleys, setTrolleys] = useState<Array<{ id: string; label: string | null; created_at: string; coating_items: CoatingItem[] }>>([])
  const [isFetching, setIsFetching] = useState(false)

  // Coating orders — generation must be tied to an open trolley order.
  const [orders, setOrders] = useState<Array<{ id: string; order_date: string; trolley_no: string; ordered: number }>>([])
  const [orderId, setOrderId] = useState('')
  const loadOrders = useCallback(async () => {
    const { data } = await supabase.from('coating_orders')
      .select('id, order_date, trolley_no, coating_order_items(qty_ordered)').neq('status', 'closed')
      .order('order_date', { ascending: false }).order('created_at', { ascending: false })
    setOrders(((data as Array<{ id: string; order_date: string; trolley_no: string; coating_order_items: { qty_ordered: number }[] }>) || [])
      .map(o => ({ id: o.id, order_date: o.order_date, trolley_no: o.trolley_no, ordered: (o.coating_order_items || []).reduce((s, x) => s + (x.qty_ordered || 0), 0) })))
  }, [supabase])
  useEffect(() => { if (tab === 'entry') void loadOrders() }, [tab, loadOrders])
  const fmtOrderDate = (s: string) => s ? new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'

  const loadTrolleys = useCallback(async () => {
    setIsFetching(true)
    const data = await fetchAllRows((from, to) =>
      supabase.from('coating_trolleys').select('*, coating_items(*)').neq('status', 'deleted').order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    setTrolleys((data as typeof trolleys) || [])
    setIsFetching(false)
  }, [supabase])

  useEffect(() => { if (tab === 'log') void loadTrolleys() }, [tab, loadTrolleys])

  const flatItems: CoatingItem[] = useMemo(() => trolleys.flatMap(t =>
    (t.coating_items || []).map(i => ({ ...i, trolley_id: t.id, trolley_label: t.label, created_at: t.created_at, entered_at: (t as { entered_at?: string }).entered_at }))
  ), [trolleys])

  const { sorted, sortKey, sortDir, toggleSort } = useSort(flatItems, 'created_at', 'desc')
  const dayGroups = useDayGroups(sorted)

  function toggleDay(dateKey: string) { setCollapsedDays(prev => ({ ...prev, [dateKey]: !prev[dateKey] })) }
  const allCollapsed = () => dayGroups.every(g => collapsedDays[g.dateKey])
  function toggleAllDays() {
    if (allCollapsed()) setCollapsedDays({})
    else { const all: Record<string, boolean> = {}; dayGroups.forEach(g => { all[g.dateKey] = true }); setCollapsedDays(all) }
  }

  function showToast(msg: string, type = 'success') { setToast({ msg, type }); setTimeout(() => setToast(null), 3000) }

  // ── Daily coating headcount — entered on the Coating Orders tab; shown read-only here per day ──
  const [headcounts, setHeadcounts] = useState<Record<string, { total: number; coaters: number; helpers: number; chem: number }>>({})  // keyed by 'dd MMM yyyy'
  useEffect(() => {
    supabase.from('coating_headcount').select('work_date, headcount, coaters, helpers, chemical_applicators').then(({ data }) => {
      const m: Record<string, { total: number; coaters: number; helpers: number; chem: number }> = {}
      for (const r of (data || []) as { work_date: string; headcount: number; coaters: number | null; helpers: number | null; chemical_applicators: number | null }[]) {
        m[format(new Date(r.work_date + 'T00:00:00'), 'dd MMM yyyy')] = { total: r.headcount, coaters: r.coaters || 0, helpers: r.helpers || 0, chem: r.chemical_applicators || 0 }
      }
      setHeadcounts(m)
    })
  }, [supabase])
  const renderDayHeadcount = (dateKey: string, total: number): ReactNode => {
    const hc = headcounts[dateKey]
    if (!hc || hc.total <= 0) return null
    const split = hc.coaters + hc.helpers + hc.chem > 0
    return (
      <span title={split ? `${hc.coaters} coater · ${hc.helpers} helper · ${hc.chem} chemical applicator` : 'People in coating this day'}
        style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)', whiteSpace: 'nowrap' }}>
        👥 {hc.total}{split ? <span style={{ color: 'var(--text3)', fontWeight: 400 }}> ({hc.coaters}C · {hc.helpers}H · {hc.chem}CA)</span> : null} · <b style={{ color: 'var(--accent)' }}>{(total / hc.total).toFixed(1)}</b>/person
      </span>
    )
  }

  // ── Recoat frames (returned + repaired frames going back through the oven) ──
  const [recoatRows, setRecoatRows] = useState<RecoatRow[]>([])
  const [rcFrame, setRcFrame] = useState('')
  const [rcTag, setRcTag] = useState('')
  const [rcBusy, setRcBusy] = useState(false)
  const [lastTagSheet, setLastTagSheet] = useState<{ trolley: string; rows: RecoatRow[] } | null>(null)
  async function addRecoat() {
    const code = rcFrame.trim(), tag = rcTag.trim()
    if (!code) { showToast('Scan the frame barcode', 'error'); return }
    if (!tag) { showToast('Type the metal tag number', 'error'); return }
    if (recoatRows.some(r => r.tag.toLowerCase() === tag.toLowerCase())) { showToast(`Tag ${tag} is already on this trolley`, 'error'); return }
    setRcBusy(true)
    try {
      const f = await lookupFrame(supabase, code)
      if (!f) { showToast(`${code} is not a frame barcode in the system`, 'error'); return }
      if (recoatRows.some(r => r.frame.id === f.id)) { showToast(`${f.barcode} is already on this trolley`, 'error'); return }
      if (f.status === 'coated') { showToast(`${f.barcode} is already in coated stock`, 'error'); return }
      if (f.status === 'scrapped') { showToast(`${f.barcode} was scrapped`, 'error'); return }
      const ret = await openReturnForFrame(supabase, f.id)
      setRecoatRows(p => [...p, { frame: f, tag, returnId: ret?.id ?? null, orderId: ret?.order_id ?? null }])
      setRcFrame(''); setRcTag('')
    } finally { setRcBusy(false) }
  }
  function printTagSheet(sheet: { trolley: string; rows: RecoatRow[] }) {
    const esc = (v: string) => v.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as Record<string, string>)[c])
    const body = sheet.rows.map((r, i) => `<tr><td>${i + 1}</td><td class="big">${esc(r.tag)}</td><td class="big mono">${esc(r.frame.barcode)}</td><td>${esc(frameLabel(r.frame))}</td><td></td></tr>`).join('')
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Recoat tag sheet</title><style>
*{box-sizing:border-box}body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1B1917;margin:24px;font-size:12px}
h1{font-size:16px;margin:0 0 2px}.sub{font-size:11px;color:#6B655D;margin-bottom:12px}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #C9C4BC;padding:7px 9px;text-align:left}
th{background:#F4F3F1;font-size:9.5px;text-transform:uppercase;letter-spacing:.3px;color:#6B655D}
td.big{font-size:15px;font-weight:700}td.mono{font-family:ui-monospace,Menlo,monospace}
@media print{body{margin:0}}</style></head><body>
<h1>Recoat tag sheet${sheet.trolley ? ' — ' + esc(sheet.trolley) : ''}</h1>
<div class="sub">${format(new Date(), 'dd MMM yyyy, hh:mm aa')} · After the oven, paste the frame sticker that matches each metal tag, then return the tag.</div>
<table><thead><tr><th style="width:28px">#</th><th style="width:110px">Metal tag</th><th style="width:150px">Frame barcode</th><th>Frame</th><th style="width:90px">Sticker pasted ✓</th></tr></thead><tbody>${body}</tbody></table>
</body></html>`
    const w = window.open('', '_blank', 'width=820,height=700')
    if (!w) { showToast('Allow pop-ups to print the tag sheet', 'error'); return }
    w.document.write(html); w.document.close(); w.focus()
    setTimeout(() => w.print(), 400)
  }

  // Scan a mis-coated piece to flag it as error (only while still 'coated').
  const [errScan, setErrScan] = useState('')
  const [errMarking, setErrMarking] = useState(false)
  async function markErrorByScan() {
    const code = errScan.trim()
    if (!code) return
    setErrMarking(true)
    try {
      const { data: piece } = await supabase.from('pieces').select('id, barcode, status').eq('barcode', code).maybeSingle()
      if (!piece) { showToast(`${code} not found`, 'error'); return }
      if (piece.status !== 'coated') { showToast(`${code} is "${piece.status}" — only coated can be flagged`, 'error'); return }
      const { data, error } = await supabase.from('pieces')
        .update({ status: 'error', error_at: new Date().toISOString(), error_reason: 'Scanned at Coating' })
        .eq('id', piece.id).eq('status', 'coated').select()
      if (error || !data || data.length === 0) { showToast(`Couldn't flag ${code}`, 'error'); return }
      showToast(`${code} marked error — removed from coated stock`)
      setErrScan('')
    } finally { setErrMarking(false) }
  }

  // Export the Day View (all days currently loaded) to a CSV, mirroring the
  // day → trolley grouping shown on screen. One row per coating frame.
  function handleExportDay() {
    if (!sorted.length) { showToast('Nothing to export', 'error'); return }
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const header = ['Date', 'Trolley #', 'Trolley Label', 'Shape', 'Size', 'Mattress', 'Colour', 'Pieces']
    const lines: string[] = [header.join(',')]
    dayGroups.forEach(group => {
      // Number trolleys within each day in order of first appearance (matches the view).
      const trolleyNo: Record<string, number> = {}
      let next = 0
      ;(group.items as CoatingItem[]).forEach(it => {
        const tid = it.trolley_id || '—'
        if (!(tid in trolleyNo)) trolleyNo[tid] = ++next
      })
      ;(group.items as CoatingItem[]).forEach(it => {
        const tid = it.trolley_id || '—'
        lines.push([
          esc(format(new Date(it.created_at), 'dd MMM yy')),
          esc(trolleyNo[tid]),
          esc(it.trolley_label || ''),
          esc(it.shape),
          esc(it.size || ''),
          esc(it.mattress || ''),
          esc(it.colour),
          esc(it.pieces),
        ].join(','))
      })
    })
    const csv = '﻿' + lines.join('\r\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `coating-log-${format(new Date(), 'ddMMM-HHmm')}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    showToast(`Exported ${sorted.length} row(s)`)
  }

  async function handleShareLabels() {
    if (!lastLabels || !lastLabels.length) return
    try {
      const result = await shareLabelsPDF(lastLabels, `coating-labels-${format(new Date(), 'ddMMM-HHmm')}.pdf`)
      if (result === 'downloaded') showToast('Labels PDF downloaded')
      else if (result === 'shared') showToast('Labels shared ✓')
    } catch (e) { showToast('Label error: ' + (e as Error).message, 'error') }
  }

  async function handleReprint(trolleyId: string) {
    setReprintingId(trolleyId)
    try {
      const { data: pieces, error } = await supabase
        .from('pieces').select('barcode, shape, size, colour, mattress')
        .eq('coating_trolley_id', trolleyId).order('barcode')
      if (error) throw error
      if (!pieces || !pieces.length) { showToast('No barcoded pieces for this trolley', 'error'); return }
      const result = await shareLabelsPDF(pieces as LabelPiece[], 'coating-labels-reprint.pdf')
      if (result === 'downloaded') showToast(`${pieces.length} label(s) downloaded`)
      else if (result === 'shared') showToast(`${pieces.length} label(s) shared ✓`)
    } catch (e) { showToast('Reprint error: ' + (e as Error).message, 'error') }
    setReprintingId(null)
  }

  async function handleSubmit() {
    if (!lineItems.length && !recoatRows.length) { showToast('Add at least one frame', 'error'); return }
    if (lineItems.length && !orderId) { showToast('Pick the trolley order you are coating for first', 'error'); return }
    const invalid = lineItems.map((item, i) => getItemErrors(item, { requireColour: true }).length > 0 ? i : -1).filter(i => i >= 0)
    if (invalid.length) { setInvalidIndices(invalid); showToast('Some frames are missing required fields', 'error'); return }
    setInvalidIndices([])
    setSubmitting(true)
    const at = doneOnTimestamp(doneOn)
    try {
      const { data: trolley, error } = await supabase.from('coating_trolleys')
        .insert({ label: label || null, temp_celsius: temp || null, duration_min: duration || null, notes: notes || null, created_by: userId, coating_order_id: orderId || null, created_at: at })
        .select().single()
      if (error) throw error

      if (lineItems.length) {
        const { error: itemsError } = await supabase.from('coating_items').insert(
          lineItems.map(l => ({ trolley_id: trolley.id, category: l.category, shape: l.shape, size: l.size || null, mattress: l.mattress || null, colour: l.colour, pieces: l.pieces, product_id: l.product_id || null, part_id: l.part_id || null, created_at: at }))
        )
        if (itemsError) throw itemsError
      }

      // Piece-level barcode tracking (dual-write). Skip parts.
      const pieceRows: Array<Record<string, unknown>> = []
      for (const l of lineItems) {
        if (l.part_id) continue
        const qty = Number(l.pieces) || 0
        for (let n = 0; n < qty; n++) {
          pieceRows.push({
            product_id: l.product_id || null, category: l.category || null, shape: l.shape || null,
            size: l.size || null, colour: l.colour || null, mattress: l.mattress || null,
            status: 'coated', coating_trolley_id: trolley.id, created_by: userId, created_at: at, coated_at: at,
          })
        }
      }

      let createdPieces: LabelPiece[] = []
      if (pieceRows.length) {
        const { data: pieces, error: piecesError } = await supabase.from('pieces').insert(pieceRows).select('barcode, shape, size, colour, mattress')
        if (piecesError) throw piecesError
        createdPieces = (pieces as LabelPiece[]) || []
      }

      // Recoat frames — the SAME frame goes back to coated stock as its next cycle.
      if (recoatRows.length) {
        const { data: { user } } = await supabase.auth.getUser()
        const actor = user?.email ?? null
        const now = at
        for (const r of recoatRows) {
          await markRecoated(supabase, r.frame, { trolleyId: trolley.id, tag: r.tag, returnId: r.returnId, actor, at })
          if (r.returnId) {
            await supabase.from('returns').update({ recoated_at: now, recoat_trolley_id: trolley.id, recoat_tag: r.tag, updated_at: now }).eq('id', r.returnId)
          }
        }
        setLastTagSheet({ trolley: label, rows: recoatRows })
      } else setLastTagSheet(null)
      const recoatLabels: LabelPiece[] = recoatRows.map(r => ({ barcode: r.frame.barcode, shape: r.frame.shape, size: r.frame.size, colour: r.frame.colour, mattress: r.frame.mattress }))
      const allLabels = [...createdPieces, ...recoatLabels]

      // NOTE: photo upload stubbed for now (PhotoUploader not yet ported).
      showToast(`Trolley saved ✓ ${allLabels.length} label(s) ready${recoatRows.length ? ` · ${recoatRows.length} recoat` : ''}`)
      setLastLabels(allLabels.length ? allLabels : null)
      setRecoatRows([])
      setLineItems([]); setLabel(''); setTemp(''); setDuration(''); setNotes(''); setOrderId(''); setDoneOn(todayYmd())
      void loadTrolleys(); void loadOrders()
    } catch (e) { showToast('Error: ' + (e as Error).message, 'error') }
    setSubmitting(false)
  }

  const tableHead = (
    <thead style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
      <tr>
        <Th label="Date" sortKey="created_at" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} />
        <Th label="Shape" sortKey="shape" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} />
        <Th label="Size" sortKey="size" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} />
        <Th label="Mattress" sortKey="mattress" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} />
        <Th label="Colour" sortKey="colour" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} />
        <Th label="Pcs" sortKey="pieces" currentKey={sortKey} currentDir={sortDir} onSort={toggleSort} align="right" />
      </tr>
    </thead>
  )

  function renderRow(item: CoatingItem, i: number) {
    return (
      <tr key={item.id || i} style={{ borderTop: '1px solid var(--border)' }}>
        <td style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text3)', whiteSpace: 'nowrap' }}>
          <div>{format(new Date(item.created_at), 'dd MMM yy')}</div>
          {enteredLate(item.created_at, (item as { entered_at?: string }).entered_at) && <div style={{ fontSize: 10.5, color: 'var(--today)', fontWeight: 600 }} title="Keyed in on a later day">entered {format(new Date((item as { entered_at?: string }).entered_at as string), 'dd MMM')}</div>}
          <button onClick={() => handleReprint(item.trolley_id)} disabled={reprintingId === item.trolley_id}
            style={{ color: 'var(--accent)', fontSize: 12, fontWeight: 700, background: 'none', border: 'none', cursor: 'pointer', marginTop: 2, opacity: reprintingId === item.trolley_id ? 0.4 : 1 }}
            title="Reprint labels">{reprintingId === item.trolley_id ? '…' : '🏷️'}</button>
        </td>
        <td style={{ padding: '8px 12px', fontWeight: 600, color: 'var(--text)' }}>{item.shape}</td>
        <td style={{ padding: '8px 12px', color: 'var(--text3)' }}>{item.size || '—'}</td>
        <td style={{ padding: '8px 12px', color: 'var(--text3)', fontSize: 12 }}>{item.mattress || '—'}</td>
        <td style={{ padding: '8px 12px', color: 'var(--text2)' }}><ColourDot colour={item.colour} />{item.colour}</td>
        <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 800, color: 'var(--accent)' }}>{item.pieces}</td>
      </tr>
    )
  }

  const totalPcs = sorted.reduce((s, i) => s + (i.pieces || 0), 0)

  return (
    <div>
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 50,
          padding: '12px 20px', borderRadius: 999, fontSize: 13, fontWeight: 700, boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
          background: toast.type === 'error' ? 'var(--critical-bg)' : 'var(--dispatched-bg)',
          color: toast.type === 'error' ? 'var(--critical)' : 'var(--dispatched)', border: '1px solid var(--border)',
        }}>{toast.msg}</div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
        {TABS.map(t => (
          <button key={t} onClick={() => setTab(t)}
            style={{
              padding: '8px 16px', borderRadius: 10, fontSize: 13, fontWeight: 700, textTransform: 'capitalize', cursor: 'pointer',
              border: tab === t ? 'none' : '1px solid var(--border)',
              background: tab === t ? 'var(--accent)' : 'var(--surface)', color: tab === t ? '#fff' : 'var(--text3)',
            }}>{t}</button>
        ))}
      </div>

      {tab === 'entry' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          <div style={{ background: 'var(--accent)', color: '#fff', borderRadius: 10, padding: '12px 16px', fontSize: 13, fontWeight: 700 }}>
            {format(new Date(), 'EEE, dd MMM yyyy • hh:mm:ss aa')}
          </div>

          <div>
            <div style={sectionTitle}>Trolley order <span style={{ color: 'var(--critical)' }}>*</span> <span style={{ color: 'var(--text3)', fontSize: 12, fontWeight: 400 }}>(not needed for a recoat-only trolley)</span></div>
            <select value={orderId} onChange={e => setOrderId(e.target.value)} style={inputField}>
              <option value="">Select the trolley order you&rsquo;re coating for…</option>
              {orders.map(o => <option key={o.id} value={o.id}>Trolley {o.trolley_no} · {fmtOrderDate(o.order_date)} · {o.ordered} pcs ordered</option>)}
            </select>
            {!orders.length && <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 6 }}>No open coating orders — create one in the Coating Orders tab first.</div>}
          </div>

          <div>
            <div style={sectionTitle}>Frames in this Trolley</div>
            <LineItemList items={lineItems} onRemove={i => { setLineItems(p => p.filter((_, idx) => idx !== i)); setInvalidIndices([]) }} invalidIndices={invalidIndices} />
          </div>

          <div style={{ background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', padding: 16 }}>
            <div style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 13, marginBottom: 12 }}>+ Add Frame</div>
            <FramePicker mode="coating" showColour onAdd={item => setLineItems(p => [...p, item])} />
          </div>

          {/* Recoat frames — returned + repaired frames going through the oven again */}
          <div style={{ background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', padding: 16 }}>
            <div style={{ fontWeight: 700, color: 'var(--accent)', fontSize: 13 }}>♻ Recoat frames <span style={{ color: 'var(--text3)', fontWeight: 400 }}>· returned frames going back in the oven</span></div>
            <div style={{ fontSize: 12, color: 'var(--text3)', margin: '4px 0 12px' }}>Scan the frame&rsquo;s own barcode and type the metal tag you hang on it. The frame keeps its number; the tag only travels with it on this trolley.</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px auto', gap: 8 }}>
              <input style={{ ...inputField, fontFamily: 'var(--font-mono)' }} placeholder="Frame barcode (HT-…)" value={rcFrame} onChange={e => setRcFrame(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { const el = document.getElementById('recoat-tag-input'); if (el) (el as HTMLInputElement).focus() } }} />
              <input id="recoat-tag-input" style={inputField} placeholder="Tag no." value={rcTag} onChange={e => setRcTag(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void addRecoat() }} />
              <button onClick={() => void addRecoat()} disabled={rcBusy} style={{ padding: '10px 16px', borderRadius: 10, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' as const, opacity: rcBusy ? 0.5 : 1 }}>{rcBusy ? '…' : 'Add'}</button>
            </div>
            {recoatRows.length > 0 && (
              <div style={{ marginTop: 12, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
                {recoatRows.map((r, i) => (
                  <div key={r.frame.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderTop: i ? '1px solid var(--border)' : 'none', fontSize: 13 }}>
                    <span style={{ fontWeight: 800, color: 'var(--accent)', minWidth: 56 }}>Tag {r.tag}</span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{r.frame.barcode}</span>
                    <span style={{ flex: 1, color: 'var(--text3)', fontSize: 12 }}>{frameLabel(r.frame)} · cycle {r.frame.cycle} → {r.frame.cycle + 1}{r.orderId ? ` · return of ${r.orderId}` : r.frame.status !== 'returned' ? ` · was "${r.frame.status}" (no inspection on record)` : ''}</span>
                    <button onClick={() => setRecoatRows(p => p.filter(x => x.frame.id !== r.frame.id))} style={{ border: 'none', background: 'none', color: 'var(--critical)', cursor: 'pointer', fontSize: 16, fontWeight: 700 }} title="Remove">×</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div style={sectionTitle}>Coated on</div>
            <DoneOnPicker value={doneOn} onChange={setDoneOn} />
          </div>

          <div>
            <div style={sectionTitle}>Trolley Details</div>
            <input style={inputField} placeholder="Trolley ID / Label" value={label} onChange={e => setLabel(e.target.value)} />
          </div>

          <div>
            <div style={sectionTitle}>Oven Details <span style={{ color: 'var(--text3)', fontSize: 12, fontWeight: 400 }}>(optional)</span></div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
              <div style={{ display: 'flex' }}>
                <input type="number" inputMode="decimal" style={{ ...inputField, borderTopRightRadius: 0, borderBottomRightRadius: 0 }} placeholder="Temp" value={temp} onChange={e => setTemp(e.target.value)} />
                <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderLeft: 'none', borderTopRightRadius: 10, borderBottomRightRadius: 10, padding: '0 12px', display: 'flex', alignItems: 'center', fontSize: 13, fontWeight: 700, color: 'var(--text3)' }}>°C</div>
              </div>
              <div style={{ display: 'flex' }}>
                <input type="number" inputMode="numeric" style={{ ...inputField, borderTopRightRadius: 0, borderBottomRightRadius: 0 }} placeholder="Duration" value={duration} onChange={e => setDuration(e.target.value)} />
                <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderLeft: 'none', borderTopRightRadius: 10, borderBottomRightRadius: 10, padding: '0 12px', display: 'flex', alignItems: 'center', fontSize: 13, fontWeight: 700, color: 'var(--text3)' }}>min</div>
              </div>
            </div>
          </div>

          <div>
            <div style={sectionTitle}>Notes <span style={{ color: 'var(--text3)', fontSize: 12, fontWeight: 400 }}>(optional)</span></div>
            <textarea style={{ ...inputField, resize: 'none' }} rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
          </div>

          {/* Photo upload — coming soon (PhotoUploader not yet ported) */}
          <div style={{ padding: 12, borderRadius: 10, border: '1px dashed var(--border)', color: 'var(--text3)', fontSize: 12, textAlign: 'center' }}>
            📷 Photo proof upload — coming soon
          </div>

          {lastLabels && lastLabels.length > 0 && (
            <div style={{ background: 'var(--dispatched-bg)', border: '1px solid var(--border)', borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--dispatched)' }}>{lastLabels.length} label(s) ready to print</div>
              <div style={{ fontSize: 12, color: 'var(--dispatched)' }}>Share the PDF to whoever prints on the TE244 (email / WhatsApp), or download it.</div>
              <button onClick={handleShareLabels}
                style={{ width: '100%', padding: 12, background: 'var(--dispatched)', color: '#fff', fontWeight: 700, fontSize: 14, borderRadius: 10, border: 'none', cursor: 'pointer' }}>
                📤 Share Labels PDF
              </button>
              {lastTagSheet && lastTagSheet.rows.length > 0 && (
                <button onClick={() => printTagSheet(lastTagSheet)}
                  style={{ width: '100%', padding: 12, background: 'var(--surface)', color: 'var(--dispatched)', fontWeight: 700, fontSize: 14, borderRadius: 10, border: '1px solid var(--dispatched)', cursor: 'pointer' }}>
                  🏷 Print tag sheet ({lastTagSheet.rows.length} recoat frame{lastTagSheet.rows.length === 1 ? '' : 's'})
                </button>
              )}
            </div>
          )}

          <button onClick={handleSubmit} disabled={submitting || (!lineItems.length && !recoatRows.length) || (lineItems.length > 0 && !orderId)}
            style={{ width: '100%', padding: 14, background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 15, borderRadius: 10, border: 'none', cursor: 'pointer', opacity: (submitting || (!lineItems.length && !recoatRows.length) || (lineItems.length > 0 && !orderId)) ? 0.4 : 1 }}>
            {submitting ? 'Saving...' : 'Submit Trolley'}
          </button>

          {/* Made a mistake? Scan the bad piece to remove it from coated stock. */}
          <div style={{ marginTop: 18, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text2)', marginBottom: 8 }}>⚠ Mis-coated a piece? Flag it</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={errScan}
                onChange={e => setErrScan(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void markErrorByScan() }}
                placeholder="Scan the bad piece's barcode…"
                style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', fontSize: 14, boxSizing: 'border-box' as const }}
              />
              <button onClick={() => void markErrorByScan()} disabled={!errScan.trim() || errMarking} style={{ padding: '10px 18px', borderRadius: 10, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 14, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' as const }}>{errMarking ? '…' : 'Mark error'}</button>
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text3)' }}>Only works while the piece is still <b>coated</b>. It stays recorded for audit but stops counting as coated stock.</div>
          </div>
        </div>
      )}

      {tab === 'log' && (
        <LogTable isFetching={isFetching} hasData={!!sorted.length} viewMode={viewMode} setViewMode={setViewMode}
          allCollapsed={allCollapsed()} toggleAllDays={toggleAllDays} tableHead={tableHead}
          sorted={sorted} dayGroups={dayGroups} collapsedDays={collapsedDays} toggleDay={toggleDay}
          renderRow={renderRow} totalPcs={totalPcs} colCount={COL_COUNT} emptyIcon="🎨" emptyMsg="No coating entries yet" groupByTrolley onExport={handleExportDay} dayExtra={renderDayHeadcount} />
      )}
    </div>
  )
}

// Shared log-table renderer (also used by Picks)
export function LogTable<T extends { id?: string; pieces: number; created_at: string }>({
  isFetching, hasData, viewMode, setViewMode, allCollapsed, toggleAllDays, tableHead,
  sorted, dayGroups, collapsedDays, toggleDay, renderRow, totalPcs, colCount, emptyIcon, emptyMsg, groupByTrolley, onExport, dayExtra,
}: {
  isFetching: boolean; hasData: boolean; viewMode: 'all' | 'day'; setViewMode: (v: 'all' | 'day') => void
  allCollapsed: boolean; toggleAllDays: () => void; tableHead: ReactNode
  sorted: T[]; dayGroups: Array<{ dateKey: string; items: T[]; total: number }>
  collapsedDays: Record<string, boolean>; toggleDay: (k: string) => void
  renderRow: (item: T, i: number) => ReactNode; totalPcs: number; colCount: number
  emptyIcon: string; emptyMsg: string; groupByTrolley?: boolean; onExport?: () => void
  dayExtra?: (dateKey: string, total: number) => ReactNode
}) {
  if (isFetching && !hasData) return <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}><Spinner size="lg" /></div>
  if (!hasData) return <EmptyState icon={emptyIcon} message={emptyMsg} />
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          {(['all', 'day'] as const).map(vm => (
            <button key={vm} onClick={() => setViewMode(vm)}
              style={{
                padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                border: viewMode === vm ? 'none' : '1px solid var(--border)',
                background: viewMode === vm ? 'var(--accent)' : 'var(--surface)', color: viewMode === vm ? '#fff' : 'var(--text3)',
              }}>{vm === 'all' ? 'All Rows' : 'Day View'}</button>
          ))}
        </div>
        {viewMode === 'day' && (
          <div style={{ display: 'flex', gap: 8 }}>
            {onExport && (
              <button onClick={onExport}
                style={{ padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, background: 'var(--surface)', color: 'var(--text3)', border: '1px solid var(--border)', cursor: 'pointer' }}>
                ⬇ Export
              </button>
            )}
            <button onClick={toggleAllDays}
              style={{ padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, background: 'var(--surface)', color: 'var(--text3)', border: '1px solid var(--border)', cursor: 'pointer' }}>
              {allCollapsed ? 'Expand All' : 'Collapse All'}
            </button>
          </div>
        )}
      </div>

      <div style={{ background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--border)', overflow: 'auto' }}>
        <table style={{ width: '100%', fontSize: 14, minWidth: 520, borderCollapse: 'collapse' }}>
          {tableHead}
          {viewMode === 'all' ? (
            <>
              <tbody>{sorted.map((item, i) => renderRow(item, i))}</tbody>
              <tfoot style={{ background: 'var(--bg2)', borderTop: '2px solid var(--border)' }}>
                <tr>
                  <td colSpan={colCount - 1} style={{ padding: '8px 12px', fontSize: 12, fontWeight: 700, color: 'var(--text3)' }}>Total ({sorted.length} rows)</td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 800, color: 'var(--accent)' }}>{totalPcs}</td>
                </tr>
              </tfoot>
            </>
          ) : (
            <>
              <tbody>
                {dayGroups.map(group => (
                  <DayRows key={group.dateKey} group={group} collapsed={!!collapsedDays[group.dateKey]} onToggle={() => toggleDay(group.dateKey)} renderRow={renderRow} colCount={colCount} groupByTrolley={groupByTrolley} dayExtra={dayExtra} />
                ))}
              </tbody>
              <tfoot style={{ background: 'var(--bg2)', borderTop: '2px solid var(--border)' }}>
                <tr>
                  <td colSpan={colCount - 1} style={{ padding: '8px 12px', fontSize: 12, fontWeight: 700, color: 'var(--text3)' }}>Total ({sorted.length} rows, {dayGroups.length} days)</td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 800, color: 'var(--accent)' }}>{totalPcs}</td>
                </tr>
              </tfoot>
            </>
          )}
        </table>
      </div>
    </div>
  )
}

function DayRows<T extends { trolley_id?: string; trolley_label?: string | null; pieces?: number }>({ group, collapsed, onToggle, renderRow, colCount, groupByTrolley, dayExtra }: {
  group: { dateKey: string; items: T[]; total: number }; collapsed: boolean; onToggle: () => void
  renderRow: (item: T, i: number) => ReactNode; colCount: number; groupByTrolley?: boolean
  dayExtra?: (dateKey: string, total: number) => ReactNode
}) {
  // Segregate the day's items by trolley, preserving order of first appearance.
  const trolleyGroups = (() => {
    if (!groupByTrolley) return null
    const order: string[] = []
    const map: Record<string, { label: string | null; items: T[]; total: number }> = {}
    group.items.forEach(it => {
      const tid = it.trolley_id || '—'
      if (!map[tid]) { map[tid] = { label: it.trolley_label ?? null, items: [], total: 0 }; order.push(tid) }
      map[tid].items.push(it)
      map[tid].total += it.pieces || 0
    })
    return order.map((tid, idx) => ({ tid, idx, ...map[tid] }))
  })()

  return (
    <>
      <tr onClick={onToggle} style={{ background: 'var(--bg2)', borderTop: '2px solid var(--border)', cursor: 'pointer', userSelect: 'none' }}>
        <td colSpan={colCount} style={{ padding: '8px 12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text3)', width: 12 }}>{collapsed ? '▶' : '▼'}</span>
              <span style={{ fontWeight: 700, color: 'var(--text2)', fontSize: 12 }}>{group.dateKey}</span>
              <span style={{ fontSize: 12, color: 'var(--text3)' }}>{group.items.length} rows{trolleyGroups ? ` · ${trolleyGroups.length} ${trolleyGroups.length === 1 ? 'trolley' : 'trolleys'}` : ''}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              {dayExtra && dayExtra(group.dateKey, group.total)}
              <span style={{ fontWeight: 800, color: 'var(--accent)', fontSize: 14 }}>{group.total} pcs</span>
            </div>
          </div>
        </td>
      </tr>
      {!collapsed && (
        trolleyGroups
          ? trolleyGroups.map(tg => (
              <Fragment key={tg.tid}>
                <tr style={{ background: 'var(--surface)', borderTop: '1px solid var(--border)' }}>
                  <td colSpan={colCount} style={{ padding: '6px 12px 6px 28px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        🛒 Trolley {tg.idx + 1}{tg.label ? ` · ${tg.label}` : ''}
                        <span style={{ color: 'var(--text3)', fontWeight: 500 }}>({tg.items.length} {tg.items.length === 1 ? 'frame' : 'frames'})</span>
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)' }}>{tg.total} pcs</span>
                    </div>
                  </td>
                </tr>
                {tg.items.map((item, i) => renderRow(item, i))}
              </Fragment>
            ))
          : group.items.map((item, i) => renderRow(item, i))
      )}
    </>
  )
}
