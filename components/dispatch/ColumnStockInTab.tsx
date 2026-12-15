'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { beepSuccess, beepError, beepWarn } from './scanFeedback'
import { MapPin } from 'lucide-react'
import BarcodeScanner from './BarcodeScanner'
import { ScanHeader, ScanStep, ScanInput, ScanResult, ScanSessionList, type ScanResultType } from './ScanUI'

// A scanned row barcode carries a COL- prefix so the scanner can tell a column
// from a piece. The stored column_code is the un-prefixed value (e.g. BAY1-R1-C3).
const COL_PREFIX = /^COL-/i
const isColumnScan = (raw: string) => COL_PREFIX.test(raw.trim())
const toColumnCode = (raw: string) => raw.trim().replace(COL_PREFIX, '')

// After every N pieces, nudge the user to confirm they're still on the right column.
const REMIND_EVERY = 10

// putaway = the box was already In stock with no row; this scan only gave it a row.
interface ScannedItem { barcode: string; unitId: string; putaway?: boolean }
// mixed = any SKU may go in (no SKU lock). require_frame = only boxes linked to a frame (Pack Map) may go in.
interface ActiveColumn { id: string; column_code: string; bay: number; row: number; sku: string | null; max_qty: number | null; enforce_max: boolean; mixed: boolean; require_frame: boolean }
type ResultType = ScanResultType

