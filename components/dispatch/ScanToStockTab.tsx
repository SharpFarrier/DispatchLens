'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { beepSuccess, beepError, beepWarn } from './scanFeedback'
import BarcodeScanner from './BarcodeScanner'
import { ScanHeader, ScanStep, ScanInput, ScanResult, ScanSessionList, type ScanResultType } from './ScanUI'

interface ScannedItem { barcode: string; descr: string; unitId: string }

export default function ScanToStockTab() {
  const supabase = createClient()
  const [scanned, setScanned] = useState<ScannedItem[]>([])
  const [cameraOn, setCameraOn] = useState(false)
  const [lastResult, setLastResult] = useState<{ type: ScanResultType; msg: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const processingRef = useRef(false)

  // Keep the scanner-gun input focused while the camera is off.
  useEffect(() => {
    if (!cameraOn) {
      const t = setInterval(() => {
        if (document.activeElement !== inputRef.current) inputRef.current?.focus()
      }, 800)
      return () => clearInterval(t)
    }
  }, [cameraOn])

  function flash(type: ScanResultType, msg: string) {
    setLastResult({ type, msg })
    if (type === 'success') beepSuccess()
    else if (type === 'warn') beepWarn()
    else beepError()
  }

  const processScan = useCallback(async (raw: string) => {
    const barcode = (raw || '').trim()
    if (!barcode) return
    if (processingRef.current) return
    processingRef.current = true
    try {
      const { data: unit, error } = await supabase.from('packed_units').select('*').eq('barcode', barcode).maybeSingle()
      if (error) throw error
      if (!unit) { flash('error', `${barcode} not found`); return }
      if (unit.status === 'stocked') { flash('warn', `${barcode} already in stock`); return }
      if (unit.status !== 'packed') { flash('error', `${barcode} is ${unit.status} — cannot stock`); return }
      // Row SKUs (any SKU with a box sitting in a row right now) only go into stock through
      // Store › Put in a row, so every box of that SKU has a row. Going out today → End of day.
      if (unit.sku) {
        const { count: inRows } = await supabase.from('packed_units').select('id', { count: 'exact', head: true })
          .eq('sku', unit.sku).eq('status', 'stocked').not('column_code', 'is', null)
        if ((inRows ?? 0) > 0) {
          flash('error', `${barcode} · ${unit.sku} lives in rows — stock it in Store › Put in a row. Going out today? Dispatch it from End of day.`)
          return
        }
      }

      const { error: upErr } = await supabase.from('packed_units').update({
        status: 'stocked', stocked_at: new Date().toISOString(),
      }).eq('id', unit.id).eq('status', 'packed')
      if (upErr) throw upErr

      setScanned(prev => [{ barcode, descr: unit.sku, unitId: unit.id }, ...prev])
      flash('success', `In stock: ${barcode}`)
    } catch (e) {
      flash('error', 'Error: ' + (e as Error).message)
    } finally {
      processingRef.current = false
    }
  }, [supabase])

  async function undoScan(unitId: string) {
    const item = scanned.find(s => s.unitId === unitId)
    if (!item) return
    try {
      const { error } = await supabase.from('packed_units').update({
        status: 'packed', stocked_at: null,
      }).eq('id', item.unitId).eq('status', 'stocked')
      if (error) throw error
      setScanned(prev => prev.filter(s => s.unitId !== item.unitId))
      flash('warn', `Undone: ${item.barcode} back to packed`)
    } catch (e) {
      flash('error', 'Undo error: ' + (e as Error).message)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 520 }}>
      <ScanHeader title="Scan to stock" count={scanned.length} countLabel="stocked" />

      <ScanResult result={lastResult} />

      {cameraOn && <BarcodeScanner onScan={processScan} onClose={() => setCameraOn(false)} />}

      <ScanStep n={1} state="active" title="Scan the box (SW barcode)" hint="Packed boxes only. Each scan moves the box to In stock.">
        <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="Scan or type box barcode" cameraOn={cameraOn} onCamera={() => setCameraOn(c => !c)} />
      </ScanStep>

      <ScanSessionList title="Stocked this session" emptyText="Nothing stocked yet"
        items={scanned.map(s => ({ key: s.unitId, main: s.barcode, tag: s.descr || undefined }))}
        onUndo={k => void undoScan(k)} />
    </div>
  )
}
