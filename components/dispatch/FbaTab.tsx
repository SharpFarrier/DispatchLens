'use client'
// Warehouse › Dispatch › FBA — send boxes to an Amazon FBA shipment with 3 scans per box:
//   1. Amazon box label (FBA…U000012) — unique per box, must belong to this shipment
//   2. Our box label (SW-…)          — must be in stock (or packed, stocked + sent together)
//   3. Amazon FNSKU (X00…)           — must map to the same SKU as our box
// Only when all three pass does the box move to "At FBA". Expected box count per shipment
// gives "212 of 286" and the list of missing box numbers.
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createClient } from '@/lib/supabase/client'
import { beepSuccess, beepError, beepWarn } from './scanFeedback'
import { Plus, Upload, RotateCcw, ChevronDown, ChevronUp, Lock } from 'lucide-react'
import BarcodeScanner from './BarcodeScanner'
import { ScanHeader, ScanStep, ScanInput, ScanResult, ScanSessionList, type ScanResultType } from './ScanUI'
import { parseBoxLabel, missingBoxes, compactRanges, parseInventoryReport, mapToMaster, type SkuMapRow } from '@/lib/fbaScan'

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10 }
const inp: React.CSSProperties = { padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border)', background: '#fff', color: 'var(--text)', fontSize: 13, outline: 'none', boxSizing: 'border-box', minWidth: 0 }
const btn = (kind: 'accent' | 'ghost' | 'red' = 'ghost'): React.CSSProperties => ({
  padding: '8px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
  border: kind === 'ghost' ? '1px solid var(--border)' : 'none',
  background: kind === 'accent' ? 'var(--accent)' : kind === 'red' ? 'var(--critical)' : 'var(--surface)',
  color: kind === 'ghost' ? 'var(--text2)' : '#fff',
})

interface FbaShipment { id: string; name: string; fc: string | null; status: string; created_at: string; expected_boxes: number | null; amazon_shipment_id: string | null }
interface Moved { unitId: string; barcode: string; sku: string; boxLabel: string | null; prevStatus: string }
interface Unit { id: string; barcode: string; sku: string; status: string; stocked_at: string | null; fba_box_label: string | null }