export default function ColumnStockInTab({ userEmail }: { userEmail?: string }) {
  const supabase = createClient()
  const [col, setCol] = useState<ActiveColumn | null>(null)
  const [scanned, setScanned] = useState<ScannedItem[]>([])   // this column, this session
  const [countInColumn, setCountInColumn] = useState(0)       // live total pieces in the column
  const [cameraOn, setCameraOn] = useState(false)
  const [lastResult, setLastResult] = useState<{ type: ResultType; msg: string } | null>(null)
  const [pendingColumn, setPendingColumn] = useState<ActiveColumn | null>(null) // "close previous?" confirm
  const [remindAck, setRemindAck] = useState(false)           // every-N reminder showing
  const sinceRemindRef = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const processingRef = useRef(false)

  useEffect(() => {
    if (!cameraOn) {
      const t = setInterval(() => { if (document.activeElement !== inputRef.current) inputRef.current?.focus() }, 800)
      return () => clearInterval(t)
    }
  }, [cameraOn])

  function flash(type: ResultType, msg: string) {
    setLastResult({ type, msg })
    if (type === 'success') beepSuccess()
    else if (type === 'warn') beepWarn()
    else beepError()
  }

  // Load a column by its code + the live count of stocked pieces currently in it.
  const openColumn = useCallback(async (columnCode: string): Promise<ActiveColumn | null> => {
    const { data: c, error } = await supabase.from('stock_columns').select('*').eq('column_code', columnCode).maybeSingle()
    if (error) { flash('error', 'Error loading row'); return null }
    if (!c) { flash('error', `Row ${columnCode} not found. Create it in Rows first.`); return null }
    if (!c.active) { flash('error', `Row ${columnCode} is inactive.`); return null }
    return { id: c.id, column_code: c.column_code, bay: c.bay, row: c.row, sku: c.sku, max_qty: c.max_qty, enforce_max: c.enforce_max, mixed: !!c.mixed, require_frame: !!c.require_frame }
  }, [supabase])

  const refreshCount = useCallback(async (columnCode: string) => {
    const { count } = await supabase.from('packed_units').select('id', { count: 'exact', head: true }).eq('column_code', columnCode).eq('status', 'stocked')
    setCountInColumn(count ?? 0)
  }, [supabase])

  async function setActiveColumn(columnCode: string) {
    const c = await openColumn(columnCode)
    if (!c) return
    // If a column is already open with pieces added this session, confirm the switch.
    if (col && col.column_code !== c.column_code) { setPendingColumn(c); return }
    setCol(c); setScanned([]); sinceRemindRef.current = 0; setRemindAck(false)
    await refreshCount(c.column_code)
    flash('success', `Row ${c.column_code} open${c.mixed ? ' · mixed SKUs' : c.sku ? ` · ${c.sku}` : ' · empty, next piece sets SKU'}${c.require_frame ? ' · frame link required' : ''}`)
  }

  function confirmSwitch() {
    const c = pendingColumn; if (!c) return
    setCol(c); setScanned([]); sinceRemindRef.current = 0; setRemindAck(false); setPendingColumn(null)
    void refreshCount(c.column_code)
    flash('success', `Row ${c.column_code} open${c.sku ? ` · ${c.sku}` : ' · empty'}`)
  }

  const processScan = useCallback(async (raw: string) => {
    const value = (raw || '').trim()
    if (!value) return
    if (processingRef.current) return
    processingRef.current = true
    try {
      // A column barcode switches the active column (or confirms it).
      if (isColumnScan(value)) { await setActiveColumn(toColumnCode(value)); return }

      // A piece scan requires an open column.
      if (!col) { flash('error', 'Scan a row label first'); return }

      const barcode = value
      const { data: unit, error } = await supabase.from('packed_units').select('*').eq('barcode', barcode).maybeSingle()
      if (error) throw error
      if (!unit) { flash('error', `${barcode} not found`); return }
      // Rows marked "frame link required" only take boxes that Pack Map has linked to a frame.
      if (col.require_frame && !unit.piece_id) {
        flash('error', `${barcode} is not linked to a frame — link it in Pack Map first`)
        return
      }
      const pieceSku = (unit.sku || '').trim()
      if (unit.status === 'stocked') {
        if (unit.column_code) {
          flash('warn', unit.column_code === col.column_code ? `${barcode} already in this row` : `${barcode} already stocked in ${unit.column_code}`)
          return
        }
        // Put-away: already In stock but never given a row — give it this row, keep its stock-in date.
        if (!col.mixed && col.sku && pieceSku && pieceSku !== col.sku) {
          flash('error', `Wrong SKU — row ${col.column_code} holds ${col.sku}, this is ${pieceSku}`)
          return
        }
        const { data: moved, error: mvErr } = await supabase.from('packed_units').update({ column_code: col.column_code })
          .eq('id', unit.id).eq('status', 'stocked').is('column_code', null).select('id')
        if (mvErr) throw mvErr
        if (!moved || !moved.length) { flash('warn', `${barcode} changed while scanning — scan again`); return }
        if (!col.mixed && !col.sku && pieceSku) {
          await supabase.from('stock_columns').update({ sku: pieceSku }).eq('id', col.id)
          setCol(prev => prev ? { ...prev, sku: pieceSku } : prev)
        }
        await supabase.from('stock_movements').insert({ barcode, column_code: col.column_code, direction: 'in', sku: pieceSku || null, bypassed: false, by_email: userEmail || null })
        setScanned(prev => [{ barcode, unitId: unit.id, putaway: true }, ...prev])
        setCountInColumn(n => n + 1)
        flash('success', `Put ${barcode} in ${col.column_code} (was already in stock)`)
        sinceRemindRef.current += 1
        if (sinceRemindRef.current >= REMIND_EVERY) { sinceRemindRef.current = 0; setRemindAck(true) }
        return
      }
      if (unit.status !== 'packed') { flash('error', `${barcode} is ${unit.status} — cannot stock`); return }

      // SKU-lock: the column holds one SKU (unless it's a mixed row). If it already has one, the piece must match.
      if (!col.mixed && col.sku && pieceSku && pieceSku !== col.sku) {
        flash('error', `Wrong SKU — row ${col.column_code} holds ${col.sku}, this is ${pieceSku}`)
        return
      }

      // Max check: soft warn (or hard block if enforce_max).
      if (col.max_qty != null && countInColumn >= col.max_qty) {
        if (col.enforce_max) { flash('error', `Row ${col.column_code} full (${col.max_qty}). Wrong row?`); return }
        flash('warn', `Over max (${col.max_qty}) — are you at the right row?`)
        // soft: fall through and still add
      }

      const now = new Date().toISOString()
      const { error: upErr } = await supabase.from('packed_units').update({
        status: 'stocked', stocked_at: now, column_code: col.column_code,
      }).eq('id', unit.id).eq('status', 'packed')
      if (upErr) throw upErr

      // First piece into an empty column locks its SKU (mixed rows never lock).
      if (!col.mixed && !col.sku && pieceSku) {
        await supabase.from('stock_columns').update({ sku: pieceSku }).eq('id', col.id)
        setCol(prev => prev ? { ...prev, sku: pieceSku } : prev)
      }

      await supabase.from('stock_movements').insert({ barcode, column_code: col.column_code, direction: 'in', sku: pieceSku || col.sku || null, bypassed: false, by_email: userEmail || null })

      setScanned(prev => [{ barcode, unitId: unit.id }, ...prev])
      setCountInColumn(n => n + 1)
      flash('success', `Added ${barcode} to ${col.column_code}`)

      // Every-N reminder.
      sinceRemindRef.current += 1
      if (sinceRemindRef.current >= REMIND_EVERY) { sinceRemindRef.current = 0; setRemindAck(true) }
    } catch (e) {
      flash('error', 'Error: ' + (e as Error).message)
    } finally {
      processingRef.current = false
    }
  }, [col, countInColumn, supabase, userEmail])

  async function undoScan(item: ScannedItem) {
    try {
      // A put-away only loses its row; a fresh stock-in goes back to packed.
      const patch = item.putaway ? { column_code: null } : { status: 'packed', stocked_at: null, column_code: null }
      const { error } = await supabase.from('packed_units').update(patch).eq('id', item.unitId).eq('status', 'stocked')
      if (error) throw error
      setScanned(prev => prev.filter(s => s.unitId !== item.unitId))
      setCountInColumn(n => Math.max(0, n - 1))
      flash('warn', item.putaway ? `Undone: ${item.barcode} still in stock, no row` : `Undone: ${item.barcode} back to packed`)
    } catch (e) {
      flash('error', 'Undo error: ' + (e as Error).message)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14, maxWidth: 520 }}>
      <ScanHeader title="Put in a row" count={scanned.length} countLabel="added" />

      <ScanResult result={lastResult} />

      {cameraOn && (
        <div>
          <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 6 }}>Camera — scanning: <b style={{ color: 'var(--accent)' }}>{col ? 'boxes (or another row label)' : 'the row label'}</b></div>
          <BarcodeScanner onScan={processScan} onClose={() => setCameraOn(false)} />
        </div>
      )}

      {/* STEP 1 — the row */}
      {!col ? (
        <ScanStep n={1} state="active" title="Scan the row" hint="The barcode on the row's 4×6 label, e.g. K-01">
          <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="Scan or type row label" cameraOn={cameraOn} onCamera={() => setCameraOn(c => !c)} />
        </ScanStep>
      ) : (
        <ScanStep n={1} state="done" title="Row">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 2 }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, fontSize: 22 }}><MapPin size={15} style={{ verticalAlign: -2, marginRight: 4 }} />{col.column_code}</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text2)' }}>{countInColumn}{col.max_qty != null && <span style={{ color: 'var(--text3)' }}> / {col.max_qty}</span>} in row</span>
            <button onClick={() => { setCol(null); setScanned([]); flash('warn', 'Row closed') }} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--accent)', textDecoration: 'underline', cursor: 'pointer', fontSize: 12, padding: 0 }}>change row</button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 4 }}>
            {col.mixed ? 'Mixed SKUs' : col.sku ? <>Only <b style={{ fontFamily: 'var(--font-mono)' }}>{col.sku}</b></> : 'Empty — the first box sets the SKU'}{col.require_frame ? ' · boxes must be linked to a frame' : ''}
          </div>
        </ScanStep>
      )}

      {/* STEP 2 — the boxes (locked until a row is open) */}
      {!col ? (
        <ScanStep n={2} state="locked" title="Scan each box" hint="Scan a row first" />
      ) : (
        <ScanStep n={2} state="active" title="Scan each box" hint="Scanning another row label switches rows">
          <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="Scan or type box barcode" cameraOn={cameraOn} onCamera={() => setCameraOn(c => !c)} />
        </ScanStep>
      )}

      <ScanSessionList title="Added this session" emptyText="Nothing added yet"
        items={scanned.map(s => ({ key: s.unitId, main: s.barcode, tag: s.putaway ? 'was in stock' : undefined }))}
        onUndo={k => { const it = scanned.find(s => s.unitId === k); if (it) void undoScan(it) }} />

      {/* Close-previous confirm */}
      {pendingColumn && (
        <div style={{ position: 'fixed' as const, inset: 0, zIndex: 500, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => setPendingColumn(null)}>
          <div onClick={e => e.stopPropagation()} style={{ width: 'min(360px,94vw)', background: 'var(--surface)', borderRadius: 14, padding: 18 }}>
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>Switch row?</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 16 }}>Close <b style={{ fontFamily: 'DM Mono' }}>{col?.column_code}</b> and open <b style={{ fontFamily: 'DM Mono' }}>{pendingColumn.column_code}</b>{pendingColumn.sku ? ` (${pendingColumn.sku})` : ''}?</div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setPendingColumn(null)} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>Cancel</button>
              <button onClick={confirmSwitch} style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>Open {pendingColumn.column_code}</button>
            </div>
          </div>
        </div>
      )}

      {/* Every-N reminder */}
      {remindAck && col && (
        <div style={{ position: 'fixed' as const, inset: 0, zIndex: 500, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: 'min(340px,94vw)', background: 'var(--surface)', borderRadius: 14, padding: 18, textAlign: 'center' as const }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Still on {col.column_code}?</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 16 }}>You&apos;ve added {REMIND_EVERY} boxes. Confirm you&apos;re still at this row, or scan the correct row label.</div>
            <button onClick={() => setRemindAck(false)} style={{ width: '100%', padding: '10px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>Yes, still {col.column_code}</button>
          </div>
        </div>
      )}
    </div>
  )
}
