'use client'
import { useState, useMemo, useEffect, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { CheckCircle, Wrench, Trash2, Camera, X, ScanLine, AlertTriangle, Package, Link2, RefreshCw } from 'lucide-react'
import {
  type CycleFrame, type Disposition, FRAME_COLS, frameLabel, lookupFrame, frameForBox,
  applyInspection, markRepaired, markScrapped,
} from '@/lib/frameCycle'
import { uploadReturnPhotos, loadReturnPhotos, ReturnPhotosButton, type ReturnPhoto } from './ReturnPhotos'

interface Piece {
  id: string
  order_id: string
  reason: string | null
  barcode: string | null
  reverse_tracking_id: string | null
  warehouse_received: boolean
  treatment_state: string | null
  sku: string | null
  customer: string | null
}

// A return that has been inspected and is still on the floor (not repacked, not scrapped, not closed).
interface QueueRow {
  id: string
  order_id: string | null
  barcode: string | null
  received_sku: string | null
  treatment_state: string
  damage_type: string | null
  piece_id: string | null
  frame_barcode: string | null
  reserved_barcode: string | null
  inspected_at: string | null
  repaired_at: string | null
  recoated_at: string | null
  recoat_tag: string | null
}
type QueueStage = 'recoat' | 'repair' | 'repack'

const DISPOSITIONS: { key: Disposition; label: string; route: 'raw' | 'coated' | 'out'; state: string; icon: React.ReactNode; color: string }[] = [
  { key: 'frame',    label: 'Frame damaged',  route: 'raw',    state: 'routed_raw',    icon: <Wrench size={13} />,     color: 'var(--critical)' },
  { key: 'cloth',    label: 'Cloth torn',     route: 'coated', state: 'routed_coated', icon: <Wrench size={13} />,     color: 'var(--today)' },
  { key: 'foam',     label: 'Foam pressed',   route: 'coated', state: 'routed_coated', icon: <Wrench size={13} />,     color: 'var(--today)' },
  { key: 'sellable', label: 'Sellable as-is', route: 'coated', state: 'routed_coated', icon: <CheckCircle size={13} />, color: 'var(--dispatched)' },
  { key: 'scrap',    label: 'Scrap',          route: 'out',    state: 'scrapped',      icon: <Trash2 size={13} />,     color: 'var(--text3)' },
]

const REQUIRED_PHOTOS = 2
const MAX_PHOTOS = 4
const DAMAGE_LABEL: Record<string, string> = { frame: 'Frame damaged', cloth: 'Cloth torn', foam: 'Foam pressed', sellable: 'Sellable as-is' }
const STAGE_META: Record<QueueStage, { label: string; hint: string; c: string; bg: string }> = {
  recoat: { label: 'Waiting for recoat', hint: 'Repair the frame, then load it on a trolley in the Coating tab (Recoat frames).', c: 'var(--critical)', bg: 'var(--critical-bg)' },
  repair: { label: 'Waiting for repair', hint: 'Fix the cloth or foam, then tap Repaired.', c: 'var(--today)', bg: 'var(--today-bg)' },
  repack: { label: 'Ready to repack', hint: 'Pack it into a new box in Pack & Map — this closes the return.', c: 'var(--dispatched)', bg: 'var(--dispatched-bg)' },
}

function stageOf(r: QueueRow): QueueStage {
  if (r.treatment_state === 'routed_raw' && !r.recoated_at) return 'recoat'
  if (r.treatment_state !== 'routed_raw' && r.damage_type !== 'sellable' && !r.repaired_at && !r.recoated_at) return 'repair'
  return 'repack'
}
const fmtDay = (t: string | null) => t ? new Date(t).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }) : '—'
const daysSince = (t: string | null) => t ? Math.max(0, Math.floor((Date.now() - new Date(t).getTime()) / 86400000)) : 0