export default function FbaTab() {
  const supabase = useMemo(() => createClient(), [])
  const [shipments, setShipments] = useState<FbaShipment[]>([])
  const [activeId, setActiveId] = useState('')
  const [moved, setMoved] = useState<Moved[]>([])
  const [loading, setLoading] = useState(true)
  const [result, setResult] = useState<{ type: ScanResultType; msg: string } | null>(null)
  const [cameraOn, setCameraOn] = useState(false)

  // New shipment
  const [showNew, setShowNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [newFc, setNewFc] = useState('')
  const [newBoxes, setNewBoxes] = useState('')
  const [editBoxes, setEditBoxes] = useState<string | null>(null)

  // 3-step scan state
  const [label, setLabel] = useState<{ raw: string; shipmentId: string; boxNo: number } | null>(null)
  const [unit, setUnit] = useState<Unit | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)

  // FNSKU list
  const [fnCount, setFnCount] = useState<number | null>(null)
  const [fnOpen, setFnOpen] = useState(false)
  const [fnPreview, setFnPreview] = useState<ReturnType<typeof mapToMaster> | null>(null)
  const [fnErr, setFnErr] = useState<string | null>(null)
  const [fnBusy, setFnBusy] = useState(false)
  const [oneFn, setOneFn] = useState('')
  const [oneSku, setOneSku] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const active = shipments.find(s => s.id === activeId) || null
  const step: 1 | 2 | 3 = !label ? 1 : !unit ? 2 : 3

  const flash = (type: ScanResultType, msg: string) => {
    setResult({ type, msg })
    if (type === 'success') beepSuccess(); else if (type === 'warn') beepWarn(); else beepError()
  }
  const resetSteps = () => { setLabel(null); setUnit(null); setTimeout(() => inputRef.current?.focus(), 50) }

  const loadShipments = useCallback(async () => {
    const { data } = await supabase.from('fba_shipments').select('*').eq('status', 'open').order('created_at', { ascending: false })
    setShipments((data as FbaShipment[]) || [])
    const { count } = await supabase.from('fba_fnsku_map').select('fnsku', { count: 'exact', head: true })
    setFnCount(count ?? 0)
    setLoading(false)
  }, [supabase])
  useEffect(() => { void loadShipments() }, [loadShipments])

  useEffect(() => {
    if (!activeId) return
    let gone = false
    ;(async () => {
      const { data } = await supabase.from('packed_units').select('id, barcode, sku, fba_box_label')
        .eq('fba_shipment_id', activeId).eq('status', 'fba').order('fba_scanned_at', { ascending: false })
      if (gone) return
      setMoved(((data as { id: string; barcode: string; sku: string; fba_box_label: string | null }[]) || [])
        .map(u => ({ unitId: u.id, barcode: u.barcode, sku: u.sku, boxLabel: u.fba_box_label, prevStatus: 'stocked' })))
      setLabel(null); setUnit(null); setResult(null)
    })()
    return () => { gone = true }
  }, [activeId, supabase])

  const boxNos = useMemo(() => moved.map(m => m.boxLabel ? parseBoxLabel(m.boxLabel)?.boxNo : undefined).filter((n): n is number => !!n), [moved])
  const missing = useMemo(() => missingBoxes(boxNos, active?.expected_boxes), [boxNos, active?.expected_boxes])
  const perSku = useMemo(() => {
    const m: Record<string, number> = {}
    for (const s of moved) m[s.sku] = (m[s.sku] || 0) + 1
    return Object.entries(m).sort((a, b) => a[0].localeCompare(b[0]))
  }, [moved])

  // ── shipments ──
  const createShipment = async () => {
    const name = newName.trim()
    const n = parseInt(newBoxes, 10)
    if (!name) { flash('error', 'Enter the shipment name / Amazon shipment ID'); return }
    if (!n || n < 1) { flash('error', 'Enter the expected number of boxes (from Seller Central)'); return }
    const { data: auth } = await supabase.auth.getUser()
    const { data, error } = await supabase.from('fba_shipments').insert({
      name, fc: newFc.trim() || null, expected_boxes: n, created_by_email: auth?.user?.email ?? null,
    }).select().single()
    if (error) { flash('error', 'Error: ' + error.message); return }
    const row = data as FbaShipment
    setShipments(p => [row, ...p]); setActiveId(row.id)
    setShowNew(false); setNewName(''); setNewFc(''); setNewBoxes('')
    flash('success', `Shipment "${row.name}" created — ${n} boxes expected`)
  }
  const saveExpected = async () => {
    if (!active || editBoxes === null) return
    const n = parseInt(editBoxes, 10)
    if (!n || n < 1) { flash('error', 'Expected boxes must be a number'); return }
    const { error } = await supabase.from('fba_shipments').update({ expected_boxes: n }).eq('id', active.id)
    if (error) { flash('error', 'Error: ' + error.message); return }
    setShipments(p => p.map(s => s.id === active.id ? { ...s, expected_boxes: n } : s)); setEditBoxes(null)
  }
  const closeShipment = async () => {
    if (!active) return
    const short = active.expected_boxes ? active.expected_boxes - moved.length : 0
    const msg = short > 0
      ? `Only ${moved.length} of ${active.expected_boxes} boxes are scanned (${short} missing). Close the shipment anyway?`
      : `Close "${active.name}"? It will leave this list.`
    if (!window.confirm(msg)) return
    const { error } = await supabase.from('fba_shipments').update({ status: 'closed', closed_at: new Date().toISOString() }).eq('id', active.id)
    if (error) { flash('error', 'Error: ' + error.message); return }
    setShipments(p => p.filter(s => s.id !== active.id)); setActiveId(''); setMoved([])
    flash('success', `Closed "${active.name}"`)
  }

  // ── the 3 scans ──
  const processScan = useCallback(async (raw: string) => {
    const code = (raw || '').trim()
    if (!code || busyRef.current) return
    if (!active) { flash('error', 'Select or create an FBA shipment first'); return }
    busyRef.current = true
    try {
      if (step === 1) {
        const p = parseBoxLabel(code)
        if (!p) { flash('error', `${code} is not an Amazon box label (FBA…U000001)`); return }
        if (active.amazon_shipment_id && p.shipmentId !== active.amazon_shipment_id) {
          flash('error', `Box label is from shipment ${p.shipmentId} — this shipment is ${active.amazon_shipment_id}`); return
        }
        if (active.expected_boxes && p.boxNo > active.expected_boxes) {
          flash('error', `Box ${p.boxNo} is more than the ${active.expected_boxes} boxes expected — check the count`); return
        }
        const { data: used } = await supabase.from('packed_units').select('barcode').eq('fba_box_label', code.toUpperCase()).maybeSingle()
        if (used) { flash('error', `Amazon box ${p.boxNo} is already on ${(used as { barcode: string }).barcode}`); return }
        setLabel({ raw: code.toUpperCase(), ...p })
        flash('success', `Amazon box ${p.boxNo}${active.expected_boxes ? ` of ${active.expected_boxes}` : ''} — now scan our box label`)
        return
      }
      if (step === 2) {
        if (parseBoxLabel(code)) { flash('warn', 'That is an Amazon label — scan OUR box label (SW-…)'); return }
        const { data: u, error } = await supabase.from('packed_units').select('id, barcode, sku, status, stocked_at, fba_box_label').eq('barcode', code).maybeSingle()
        if (error) throw error
        if (!u) { flash('error', `${code} not found`); return }
        const uu = u as Unit
        if (uu.status === 'fba') { flash('error', `${code} is already at FBA`); return }
        if (uu.status !== 'stocked' && uu.status !== 'packed') { flash('error', `${code} is ${uu.status} — only stocked or packed boxes can go to FBA`); return }
        setUnit(uu)
        flash('success', `${uu.barcode} · ${uu.sku} — now scan the FNSKU`)
        return
      }
      // step 3 — FNSKU must map to the same SKU as our box
      const fn = code.toUpperCase()
      const u = unit as Unit, l = label as NonNullable<typeof label>
      const { data: m } = await supabase.from('fba_fnsku_map').select('master_sku, amazon_sku').eq('fnsku', fn).maybeSingle()
      if (!m) { flash('error', `FNSKU ${fn} is not in the FNSKU list — add it first (FNSKU list below)`); return }
      const mm = m as { master_sku: string | null; amazon_sku: string | null }
      if (!mm.master_sku) { flash('error', `FNSKU ${fn} (${mm.amazon_sku || '?'}) has no SKU linked — fix it in the FNSKU list`); return }
      if (mm.master_sku !== u.sku) { flash('error', `WRONG LABEL — FNSKU is ${mm.master_sku}, box ${u.barcode} is ${u.sku}. Not moved.`); return }

      const now = new Date().toISOString()
      const { data: flipped, error: upErr } = await supabase.from('packed_units').update({
        status: 'fba', fba_shipment_id: active.id, fba_scanned_at: now, fba_box_label: l.raw, fba_fnsku: fn,
        ...(u.stocked_at ? {} : { stocked_at: now }),
      }).eq('id', u.id).in('status', ['stocked', 'packed']).select('id')
      if (upErr) {
        flash('error', /duplicate|unique/i.test(upErr.message) ? `Amazon box ${l.boxNo} was just used on another box` : 'Error: ' + upErr.message)
        resetSteps(); return
      }
      if (!flipped || !flipped.length) { flash('warn', `${u.barcode} was just moved by someone else`); resetSteps(); return }
      if (!active.amazon_shipment_id) {
        await supabase.from('fba_shipments').update({ amazon_shipment_id: l.shipmentId }).eq('id', active.id)
        setShipments(p => p.map(s => s.id === active.id ? { ...s, amazon_shipment_id: l.shipmentId } : s))
      }
      const { data: auth } = await supabase.auth.getUser()
      await supabase.from('packed_unit_events').insert({
        packed_unit_id: u.id, barcode: u.barcode, from_status: u.status, to_status: 'fba',
        reason: `Sent to ${active.name} · Amazon box ${l.boxNo} (${l.raw}) · FNSKU ${fn}${u.status === 'packed' ? ' · was not stocked in; stocked + sent together' : ''}`,
        actor: auth?.user?.id ?? null,
      })
      setMoved(p => [{ unitId: u.id, barcode: u.barcode, sku: u.sku, boxLabel: l.raw, prevStatus: u.status }, ...p])
      flash('success', `Box ${l.boxNo} ✓ ${u.barcode} (${u.sku}) moved to FBA`)
      resetSteps()
    } catch (e) {
      flash('error', 'Error: ' + (e as Error).message)
    } finally {
      busyRef.current = false
    }
  }, [active, step, unit, label, supabase])

  const undo = async (unitId: string) => {
    const it = moved.find(m => m.unitId === unitId)
    if (!it) return
    const { error } = await supabase.from('packed_units').update({
      status: 'stocked', fba_shipment_id: null, fba_scanned_at: null, fba_box_label: null, fba_fnsku: null,
    }).eq('id', unitId).eq('status', 'fba')
    if (error) { flash('error', 'Undo error: ' + error.message); return }
    const { data: auth } = await supabase.auth.getUser()
    await supabase.from('packed_unit_events').insert({ packed_unit_id: unitId, barcode: it.barcode, from_status: 'fba', to_status: 'stocked',
      reason: `Undo — taken off ${active?.name || 'FBA shipment'}${it.boxLabel ? ` (Amazon box ${parseBoxLabel(it.boxLabel)?.boxNo})` : ''}`, actor: auth?.user?.id ?? null })
    setMoved(p => p.filter(m => m.unitId !== unitId))
    flash('warn', `Back to stock: ${it.barcode}`)
  }

  // ── FNSKU list ──
  const onFile = async (f: File | undefined) => {
    if (!f) return
    setFnErr(null); setFnPreview(null)
    const { rows, error } = parseInventoryReport(await f.text())
    if (error) { setFnErr(error); return }
    const { data } = await supabase.from('dispatch_sku_map').select('master_sku, amazon_sku, amazon_asin, other_sku, other_sku_2')
    setFnPreview(mapToMaster(rows, (data as SkuMapRow[]) || []))
  }
  const saveFnPreview = async () => {
    if (!fnPreview) return
    setFnBusy(true)
    const { data: auth } = await supabase.auth.getUser()
    const now = new Date().toISOString()
    const recs = fnPreview.map(r => ({ fnsku: r.fnsku, amazon_sku: r.amazonSku, asin: r.asin || null, master_sku: r.master, source: 'inventory report', updated_at: now, updated_by: auth?.user?.email ?? null }))
    let err: string | null = null
    for (let i = 0; i < recs.length; i += 500) {
      const { error } = await supabase.from('fba_fnsku_map').upsert(recs.slice(i, i + 500), { onConflict: 'fnsku' })
      if (error) { err = error.message; break }
    }
    setFnBusy(false)
    if (err) { setFnErr('Save failed: ' + err); return }
    setFnPreview(null); if (fileRef.current) fileRef.current.value = ''
    void loadShipments()
    flash('success', `FNSKU list saved — ${recs.length} FNSKUs (${recs.filter(r => r.master_sku).length} linked to our SKUs)`)
  }
  const saveOne = async () => {
    const fn = oneFn.trim().toUpperCase(), sku = oneSku.trim()
    if (!fn || !sku) return
    const { data: ps } = await supabase.from('packed_skus').select('sku').eq('sku', sku).maybeSingle()
    if (!ps) { setFnErr(`${sku} is not one of our box SKUs`); return }
    const { data: auth } = await supabase.auth.getUser()
    const { error } = await supabase.from('fba_fnsku_map').upsert({ fnsku: fn, master_sku: sku, source: 'manual', updated_at: new Date().toISOString(), updated_by: auth?.user?.email ?? null }, { onConflict: 'fnsku' })
    if (error) { setFnErr('Save failed: ' + error.message); return }
    setOneFn(''); setOneSku(''); setFnErr(null); void loadShipments()
    flash('success', `FNSKU ${fn} → ${sku} saved`)
  }

  const unmatched = fnPreview?.filter(r => !r.master) || []
  const stepState = (n: 1 | 2 | 3) => !active ? 'locked' : step === n ? 'active' : step > n ? 'done' : 'locked'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 600 }}>
      <ScanHeader title="FBA dispatch" count={moved.length} countLabel={active?.expected_boxes ? `of ${active.expected_boxes} boxes` : 'boxes'} />

      {/* Shipment */}
      <div style={{ ...card, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={activeId} onChange={e => setActiveId(e.target.value)} disabled={loading} style={{ ...inp, flex: 1, fontSize: 14 }}>
            <option value="">{loading ? 'Loading…' : '— select an FBA shipment —'}</option>
            {shipments.map(s => <option key={s.id} value={s.id}>{s.name}{s.fc ? ` · ${s.fc}` : ''}</option>)}
          </select>
          <button onClick={() => setShowNew(v => !v)} style={btn('ghost')}><Plus size={14} /> New</button>
        </div>
        {showNew && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Shipment name (as in Seller Central)" style={inp} />
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={newFc} onChange={e => setNewFc(e.target.value)} placeholder="FC, e.g. BLX1" style={{ ...inp, flex: 1 }} />
              <input value={newBoxes} onChange={e => setNewBoxes(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="Expected boxes" style={{ ...inp, width: 140 }} />
            </div>
            <button onClick={() => void createShipment()} style={{ ...btn('accent'), justifyContent: 'center' }}>Create shipment</button>
          </div>
        )}
        {active && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ fontWeight: 700 }}>{moved.length}{active.expected_boxes ? ` of ${active.expected_boxes}` : ''} scanned</span>
              {active.amazon_shipment_id && <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}><Lock size={11} style={{ verticalAlign: -1 }} /> {active.amazon_shipment_id}</span>}
              <span style={{ flex: 1 }} />
              {editBoxes === null
                ? <button onClick={() => setEditBoxes(String(active.expected_boxes ?? ''))} style={{ ...btn('ghost'), padding: '4px 9px' }}>{active.expected_boxes ? 'Edit box count' : 'Set expected boxes'}</button>
                : <span style={{ display: 'inline-flex', gap: 6 }}>
                    <input value={editBoxes} onChange={e => setEditBoxes(e.target.value.replace(/\D/g, ''))} inputMode="numeric" style={{ ...inp, width: 90, padding: '5px 8px' }} autoFocus />
                    <button onClick={() => void saveExpected()} style={{ ...btn('accent'), padding: '4px 10px' }}>Save</button>
                    <button onClick={() => setEditBoxes(null)} style={{ ...btn('ghost'), padding: '4px 10px' }}>Cancel</button>
                  </span>}
              <button onClick={() => void closeShipment()} style={{ ...btn('ghost'), padding: '4px 9px' }}>Close shipment</button>
            </div>
            {active.expected_boxes && (
              <div style={{ height: 6, borderRadius: 4, background: 'var(--bg2)', overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${Math.min(100, (moved.length / active.expected_boxes) * 100)}%`, background: 'var(--green)' }} />
              </div>
            )}
            {active.expected_boxes && missing.length > 0 && boxNos.length > 0 && (
              <div style={{ fontSize: 12, color: 'var(--text2)' }}>Missing Amazon boxes: <span style={{ fontFamily: 'var(--font-mono)' }}>{compactRanges(missing)}</span></div>
            )}
            {!active.expected_boxes && <div style={{ fontSize: 12, color: 'var(--today)' }}>Set the expected box count to see progress and missing boxes.</div>}
          </div>
        )}
      </div>

      {/* 3 steps */}
      <ScanStep n={1} state={stepState(1)} title="Scan the Amazon box label" hint={label ? `${label.raw} · box ${label.boxNo}` : 'The FBA label on the box (FBA…U000001)'}>
        {step === 1 && active && <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="Amazon box label" onCamera={() => setCameraOn(c => !c)} cameraOn={cameraOn} />}
      </ScanStep>
      <ScanStep n={2} state={stepState(2)} title="Scan our box label" hint={unit ? `${unit.barcode} · ${unit.sku}${unit.status === 'packed' ? ' · not stocked in yet' : ''}` : 'SW-… label on the same box'}>
        {step === 2 && <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="Our box label" onCamera={() => setCameraOn(c => !c)} cameraOn={cameraOn} />}
      </ScanStep>
      <ScanStep n={3} state={stepState(3)} title="Scan the FNSKU" hint={unit ? `Must be ${unit.sku}` : 'Amazon FNSKU sticker (X00…)'}>
        {step === 3 && <ScanInput inputRef={inputRef} onScan={v => void processScan(v)} placeholder="FNSKU" onCamera={() => setCameraOn(c => !c)} cameraOn={cameraOn} />}
      </ScanStep>
      {cameraOn && <BarcodeScanner onScan={v => void processScan(v)} onClose={() => setCameraOn(false)} />}
      {step > 1 && <button onClick={() => { resetSteps(); setResult(null) }} style={{ ...btn('ghost'), alignSelf: 'flex-start' }}><RotateCcw size={13} /> Start this box again</button>}
      <ScanResult result={result} />

      {/* Per-SKU tally */}
      {perSku.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text2)', padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>Per SKU</div>
          {perSku.map(([sku, n]) => (
            <div key={sku} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 12px', fontSize: 12.5, borderBottom: '1px solid var(--border)' }}>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{sku}</span><span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{n}</span>
            </div>
          ))}
        </div>
      )}

      <ScanSessionList title="In this shipment" emptyText="Nothing scanned yet" onUndo={k => void undo(k)}
        items={moved.map(m => ({ key: m.unitId, main: `${m.barcode} · ${m.sku}`, tag: m.boxLabel ? `Box ${parseBoxLabel(m.boxLabel)?.boxNo}` : undefined }))} />

      {/* FNSKU list */}
      <div style={{ ...card, padding: 12 }}>
        <button onClick={() => setFnOpen(o => !o)} style={{ border: 'none', background: 'none', padding: 0, width: '100%', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
          FNSKU list <span style={{ fontWeight: 600, color: 'var(--text3)' }}>· {fnCount ?? '…'} saved</span><span style={{ flex: 1 }} />{fnOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {fnOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>Upload Amazon&apos;s Manage FBA Inventory report (.txt or .csv). Each FNSKU is linked to our SKU through its Amazon SKU (or ASIN).</div>
            <input ref={fileRef} type="file" accept=".txt,.csv,.tsv" style={{ display: 'none' }} onChange={e => void onFile(e.target.files?.[0])} />
            <button onClick={() => fileRef.current?.click()} style={{ ...btn('ghost'), alignSelf: 'flex-start' }}><Upload size={13} /> Upload inventory report</button>
            {fnPreview && (
              <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{fnPreview.length} FNSKUs found · {fnPreview.length - unmatched.length} linked to our SKUs</div>
                {fnPreview.some(r => r.conflict) && (
                  <div style={{ fontSize: 12, color: 'var(--today)' }}>
                    Check on Amazon — linked by SKU name, but Amazon&apos;s ASIN belongs to a different SKU:
                    <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text2)', marginTop: 4 }}>
                      {fnPreview.filter(r => r.conflict).map(r => <div key={r.fnsku}>{r.amazonSku} → {r.master} (ASIN says {r.conflict})</div>)}
                    </div>
                  </div>
                )}
                {unmatched.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--critical)' }}>
                    Not linked ({unmatched.length}) — their Amazon SKU isn&apos;t in the SKU map; they&apos;ll be saved but scans will be refused until linked:
                    <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text2)', marginTop: 4, maxHeight: 120, overflowY: 'auto' }}>
                      {unmatched.map(r => <div key={r.fnsku}>{r.fnsku} · {r.amazonSku}</div>)}
                    </div>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button onClick={() => { setFnPreview(null); if (fileRef.current) fileRef.current.value = '' }} style={btn('ghost')}>Cancel</button>
                  <button disabled={fnBusy} onClick={() => void saveFnPreview()} style={btn('accent')}>{fnBusy ? 'Saving…' : `Save ${fnPreview.length} FNSKUs`}</button>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text2)', fontWeight: 600 }}>Add one:</span>
              <input value={oneFn} onChange={e => setOneFn(e.target.value)} placeholder="FNSKU (X00…)" style={{ ...inp, flex: '1 1 140px', fontFamily: 'var(--font-mono)' }} />
              <input value={oneSku} onChange={e => setOneSku(e.target.value)} placeholder="Our SKU, e.g. L1-B-BL-RF-3" style={{ ...inp, flex: '1 1 160px', fontFamily: 'var(--font-mono)' }} />
              <button onClick={() => void saveOne()} disabled={!oneFn.trim() || !oneSku.trim()} style={btn(oneFn.trim() && oneSku.trim() ? 'accent' : 'ghost')}>Save</button>
            </div>
            {fnErr && <div style={{ fontSize: 12.5, color: 'var(--critical)' }}>{fnErr}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