export default function RtoTreatmentTab() {
  const supabase = useMemo(() => createClient(), [])
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [piece, setPiece] = useState<Piece | null>(null)
  const [notAck, setNotAck] = useState<string | null>(null)   // message when found-but-not-received
  const [photos, setPhotos] = useState<(File | null)[]>([null, null, null, null])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // Frame barcode — the frame's own sticker (or the number written on paper).
  const [frameCode, setFrameCode] = useState('')
  const [frame, setFrame] = useState<CycleFrame | null>(null)       // confirmed frame for this inspection
  const [boxFrame, setBoxFrame] = useState<CycleFrame | null>(null) // what the returned box says it holds
  const [frameErr, setFrameErr] = useState<string | null>(null)
  const [frameBusy, setFrameBusy] = useState(false)
  const [piecePhotos, setPiecePhotos] = useState<ReturnPhoto[]>([])

  // Repair queue
  const [queue, setQueue] = useState<QueueRow[]>([])
  const [queueLoading, setQueueLoading] = useState(true)
  const [stageTab, setStageTab] = useState<QueueStage>('recoat')
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const [linkCode, setLinkCode] = useState<Record<string, string>>({})

  const reset = () => { setPiece(null); setNotAck(null); setPhotos([null, null, null, null]); setFrameCode(''); setFrame(null); setBoxFrame(null); setFrameErr(null); setPiecePhotos([]) }

  const loadQueue = useCallback(async () => {
    setQueueLoading(true)
    const { data } = await supabase.from('returns')
      .select('id, order_id, barcode, received_sku, treatment_state, damage_type, piece_id, frame_barcode, reserved_barcode, inspected_at, repaired_at, recoated_at, recoat_tag')
      .in('treatment_state', ['routed_raw', 'routed_coated', 'routed_touchup'])
      .is('closed_untracked_at', null).is('repacked_at', null)
      .order('inspected_at', { ascending: true }).limit(1000)
    setQueue((data as QueueRow[]) || [])
    setQueueLoading(false)
  }, [supabase])
  useEffect(() => { void loadQueue() }, [loadQueue])

  // Resolve any of 4 identifiers → a received return.
  const search = async () => {
    const q = query.trim()
    if (!q || searching) return
    setSearching(true); setMsg(null); reset()
    try {
      // 1) reverse AWB, 2) order_id, 3) barcode — all on returns
      const { data: rows } = await supabase.from('returns')
        .select('id, order_id, reason, barcode, reverse_tracking_id, warehouse_received, treatment_state')
        .or(`reverse_tracking_id.eq.${q},order_id.eq.${q},barcode.eq.${q}`)
        .limit(5)
      let ret = (rows || [])[0] as (Piece | undefined)

      // 4) forward AWB → dispatch_orders.tracking_number → order_id → return
      if (!ret) {
        const { data: ord } = await supabase.from('dispatch_orders')
          .select('order_id').eq('tracking_number', q).limit(1).maybeSingle()
        if (ord?.order_id) {
          const { data: r2 } = await supabase.from('returns')
            .select('id, order_id, reason, barcode, reverse_tracking_id, warehouse_received, treatment_state')
            .eq('order_id', ord.order_id).limit(1).maybeSingle()
          ret = (r2 as Piece | null) ?? undefined
        }
      }

      if (!ret) { setMsg({ ok: false, text: `No return found for "${q}"` }); return }

      // enrich with order details
      const { data: ord2 } = await supabase.from('dispatch_orders')
        .select('sku, customer_name').eq('order_id', ret.order_id).limit(1).maybeSingle()
      const enriched: Piece = { ...ret, sku: ord2?.sku ?? null, customer: ord2?.customer_name ?? null }

      // acknowledged gate
      if (!ret.warehouse_received) {
        setNotAck(ret.order_id)
        return
      }
      setPiece(enriched)
      void loadReturnPhotos(supabase, [ret.id]).then(m => setPiecePhotos(m[ret.id] || []))

      // If the returned box knows its frame (packed through Pack & Map), pre-fill it.
      const bf = await frameForBox(supabase, ret.barcode)
      if (bf) { setBoxFrame(bf); setFrame(bf); setFrameCode(bf.barcode) }
    } catch (e) {
      setMsg({ ok: false, text: 'Error: ' + (e as Error).message })
    } finally {
      setSearching(false)
    }
  }

  const checkFrame = async () => {
    const code = frameCode.trim()
    setFrameErr(null)
    if (!code) { setFrame(null); return }
    setFrameBusy(true)
    try {
      const f = await lookupFrame(supabase, code)
      if (!f) { setFrame(null); setFrameErr(`${code} is not a frame barcode in the system`); return }
      if (f.status === 'scrapped') { setFrame(null); setFrameErr(`${f.barcode} is already scrapped`); return }
      if (f.status === 'coated') { setFrame(null); setFrameErr(`${f.barcode} is in coated stock right now — check the number`); return }
      setFrame(f); setFrameCode(f.barcode)
    } finally { setFrameBusy(false) }
  }

  const setPhoto = (i: number, f: File | null) => setPhotos(prev => prev.map((p, idx) => idx === i ? f : p))
  const photoCount = photos.filter(Boolean).length
  const haveRequired = photos[0] && photos[1]
  const frameTyped = frameCode.trim().length > 0
  const frameUnconfirmed = frameTyped && (!frame || frame.barcode.toLowerCase() !== frameCode.trim().toLowerCase())

  const commit = async (d: typeof DISPOSITIONS[number]) => {
    if (!piece || busy) return
    if (!haveRequired) { setMsg({ ok: false, text: `Attach the ${REQUIRED_PHOTOS} required photos first` }); return }
    if (frameUnconfirmed) { setMsg({ ok: false, text: 'Check the frame barcode first (or clear the box if the frame has no number)' }); return }
    setBusy(true); setMsg(null)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const actor = user?.email ?? null
      const now = new Date().toISOString()

      // upload photos first — if any fails, abort before changing state
      await uploadReturnPhotos(supabase, photos, { returnId: piece.id, orderId: piece.order_id, stage: 'inspection', actor })

      const frameFields = frame ? { piece_id: frame.id, frame_barcode: frame.barcode } : {}

      if (d.key === 'scrap') {
        const { error } = await supabase.from('returns').update({
          treatment_state: 'scrapped', damage_type: 'scrap', inspected_at: now, inspected_by: actor, updated_at: now, ...frameFields,
        }).eq('id', piece.id)
        if (error) throw error
        if (frame) await applyInspection(supabase, frame, 'scrap', { returnId: piece.id, actor })
        setMsg({ ok: true, text: `Scrapped · order ${piece.order_id}${frame ? ` · frame ${frame.barcode}` : ''}` })
      } else if (frame) {
        // The frame keeps its own number — no new barcode is reserved.
        const { error } = await supabase.from('returns').update({
          treatment_state: d.state, damage_type: d.key, inspected_at: now, inspected_by: actor, updated_at: now, ...frameFields,
        }).eq('id', piece.id)
        if (error) throw error
        await applyInspection(supabase, frame, d.key, { returnId: piece.id, actor })
        const next = d.key === 'frame' ? 'repair, then recoat' : d.key === 'sellable' ? 'back in coated stock, ready to repack' : 'waiting for repair'
        setMsg({ ok: true, text: `${frame.barcode} · ${d.label} → ${next}` })
      } else {
        // Fallback: the frame's own number could not be found — reserve one (old behaviour).
        const { data: barcode, error } = await supabase.rpc('reserve_piece_barcode', {
          p_return_id: piece.id, p_order_id: piece.order_id, p_damage: d.key, p_route: d.route, p_user: user?.id ?? null,
        })
        if (error) throw error
        const { error: uErr } = await supabase.from('returns').update({
          treatment_state: d.state, damage_type: d.key, reserved_barcode: barcode as string,
          inspected_at: now, inspected_by: actor, updated_at: now,
        }).eq('id', piece.id)
        if (uErr) throw uErr
        setMsg({ ok: true, text: `No frame number — reserved ${barcode} · ${d.label}` })
      }
      reset(); setQuery('')
      void loadQueue()
    } catch (e) {
      setMsg({ ok: false, text: 'Error: ' + (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  // ── Repair queue actions ──
  const frameOfRow = async (r: QueueRow): Promise<CycleFrame | null> => {
    if (!r.piece_id) return null
    const { data } = await supabase.from('pieces').select(FRAME_COLS).eq('id', r.piece_id).maybeSingle()
    return (data as CycleFrame | null) ?? null
  }
  const actorEmail = async () => (await supabase.auth.getUser()).data.user?.email ?? null

  const linkFrame = async (r: QueueRow) => {
    const code = (linkCode[r.id] || '').trim()
    if (!code || rowBusy) return
    setRowBusy(r.id); setMsg(null)
    try {
      const f = await lookupFrame(supabase, code)
      if (!f) { setMsg({ ok: false, text: `${code} is not a frame barcode in the system` }); return }
      if (f.status === 'scrapped' || f.status === 'coated') { setMsg({ ok: false, text: `${f.barcode} is "${f.status}" — check the number` }); return }
      const actor = await actorEmail()
      const { error } = await supabase.from('returns').update({ piece_id: f.id, frame_barcode: f.barcode, updated_at: new Date().toISOString() }).eq('id', r.id)
      if (error) throw error
      await applyInspection(supabase, f, r.repaired_at ? 'sellable' : ((r.damage_type as Disposition) || 'frame'), { returnId: r.id, actor })
      setLinkCode(prev => { const c = { ...prev }; delete c[r.id]; return c })
      setMsg({ ok: true, text: `${f.barcode} linked to order ${r.order_id || '—'}` })
      await loadQueue()
    } catch (e) { setMsg({ ok: false, text: 'Error: ' + (e as Error).message }) }
    finally { setRowBusy(null) }
  }

  const repaired = async (r: QueueRow) => {
    if (rowBusy) return
    setRowBusy(r.id); setMsg(null)
    try {
      const actor = await actorEmail()
      const now = new Date().toISOString()
      const f = await frameOfRow(r)
      if (f && f.status !== 'coated') await markRepaired(supabase, f, { returnId: r.id, actor })
      const { error } = await supabase.from('returns').update({ repaired_at: now, repaired_by: actor, updated_at: now }).eq('id', r.id)
      if (error) throw error
      setMsg({ ok: true, text: f ? `${f.barcode} repaired — back in coated stock, ready to repack` : `Order ${r.order_id || '—'} marked repaired` })
      await loadQueue()
    } catch (e) { setMsg({ ok: false, text: 'Error: ' + (e as Error).message }) }
    finally { setRowBusy(null) }
  }

  const scrap = async (r: QueueRow) => {
    if (rowBusy) return
    if (!window.confirm(`Scrap this piece (order ${r.order_id || '—'})? It will not come back into stock.`)) return
    setRowBusy(r.id); setMsg(null)
    try {
      const actor = await actorEmail()
      const now = new Date().toISOString()
      const f = await frameOfRow(r)
      if (f && f.status !== 'scrapped') await markScrapped(supabase, f, { returnId: r.id, actor })
      const { error } = await supabase.from('returns').update({ treatment_state: 'scrapped', updated_at: now }).eq('id', r.id)
      if (error) throw error
      setMsg({ ok: true, text: `Scrapped${f ? ` · frame ${f.barcode}` : ''} · order ${r.order_id || '—'}` })
      await loadQueue()
    } catch (e) { setMsg({ ok: false, text: 'Error: ' + (e as Error).message }) }
    finally { setRowBusy(null) }
  }

  // Only for pieces with no frame number at all — there is nothing to scan at Pack & Map.
  const repackedManual = async (r: QueueRow) => {
    if (rowBusy) return
    setRowBusy(r.id); setMsg(null)
    try {
      const now = new Date().toISOString()
      const { error } = await supabase.from('returns').update({ repacked_at: now, updated_at: now }).eq('id', r.id)
      if (error) throw error
      setMsg({ ok: true, text: `Order ${r.order_id || '—'} marked repacked` })
      await loadQueue()
    } catch (e) { setMsg({ ok: false, text: 'Error: ' + (e as Error).message }) }
    finally { setRowBusy(null) }
  }

  const byStage = useMemo(() => {
    const m: Record<QueueStage, QueueRow[]> = { recoat: [], repair: [], repack: [] }
    for (const r of queue) m[stageOf(r)].push(r)
    return m
  }, [queue])
  const rows = byStage[stageTab]

  const photoSlot = (i: number) => {
    const f = photos[i]; const required = i < REQUIRED_PHOTOS
    const bd = f ? 'var(--dispatched)' : required ? 'var(--critical)' : 'var(--border)'
    const fg = f ? 'var(--dispatched)' : required ? 'var(--critical)' : 'var(--text3)'
    return (
      <label key={i} style={{ position: 'relative' as const, aspectRatio: '4/3', border: `1.5px dashed ${bd}`, borderRadius: 8, display: 'flex', flexDirection: 'column' as const, alignItems: 'center', justifyContent: 'center', gap: 3, cursor: 'pointer', background: f ? 'var(--dispatched-bg)' : 'var(--surface)', color: fg, overflow: 'hidden' as const }}>
        {f ? (<>
          <CheckCircle size={20} /><span style={{ fontSize: 10.5, fontWeight: 600 }}>Photo {i + 1} ✓</span>
          <button onClick={e => { e.preventDefault(); setPhoto(i, null) }} style={{ position: 'absolute' as const, top: 4, right: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 999, width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--text2)' }}><X size={11} /></button>
        </>) : (<>
          <Camera size={20} /><span style={{ fontSize: 10.5, fontWeight: 600 }}>{required ? 'Required' : 'Optional'}</span>
        </>)}
        <input type="file" accept="image/*" capture="environment" onChange={e => setPhoto(i, e.target.files?.[0] || null)} style={{ display: 'none' }} />
      </label>
    )
  }

  const sectionLabel = { fontSize: 11, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em' }
  const smallBtn = (color: string, solid = false) => ({ padding: '6px 11px', borderRadius: 7, border: `1px solid ${color}`, background: solid ? color : 'var(--surface)', color: solid ? '#fff' : color, fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' as const })
  const canChoose = haveRequired && !frameUnconfirmed

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14, maxWidth: 720 }}>
      <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}><Package size={17} /> RTO Treatment — inspect</h1>

      {/* scan / search */}
      <div>
        <div style={{ ...sectionLabel, marginBottom: 6 }}>Open a piece to inspect</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void search() }} autoFocus
            placeholder="Scan / type: forward AWB, reverse AWB, barcode, order ID"
            style={{ flex: 1, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none' }} />
          <button onClick={() => void search()} disabled={searching || !query.trim()} style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', color: 'var(--text2)', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, fontWeight: 600 }}><ScanLine size={15} /> {searching ? '…' : 'Open'}</button>
        </div>
      </div>

      {msg && <div style={{ fontSize: 12.5, fontWeight: 600, color: msg.ok ? 'var(--dispatched)' : 'var(--critical)', background: msg.ok ? 'var(--dispatched-bg)' : 'var(--critical-bg)', border: `1px solid ${msg.ok ? 'var(--dispatched)' : '#fecaca'}`, borderRadius: 8, padding: '8px 12px' }}>{msg.text}</div>}

      {/* not acknowledged */}
      {notAck && (
        <div style={{ background: 'var(--surface)', border: '1px solid #fecaca', borderRadius: 12, padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <AlertTriangle size={18} style={{ color: 'var(--critical)' }} />
          <div><div style={{ fontSize: 12.5, fontWeight: 600 }}>Not acknowledged</div><div style={{ fontSize: 11.5, color: 'var(--text2)' }}>Order {notAck} isn’t received at RTO intake yet — receive it there first.</div></div>
        </div>
      )}

      {/* inspection card */}
      {piece && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600 }}>{piece.order_id}</span><ReturnPhotosButton sb={supabase} photos={piecePhotos} title={`Photos already on this return · ${piece.order_id}`} /></span>
            <span style={{ fontSize: 11, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', padding: '2px 9px', borderRadius: 20, whiteSpace: 'nowrap' as const }}><CheckCircle size={11} style={{ verticalAlign: -1 }} /> RTO acknowledged</span>
          </div>
          <table style={{ width: '100%', fontSize: 12.5 }}>
            <tbody>
              <tr><td style={{ color: 'var(--text2)', padding: '2px 0', width: 90 }}>SKU</td><td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{piece.sku || '—'}</td></tr>
              <tr><td style={{ color: 'var(--text2)', padding: '2px 0' }}>Customer</td><td>{piece.customer || '—'}</td></tr>
              <tr><td style={{ color: 'var(--text2)', padding: '2px 0' }}>Reverse AWB</td><td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{piece.reverse_tracking_id || '—'}</td></tr>
              <tr><td style={{ color: 'var(--text2)', padding: '2px 0' }}>Box barcode</td><td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{piece.barcode || '—'}</td></tr>
            </tbody>
          </table>

          {/* frame barcode */}
          <div style={{ ...sectionLabel, margin: '14px 0 6px' }}>Frame barcode <span style={{ textTransform: 'none' as const, letterSpacing: 0 }}>· the sticker on the frame (HT-…)</span></div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={frameCode} onChange={e => { setFrameCode(e.target.value); setFrameErr(null) }} onKeyDown={e => { if (e.key === 'Enter') void checkFrame() }} onBlur={() => { if (frameUnconfirmed) void checkFrame() }}
              placeholder="Scan or type the frame barcode"
              style={{ flex: 1, padding: '9px 12px', borderRadius: 8, border: `1px solid ${frameErr ? 'var(--critical)' : frame && !frameUnconfirmed ? 'var(--dispatched)' : 'var(--border)'}`, background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none' }} />
            <button onClick={() => void checkFrame()} disabled={frameBusy || !frameTyped} style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer', color: 'var(--text2)', fontSize: 13, fontWeight: 600 }}>{frameBusy ? '…' : 'Check'}</button>
          </div>
          {frameErr && <div style={{ fontSize: 11.5, color: 'var(--critical)', marginTop: 6 }}>{frameErr}</div>}
          {frame && !frameUnconfirmed && (
            <div style={{ fontSize: 11.5, color: 'var(--dispatched)', marginTop: 6, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' as const }}>
              <CheckCircle size={13} /> <b style={{ fontFamily: 'var(--font-mono)' }}>{frame.barcode}</b> {frameLabel(frame)} · cycle {frame.cycle}
              {boxFrame && boxFrame.id === frame.id && <span style={{ color: 'var(--text3)' }}>· matches the box record</span>}
            </div>
          )}
          {frame && !frameUnconfirmed && boxFrame && boxFrame.id !== frame.id && (
            <div style={{ fontSize: 11.5, color: 'var(--today)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 5 }}><AlertTriangle size={13} /> The box record says frame {boxFrame.barcode}. Saving will use the number you entered.</div>
          )}
          {!frameTyped && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>Leave empty only if the frame has no number at all — a new number is reserved in that case.</div>}

          <div style={{ ...sectionLabel, margin: '14px 0 8px' }}>Photos · {REQUIRED_PHOTOS} required, {MAX_PHOTOS - REQUIRED_PHOTOS} optional <span style={{ color: haveRequired ? 'var(--dispatched)' : 'var(--critical)' }}>({photoCount}/{MAX_PHOTOS})</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>{[0, 1, 2, 3].map(photoSlot)}</div>

          <div style={{ ...sectionLabel, margin: '14px 0 8px' }}>Disposition</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
            {DISPOSITIONS.map(d => (
              <button key={d.key} onClick={() => void commit(d)} disabled={busy || !canChoose}
                style={{ padding: '9px 10px', borderRadius: 7, border: `1px solid ${canChoose ? d.color : 'var(--border)'}`, background: 'var(--surface)', color: canChoose ? d.color : 'var(--text3)', cursor: (busy || !canChoose) ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-start', gridColumn: d.key === 'scrap' ? '1 / -1' : 'auto' }}>
                {d.icon} {d.label}
              </button>
            ))}
          </div>
          {!haveRequired && <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 10, display: 'flex', alignItems: 'center', gap: 5 }}><AlertTriangle size={13} /> Attach the {REQUIRED_PHOTOS} required photos before choosing a disposition.</div>}
          {busy && <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 8 }}>Saving…</div>}
        </div>
      )}

      {/* ── After inspection: what is still on the floor ── */}
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 14, marginTop: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>After inspection <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--text3)' }}>· {queue.length} piece{queue.length === 1 ? '' : 's'} on the floor</span></div>
          <button onClick={() => void loadQueue()} title="Refresh" style={{ border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 7, padding: '5px 8px', cursor: 'pointer', color: 'var(--text2)', display: 'inline-flex' }}><RefreshCw size={13} /></button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 10 }}>
          {(['recoat', 'repair', 'repack'] as QueueStage[]).map(s => {
            const m = STAGE_META[s], on = stageTab === s
            return (
              <button key={s} onClick={() => setStageTab(s)} style={{ textAlign: 'left' as const, padding: '9px 11px', borderRadius: 9, cursor: 'pointer', border: `1px solid ${on ? m.c : 'var(--border)'}`, background: on ? m.bg : 'var(--surface)' }}>
                <div style={{ fontSize: 20, fontWeight: 600, color: on ? m.c : 'var(--text)', fontFamily: 'var(--font-mono)' }}>{byStage[s].length}</div>
                <div style={{ fontSize: 11, color: on ? m.c : 'var(--text3)', fontWeight: 600 }}>{m.label}</div>
              </button>
            )
          })}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text3)', marginBottom: 8 }}>{STAGE_META[stageTab].hint}</div>

        {queueLoading ? <div style={{ fontSize: 12, color: 'var(--text3)', padding: 12 }}>Loading…</div>
          : rows.length === 0 ? <div style={{ fontSize: 12, color: 'var(--text3)', padding: 12, textAlign: 'center' as const }}>Nothing here.</div>
          : (
            <div style={{ display: 'flex', flexDirection: 'column' as const }}>
              {rows.map(r => {
                const age = daysSince(r.inspected_at)
                const b = rowBusy === r.id
                return (
                  <div key={r.id} style={{ borderTop: '1px solid var(--border)', padding: '9px 0', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' as const, opacity: b ? 0.5 : 1 }}>
                    <div style={{ flex: 1, minWidth: 190 }}>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600 }}>
                        {r.frame_barcode || <span style={{ color: 'var(--text3)', fontWeight: 400 }}>no frame number{r.reserved_barcode ? ` · reserved ${r.reserved_barcode}` : ''}</span>}
                        {r.recoat_tag && <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text3)' }}> · tag {r.recoat_tag}</span>}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text2)' }}>
                        {DAMAGE_LABEL[r.damage_type || ''] || r.damage_type || '—'} · order <span style={{ fontFamily: 'var(--font-mono)' }}>{r.order_id || '—'}</span>{r.barcode ? <> · box <span style={{ fontFamily: 'var(--font-mono)' }}>{r.barcode}</span></> : r.received_sku ? <> · {r.received_sku}</> : null}
                      </div>
                      <div style={{ fontSize: 11, color: age >= 7 ? 'var(--critical)' : 'var(--text3)' }}>Inspected {fmtDay(r.inspected_at)} · {age} day{age === 1 ? '' : 's'} ago</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' as const }}>
                      {!r.piece_id && (
                        <>
                          <input value={linkCode[r.id] || ''} onChange={e => setLinkCode(prev => ({ ...prev, [r.id]: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter') void linkFrame(r) }}
                            placeholder="Frame barcode" style={{ width: 120, padding: '6px 9px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, fontFamily: 'var(--font-mono)', outline: 'none' }} />
                          <button onClick={() => void linkFrame(r)} disabled={b || !(linkCode[r.id] || '').trim()} style={smallBtn('var(--accent)')}><Link2 size={12} /> Link</button>
                        </>
                      )}
                      {stageTab === 'repair' && <button onClick={() => void repaired(r)} disabled={b} style={smallBtn('var(--dispatched)', true)}><CheckCircle size={12} /> Repaired</button>}
                      {stageTab === 'repack' && !r.piece_id && <button onClick={() => void repackedManual(r)} disabled={b} style={smallBtn('var(--dispatched)', true)}><CheckCircle size={12} /> Repacked</button>}
                      <button onClick={() => void scrap(r)} disabled={b} style={smallBtn('var(--text3)')}><Trash2 size={12} /> Scrap</button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
      </div>
    </div>
  )
}
