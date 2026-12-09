'use client'
import { useState, useEffect, useCallback, useMemo, useRef, Fragment, type ReactNode, type CSSProperties } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useExportGate } from './exportGate'
import { fetchAllRows } from './fetchAll'
import { Upload, FileText, AlertTriangle, IndianRupee, RefreshCw, Filter, ArrowUp, ArrowDown, ChevronDown, ChevronRight, X, Download, Search, Calendar, ChevronLeft } from 'lucide-react'
import {
  parseAmazonText, parseFlipkartBuffer, readFileText, readFileBuffer,
  parseRazorpayText, parseCashfreeText, parseGokwikText, detectWebsiteAggregator,
  detectCodKind, parseBluedartCodText, parseShiprocketCodCsv, parseShiprocketCodBuffer,
  type SettlementRow, type CodRow,
} from '@/lib/settlements'
import RateCardEditor from './RateCardEditor'
import PriceMaster from './PriceMaster'
import DiscountEvents from './DiscountEvents'

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }
type Tab = 'overview' | 'inbox' | 'charges' | 'ratecard' | 'prices' | 'discounts'

interface UploadRow { id: string; platform: string; file_name: string; row_count: number; dedup_ids: string[]; created_at: string; total_settled?: number | null; order_count?: number | null; deposit_date?: string | null; period_start?: string | null; period_end?: string | null }
// COD remittance files are stored as Website settlements; their line keys start with 'cod:'.
const isCodUpload = (u: { platform: string; dedup_ids?: string[] | null }) => u.platform === 'website' && (u.dedup_ids || []).some(id => String(id).startsWith('cod:'))
type FileAggMap = Record<string, { total: number; orders: number; depositDate: string | null; periodStart: string | null; periodEnd: string | null }>

function RebuildChargesButton({ supabase }: { supabase: ReturnType<typeof createClient> }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const run = async () => {
    if (busy) return
    setBusy(true); setMsg('Starting…')
    try { const n = await rebuildSettlementCharges(supabase, m => setMsg(m)); setMsg(`Done — ${n} orders' charges rebuilt.`) }
    catch (e) { setMsg('Error: ' + (e as Error).message) }
    finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {msg && <span style={{ fontSize: 12, color: busy ? 'var(--text3)' : (msg.startsWith('Error') ? 'var(--critical)' : 'var(--dispatched)') }}>{msg}</span>}
      <button onClick={run} disabled={busy} title="Recompute the precomputed per-order charges table (for the fast, filterable merged view)"
        style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: busy ? 'var(--bg2)' : 'var(--surface)', color: 'var(--text2)', cursor: busy ? 'default' : 'pointer', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' as const }}>
        <RefreshCw size={13} /> {busy ? 'Rebuilding…' : 'Rebuild charges'}
      </button>
    </div>
  )
}

export default function ReconSection() {
  const supabase = createClient()
  const [tab, setTab] = useState<Tab>('overview')
  const [uploads, setUploads] = useState<UploadRow[]>([])
  const [fileAgg, setFileAgg] = useState<FileAggMap>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [totals, setTotals] = useState<{ amazon: number; flipkart: number; website: number; cod: number; orders: number }>({ amazon: 0, flipkart: 0, website: 0, cod: 0, orders: 0 })

  const flash = (type: 'ok' | 'warn' | 'err', text: string) => setMsg({ type, text })

  const loadInbox = useCallback(async () => {
    setLoading(true)
    const { data: up } = await supabase.from('settlement_uploads').select('*').order('created_at', { ascending: false })
    const upRows = (up as UploadRow[]) || []
    setUploads(upRows)
    // Totals come straight from the stored per-file columns — no scan of settlement rows.
    const azRows = upRows.filter(u => u.platform === 'amazon')
    const fkRows = upRows.filter(u => u.platform === 'flipkart')
    const wsRows = upRows.filter(u => u.platform === 'website' && !isCodUpload(u))
    const codRows = upRows.filter(u => isCodUpload(u))
    setTotals(t => ({ ...t, amazon: azRows.reduce((s, u) => s + (u.row_count || 0), 0), flipkart: fkRows.reduce((s, u) => s + (u.row_count || 0), 0), website: wsRows.reduce((s, u) => s + (u.row_count || 0), 0), cod: codRows.reduce((s, u) => s + (u.row_count || 0), 0) }))
    // Build the per-file aggregate map from the stored columns (fallback to 0/null if an
    // older file was uploaded before these columns existed).
    const agg: FileAggMap = {}
    for (const u of upRows) {
      agg[u.file_name] = {
        total: u.total_settled ?? 0,
        orders: u.order_count ?? (u.dedup_ids?.length ?? 0),
        depositDate: u.deposit_date ?? null,
        periodStart: u.period_start ?? null,
        periodEnd: u.period_end ?? null,
      }
    }
    setFileAgg(agg)
    setLoading(false)
  }, [supabase])
  useEffect(() => { void loadInbox() }, [loadInbox])

  // Insert settlement rows in chunks (Supabase caps payload size). Loud on error.
  const insertRows = async (rows: SettlementRow[], fileName: string) => {
    const CHUNK = 300
    let inserted = 0
    for (let i = 0; i < rows.length; i += CHUNK) {
      const slice = rows.slice(i, i + CHUNK).map(r => ({
        platform: r.platform, order_id: r.order_id, order_item_code: r.order_item_code,
        sku: r.sku, amount: r.amount, transaction_type: r.transaction_type,
        amount_description: r.amount_description, dedup_key: r.dedup_key,
        settlement_date: r.settlement_date, raw: r.raw, uploaded_file: fileName,
      }))
      console.log(`[recon] inserting rows ${i}–${i + slice.length} of ${rows.length}…`)
      const { data, error, status } = await supabase.from('settlements').insert(slice).select('id')
      if (error) {
        console.error('[recon] INSERT ERROR', { status, message: error.message, details: (error as { details?: string }).details, hint: (error as { hint?: string }).hint, code: (error as { code?: string }).code })
        throw new Error(`insert failed at row ${i} (HTTP ${status}): ${error.message}${(error as { hint?: string }).hint ? ' · ' + (error as { hint?: string }).hint : ''}`)
      }
      inserted += (data?.length ?? slice.length)
      console.log(`[recon] ok, total inserted so far: ${inserted}`)
    }
    console.log(`[recon] insertRows DONE — ${inserted} rows for ${fileName}`)
    return inserted
  }

  // ── COD remittance upload ── courier statements of cash collected on delivery. Each parcel
  // becomes a Website settlement line on its order (found by AWB; Bluedart also by its REF NO),
  // so it adds up with the online advance in Charges. Deduped per parcel across all files.
  const handleCodFiles = async (files: File[]) => {
    setBusy(true); setMsg(null)
    try {
      const { data: auth } = await supabase.auth.getUser()
      const email = auth?.user?.email ?? null
      if (!auth?.user) { flash('err', 'Not signed in — reload and log in again.'); return }
      const best = new Map<string, CodRow & { file: string }>()
      let notPaid = 0, badFiles = 0
      for (const f of files) {
        try {
          let rows: CodRow[] = []
          if (/\.xlsx$/i.test(f.name)) rows = await parseShiprocketCodBuffer(await readFileBuffer(f))
          else {
            const txt = await readFileText(f)
            const kind = detectCodKind(f.name, txt)
            if (kind === 'bluedart') rows = parseBluedartCodText(txt)
            else if (kind === 'shiprocket_csv') rows = parseShiprocketCodCsv(txt, f.name)
            else { badFiles++; flash('warn', `Skipped ${f.name} — not a Bluedart or Shiprocket COD remittance file`); continue }
          }
          for (const r of rows) {
            if (r.status === 'not_paid' || !(r.remitted > 0)) { notPaid++; continue }
            const k = `cod:${r.courier}:${r.awb}`
            const cur = best.get(k)
            if (!cur || (cur.status !== 'paid' && r.status === 'paid')) best.set(k, { ...r, file: f.name })
          }
        } catch (e) { badFiles++; flash('err', `Parse failed for ${f.name}: ${(e as Error).message}`) }
      }
      const keys = [...best.keys()]
      if (!keys.length) { flash('warn', `Nothing to load${notPaid ? ` · ${notPaid} parcels not paid yet` : ''}`); return }
      // Skip parcels already loaded from an earlier file.
      const existing = new Set<string>()
      for (let i = 0; i < keys.length; i += 200) {
        const { data } = await supabase.from('settlements').select('dedup_key').in('dedup_key', keys.slice(i, i + 200))
        for (const d of (data || []) as { dedup_key: string }[]) existing.add(d.dedup_key)
      }
      const fresh = [...best.entries()].filter(([k]) => !existing.has(k))
      // AWB → order. Bluedart quotes our order number in REF NO, used when the AWB isn't on file.
      const awbs = [...new Set(fresh.map(([, r]) => r.awb))]
      const orderByAwb: Record<string, string> = {}
      for (let i = 0; i < awbs.length; i += 200) {
        const { data } = await supabase.from('dispatch_orders').select('order_id, tracking_number').in('tracking_number', awbs.slice(i, i + 200))
        for (const d of (data || []) as { order_id: string; tracking_number: string }[]) orderByAwb[String(d.tracking_number).trim()] = d.order_id
      }
      const refs = [...new Set(fresh.map(([, r]) => r.ref).filter((x): x is string => !!x && !orderByAwb[x]))]
      const knownRef = new Set<string>()
      for (let i = 0; i < refs.length; i += 200) {
        const { data } = await supabase.from('dispatch_orders').select('order_id').in('order_id', refs.slice(i, i + 200))
        for (const d of (data || []) as { order_id: string }[]) knownRef.add(d.order_id)
      }
      let unmatched = 0, total = 0
      const byFile = new Map<string, SettlementRow[]>()
      for (const [k, r] of fresh) {
        const oid = orderByAwb[r.awb] || (r.ref && knownRef.has(r.ref) ? r.ref : null)
        if (!oid) unmatched++
        total += r.remitted
        const row: SettlementRow = {
          platform: 'website', order_id: oid, order_item_code: null, sku: null, amount: r.remitted,
          transaction_type: 'COD remittance', amount_description: 'cod', dedup_key: k,
          settlement_date: r.remittedOn || r.delivered,
          raw: { _courier: r.courier, _awb: r.awb, _ref: r.ref, _cod: r.cod, _status: r.status, _utr: r.utr, _delivered: r.delivered, _remitted_on: r.remittedOn, _entity: r.entity },
        }
        ;(byFile.get(r.file) ?? byFile.set(r.file, []).get(r.file)!).push(row)
      }
      for (const [fileName, rows] of byFile) {
        await insertRows(rows, fileName)
        const { error: upErr } = await supabase.from('settlement_uploads').insert({
          platform: 'website', file_name: fileName, dedup_ids: rows.map(r => r.dedup_key), row_count: rows.length, uploaded_by_email: email,
          total_settled: rows.reduce((s, r) => s + r.amount, 0), order_count: new Set(rows.map(r => r.order_id).filter(Boolean)).size,
          deposit_date: rows.map(r => r.settlement_date).filter(Boolean).sort().pop() ?? null, period_start: null, period_end: null,
        })
        if (upErr) throw new Error(`COD loaded but file registry failed: ${upErr.message}`)
      }
      flash(fresh.length ? 'ok' : 'warn',
        `COD remittance: ${fresh.length.toLocaleString()} parcels loaded (₹${Math.round(total).toLocaleString('en-IN')})` +
        `${existing.size ? ` · ${existing.size} already loaded` : ''}${unmatched ? ` · ${unmatched} not found in DispatchLens` : ''}` +
        `${notPaid ? ` · ${notPaid} not paid yet (skipped)` : ''}${badFiles ? ` · ${badFiles} file(s) skipped` : ''}`)
      await loadInbox()
    } catch (e) {
      flash('err', 'Error: ' + (e as Error).message)
    } finally { setBusy(false) }
  }

  const handleFiles = async (platform: 'amazon' | 'flipkart' | 'website' | 'cod', files: File[]) => {
    console.log('[recon] handleFiles called', { platform, count: files?.length })
    if (!files || !files.length) { console.log('[recon] no files'); return }
    if (platform === 'cod') { await handleCodFiles(files); return }
    setBusy(true); setMsg(null)
    try {
      const { data: auth, error: authErr } = await supabase.auth.getUser()
      const email = auth?.user?.email ?? null
      console.log('[recon] auth user:', email, authErr ? `(authErr: ${authErr.message})` : '')
      if (!auth?.user) {
        flash('err', 'Not signed in (no auth session) — settlement insert would be blocked by RLS. Try reloading / re-logging in.')
        setBusy(false); return
      }
      // Existing dedup ids across all prior uploads for this platform.
      const priorIds = new Set<string>()
      uploads.filter(u => u.platform === platform && !isCodUpload(u)).forEach(u => (u.dedup_ids || []).forEach(id => priorIds.add(String(id))))

      let filesLoaded = 0, filesSkipped = 0, rowsLoaded = 0
      for (const f of files) {
        console.log('[recon] processing file:', f.name, f.size, 'bytes')
        let parsed
        try {
          if (platform === 'amazon') {
            if (!/\.(txt|csv|tsv)$/i.test(f.name)) { flash('warn', `Skipped ${f.name} — expected a .txt/.csv/.tsv flat-file`); continue }
            parsed = parseAmazonText(await readFileText(f))
          } else if (platform === 'flipkart') {
            if (!/\.xlsx$/i.test(f.name)) { flash('warn', `Skipped ${f.name} — expected a .xlsx`); continue }
            parsed = await parseFlipkartBuffer(await readFileBuffer(f))
          } else {
            // Website payments — a CSV from an aggregator. Auto-detect Razorpay vs Cashfree.
            if (!/\.csv$/i.test(f.name)) { flash('warn', `Skipped ${f.name} — expected a .csv from Razorpay or Cashfree`); continue }
            const txt = await readFileText(f)
            const agg = detectWebsiteAggregator(txt)
            if (agg === 'razorpay') parsed = parseRazorpayText(txt)
            else if (agg === 'cashfree') parsed = parseCashfreeText(txt)
            else if (agg === 'gokwik') parsed = parseGokwikText(txt)
            else { flash('warn', `Skipped ${f.name} — couldn't tell if it's a Razorpay, Cashfree or GoKwik export (unrecognized columns)`); continue }
            console.log('[recon] website aggregator detected:', agg)
          }
        } catch (pe) {
          console.error('[recon] PARSE ERROR', pe)
          flash('err', `Parse failed for ${f.name}: ${(pe as Error).message}`)
          continue
        }
        console.log('[recon] parsed', { rows: parsed.rows.length, dedupIds: parsed.dedupIds.length })

        const fileIds = parsed.dedupIds.map(String)
        const allDup = fileIds.length > 0 && fileIds.every(id => priorIds.has(id))
        if (allDup) { filesSkipped++; flash('warn', `${f.name}: already uploaded — skipped`); continue }

        const insertedCount = await insertRows(parsed.rows, f.name)
        console.log('[recon] inserting settlement_uploads registry row…')
        // Precompute per-file totals now, so the inbox never has to re-scan all settlement rows.
        const orderSet = new Set<string>()
        let totalSettled = 0
        let depositDate: string | null = null
        let periodStart: string | null = null
        let periodEnd: string | null = null
        for (const r of parsed.rows) {
          totalSettled += r.amount || 0
          if (r.order_id) orderSet.add(r.order_id)
          if (!depositDate && r.settlement_date) depositDate = r.settlement_date
          const raw = (r.raw || {}) as Record<string, unknown>
          if (!periodStart && raw['settlement-start-date']) periodStart = String(raw['settlement-start-date'])
          if (!periodEnd && raw['settlement-end-date']) periodEnd = String(raw['settlement-end-date'])
        }
        const { error: upErr } = await supabase.from('settlement_uploads').insert({
          platform, file_name: f.name, dedup_ids: fileIds, row_count: parsed.rows.length, uploaded_by_email: email,
          total_settled: totalSettled, order_count: orderSet.size, deposit_date: depositDate, period_start: periodStart, period_end: periodEnd,
        })
        if (upErr) { console.error('[recon] settlement_uploads insert error', upErr); throw new Error(`file loaded (${insertedCount} rows) but registry insert failed: ${upErr.message}`) }

        fileIds.forEach(id => priorIds.add(id))
        filesLoaded++; rowsLoaded += parsed.rows.length
      }
      if (filesLoaded) flash('ok', `Loaded ${filesLoaded} file(s), ${rowsLoaded.toLocaleString()} settlement rows${filesSkipped ? ` · skipped ${filesSkipped} duplicate` : ''}`)
      else if (filesSkipped) flash('warn', `All ${filesSkipped} file(s) were duplicates — nothing loaded`)
      else flash('warn', 'Nothing was loaded (no rows parsed). Check the file format.')
      await loadInbox()
    } catch (e) {
      console.error('[recon] handleFiles fatal', e)
      flash('err', 'Error: ' + (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const bannerStyle = msg?.type === 'ok' ? { color: 'var(--dispatched)', bg: 'var(--dispatched-bg)', bd: '#bbf7d0' }
    : msg?.type === 'warn' ? { color: 'var(--today)', bg: 'var(--today-bg)', bd: '#fed7aa' }
    : { color: 'var(--critical)', bg: 'var(--critical-bg)', bd: '#fecaca' }

  return (
    <div style={{ maxWidth: 1280 }}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 18 }}>
        {(['overview', 'inbox', 'charges', 'ratecard', 'prices', 'discounts'] as Tab[]).map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '8px 16px', borderRadius: 8, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 13, fontWeight: 700,
            background: tab === t ? 'var(--accent)' : 'var(--surface)', color: tab === t ? '#fff' : 'var(--text2)',
          }}>{t === 'overview' ? 'Overview' : t === 'inbox' ? 'Settlement Inbox' : t === 'charges' ? 'Charges' : t === 'ratecard' ? 'Rate Card' : t === 'prices' ? 'Price Master' : 'Discounts'}</button>
        ))}
        <button onClick={() => loadInbox()} style={{ marginLeft: 'auto', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', cursor: 'pointer', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
          <RefreshCw size={13} /> Refresh
        </button>
        <RebuildChargesButton supabase={supabase} />
      </div>

      {!loading && <FreshnessStrip uploads={uploads} />}

      {msg && (
        <div style={{ marginBottom: 16, borderRadius: 8, border: `1px solid ${bannerStyle.bd}`, background: bannerStyle.bg, color: bannerStyle.color, padding: '10px 14px', fontSize: 13, fontWeight: 600 }}>
          {msg.text}
        </div>
      )}

      {tab === 'overview' ? (
        <ReconOverview />
      ) : tab === 'inbox' ? (
        <InboxView uploads={uploads} totals={totals} fileAgg={fileAgg} loading={loading} busy={busy} onFiles={handleFiles} />
      ) : tab === 'charges' ? (
        <ChargesView />
      ) : tab === 'ratecard' ? (
        <RateCardEditor />
      ) : tab === 'prices' ? (
        <PriceMaster />
      ) : (
        <DiscountEvents />
      )}
    </div>
  )
}

// ── Data freshness: how far each payment source is loaded, so gaps show before they skew the numbers ──
type SourceKey = 'Amazon' | 'Flipkart' | 'Razorpay' | 'Cashfree' | 'GoKwik' | 'Bluedart COD' | 'Shiprocket COD'
const SOURCES: SourceKey[] = ['Amazon', 'Flipkart', 'Razorpay', 'Cashfree', 'GoKwik', 'Bluedart COD', 'Shiprocket COD']
export function sourceOf(u: UploadRow): SourceKey | null {
  if (u.platform === 'amazon') return 'Amazon'
  if (u.platform === 'flipkart') return 'Flipkart'
  if (u.platform !== 'website') return null
  const ids = u.dedup_ids || []
  if (isCodUpload(u)) {
    const c = String(ids.find(id => String(id).startsWith('cod:')) || '').split(':')[1] || ''
    if (/shiprocket/i.test(c) || /shiprocket|src/i.test(u.file_name)) return 'Shiprocket COD'
    return 'Bluedart COD'
  }
  const f = u.file_name.toLowerCase()
  if (f.includes('gokwik')) return 'GoKwik'
  if (f.includes('razorpay') || ids.some(id => String(id).startsWith('pay_'))) return 'Razorpay'
  if (f.includes('cashfree') || ids.some(id => /^\d+$/.test(String(id)))) return 'Cashfree'
  return 'GoKwik'
}
// Accepts "05.11.2026 11:19:01 UTC", "2026-11-04", "2026-07-31 23:59:42", "28-JUL-26", "4/11/2026".
export function parseAnyDate(v: string | null | undefined): Date | null {
  if (!v) return null
  const s = String(v).trim()
  let m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})/); if (m) return new Date(+m[3], +m[2] - 1, +m[1])
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return new Date(+m[1], +m[2] - 1, +m[3])
  m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})/)
  if (m) { const mi = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase()); if (mi >= 0) return new Date(m[3].length === 2 ? 2000 + +m[3] : +m[3], mi, +m[1]) }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return new Date(+m[3], +m[2] - 1, +m[1])
  return null
}
// Pick the latest real date from a file's payment dates. Slash dates are day/month unless the file
// shows a value that can only be month/day (second number above 12).
export function latestDate(values: (string | null | undefined)[]): Date | null {
  const vals = values.filter(Boolean).map(v => String(v).trim())
  const mdy = vals.some(v => { const m = v.match(/^(\d{1,2})\/(\d{1,2})\/\d{4}/); return !!m && +m[2] > 12 })
  let best: Date | null = null
  for (const v of vals) {
    let d: Date | null
    const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
    if (m) { const [a, b] = mdy ? [+m[2], +m[1]] : [+m[1], +m[2]]; d = b >= 1 && b <= 12 && a >= 1 && a <= 31 ? new Date(+m[3], b - 1, a) : null }
    else d = parseAnyDate(v)
    if (d && !isNaN(d.getTime()) && (!best || d > best)) best = d
  }
  return best
}
type WebLine = { amount_description: string | null; settlement_date: string | null; uploaded_file: string | null; courier: string | null }
export function webSource(l: WebLine): SourceKey | null {
  const a = (l.amount_description || '').toLowerCase()
  if (a === 'razorpay') return 'Razorpay'
  if (a === 'cashfree') return 'Cashfree'
  if (a === 'gokwik') return 'GoKwik'
  if (a === 'cod') return /shiprocket/i.test(l.courier || '') ? 'Shiprocket COD' : 'Bluedart COD'
  return null
}
export function freshness(uploads: UploadRow[], web: WebLine[], now = new Date()) {
  // Website gateways and COD: latest payment date actually loaded, worked out per file (date formats differ by file).
  const webCov: Partial<Record<SourceKey, Date>> = {}
  const byFile = new Map<string, WebLine[]>()
  for (const l of web) { const k = `${webSource(l)}|${l.uploaded_file || ''}`; (byFile.get(k) ?? byFile.set(k, []).get(k)!).push(l) }
  for (const [k, lines] of byFile) {
    const src = k.split('|')[0] as SourceKey; const d = latestDate(lines.map(l => l.settlement_date))
    if (d && (!webCov[src] || d > webCov[src]!)) webCov[src] = d
  }
  return SOURCES.map(src => {
    const ups = uploads.filter(u => (u.row_count || 0) > 0 && sourceOf(u) === src)
    const cov = src === 'Amazon' || src === 'Flipkart'
      ? ups.map(u => parseAnyDate(src === 'Amazon' ? (u.period_end || u.deposit_date) : u.deposit_date)).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] || null
      : webCov[src] || null
    const last = ups.map(u => u.created_at).sort().pop() || null
    const lag = cov ? Math.max(0, Math.floor((now.getTime() - cov.getTime()) / 86400000)) : null
    return { src, files: ups.length, cov, last, lag }
  })
}

function FreshnessStrip({ uploads }: { uploads: UploadRow[] }) {
  const supabase = createClient()
  const [web, setWeb] = useState<WebLine[] | null>(null)
  useEffect(() => {
    let off = false
    fetchAllRows<WebLine>((f, t) => supabase.from('settlements').select('amount_description, settlement_date, uploaded_file, courier:raw->>_courier')
      .eq('platform', 'website').order('id').range(f, t)).then(rows => { if (!off) setWeb(rows) })
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploads.length])
  if (!web) return null
  const rows = freshness(uploads, web)
  const fmt = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  const behind = rows.filter(r => r.lag == null || r.lag > 10).length
  return (
    <div style={{ ...card, padding: '12px 14px', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>Data loaded up to</span>
        <span style={{ fontSize: 12, color: behind ? 'var(--critical)' : 'var(--text3)' }}>
          {behind ? `${behind} source${behind === 1 ? ' is' : 's are'} more than 10 days behind. Orders after these dates will look unpaid until the files are uploaded.` : 'All sources are up to date.'}
        </span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
        {rows.map(r => {
          const tone = r.lag == null ? 'r' : r.lag > 20 ? 'r' : r.lag > 10 ? 'a' : 'g'
          const c = tone === 'g' ? { bg: 'var(--dispatched-bg)', fg: 'var(--dispatched)' } : tone === 'a' ? { bg: 'var(--today-bg)', fg: 'var(--today)' } : { bg: 'var(--critical-bg)', fg: 'var(--critical)' }
          return (
            <div key={r.src} title={r.last ? `${r.files} file${r.files === 1 ? '' : 's'} · last uploaded ${new Date(r.last).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : 'Nothing uploaded yet'}
              style={{ borderRadius: 8, padding: '8px 10px', background: c.bg }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)' }}>{r.src}</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: c.fg, fontFamily: 'var(--font-mono)' }}>{r.cov ? fmt(r.cov) : 'Never'}</div>
              <div style={{ fontSize: 11.5, color: c.fg }}>{r.lag == null ? 'no files yet' : r.lag <= 1 ? 'up to date' : `${r.lag} days behind`}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── Settlement Inbox ──
function InboxView({ uploads, totals, fileAgg, loading, busy, onFiles }: {
  uploads: UploadRow[]; totals: { amazon: number; flipkart: number; website: number; cod: number }; fileAgg: FileAggMap; loading: boolean; busy: boolean;
  onFiles: (p: 'amazon' | 'flipkart' | 'website' | 'cod', f: File[]) => void
}) {
  const [detailFile, setDetailFile] = useState<{ name: string; platform: string } | null>(null)
  const money = (n: number) => Math.round(n).toLocaleString('en-IN')
  const fmtD = (d: string | null) => { if (!d) return '—'; const s = String(d); const iso = s.includes('.') && /^\d{2}\.\d{2}\.\d{4}/.test(s) ? s.slice(6,10)+'-'+s.slice(3,5)+'-'+s.slice(0,2) : s; const dt = new Date(iso.length <= 10 ? iso + 'T00:00:00' : iso); return isNaN(dt.getTime()) ? s.slice(0,10) : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }) }
  const grand = Object.values(fileAgg).reduce((sum, a) => sum + a.total, 0)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
        <UploadCard platform="amazon" label="Amazon settlement (.txt flat-file)" hint="Deduped by settlement-id" count={totals.amazon} busy={busy} onFiles={onFiles} />
        <UploadCard platform="flipkart" label="Flipkart settlement (.xlsx)" hint="Deduped by NEFT ID" count={totals.flipkart} busy={busy} onFiles={onFiles} />
        <UploadCard platform="website" label="Website payments (Razorpay / Cashfree .csv)" hint="Auto-detects aggregator · deduped by payment id" count={totals.website} busy={busy} onFiles={onFiles} />
        <UploadCard platform="cod" label="COD remittance (Bluedart / Shiprocket)" hint="Bluedart .csv · Shiprocket .csv / .xlsx · deduped by AWB" count={totals.cod} busy={busy} onFiles={onFiles} />
      </div>

      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text2)', marginBottom: 8 }}>Uploaded files</div>
        {loading ? (
          <div style={{ ...card, padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
        ) : !uploads.length ? (
          <div style={{ ...card, padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>No settlement files uploaded yet</div>
        ) : (
          <div style={{ ...card, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 900 }}>
              <thead style={{ background: 'var(--bg2)' }}>
                <tr>
                  {['Platform', 'File', 'Transaction ID(s)', 'Total settled', 'Orders', 'Deposit date', 'Period', 'Uploaded'].map(h => (
                    <th key={h} style={{ padding: '8px 12px', textAlign: h === 'Total settled' || h === 'Orders' ? 'right' : 'left', fontSize: 11, fontWeight: 700, color: 'var(--text3)', whiteSpace: 'nowrap' as const }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {uploads.map(u => {
                  const ids = u.dedup_ids || []
                  const a = fileAgg[u.file_name]
                  const idText = ids.length === 0 ? '—' : ids.length === 1 ? ids[0] : `${ids[0]} +${ids.length - 1} more`
                  return (
                  <tr key={u.id} onClick={() => setDetailFile({ name: u.file_name, platform: u.platform })} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg2)')} onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                    <td style={{ padding: '8px 12px', textTransform: 'capitalize', fontWeight: 600, color: 'var(--text)' }}>{isCodUpload(u) ? 'Website · COD' : u.platform}</td>
                    <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{u.file_name}</td>
                    <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)' }} title={ids.join(', ')}>{idText}</td>
                    <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--text)', fontWeight: 700 }}>{a ? money(a.total) : '—'}</td>
                    <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{a ? a.orders.toLocaleString() : '—'}</td>
                    <td style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text2)', whiteSpace: 'nowrap' as const }}>{a ? fmtD(a.depositDate) : '—'}</td>
                    <td style={{ padding: '8px 12px', fontSize: 11, color: 'var(--text3)', whiteSpace: 'nowrap' as const }}>{a && a.periodStart ? `${fmtD(a.periodStart)} – ${fmtD(a.periodEnd)}` : '—'}</td>
                    <td style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text3)', whiteSpace: 'nowrap' as const }}>{new Date(u.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                  </tr>
                )})}
                <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--bg2)' }}>
                  <td style={{ padding: '8px 12px', fontWeight: 700, color: 'var(--text)' }} colSpan={3}>Grand total settled</td>
                  <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 800, color: 'var(--text)' }}>{money(grand)}</td>
                  <td colSpan={4}></td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detailFile && <FileDetail file={detailFile} onClose={() => setDetailFile(null)} />}
    </div>
  )
}

// ── Settlement file drill-down: payout status summary + transaction list ──
function FileDetail({ file, onClose }: { file: { name: string; platform: string }; onClose: () => void }) {
  const supabase = createClient()
  const [loading, setLoading] = useState(true)
  const [tx, setTx] = useState<{ order_id: string; sku: string | null; type: string; net: number; matched: boolean }[]>([])
  const [summary, setSummary] = useState<{ total: number; orders: number; matched: number; unmatched: number; sales: number; refunds: number }>({ total: 0, orders: 0, matched: 0, unmatched: 0, sales: 0, refunds: 0 })

  useEffect(() => {
    (async () => {
      setLoading(true)
      // This file's settlement lines.
      const rows = await fetchAllRows<{ order_id: string | null; sku: string | null; amount: number | null; transaction_type: string | null }>((from, to) =>
        supabase.from('settlements').select('order_id, sku, amount, transaction_type').eq('uploaded_file', file.name).range(from, to))
      // Aggregate per order.
      const byOrder: Record<string, { sku: string | null; net: number; isRefund: boolean }> = {}
      for (const r of rows || []) {
        const oid = (r.order_id || '').trim()
        if (!oid) continue
        const a = byOrder[oid] || { sku: r.sku, net: 0, isRefund: false }
        a.net += r.amount || 0
        if ((r.transaction_type || '').toLowerCase() === 'refund' || (r.transaction_type || '').toLowerCase().includes('return')) a.isRefund = true
        if (!a.sku && r.sku) a.sku = r.sku
        byOrder[oid] = a
      }
      const oids = Object.keys(byOrder)
      // Which of these order-ids exist in dispatch_orders? (batch in chunks to keep the IN list sane)
      const matchedSet = new Set<string>()
      const CH = 200
      for (let i = 0; i < oids.length; i += CH) {
        const slice = oids.slice(i, i + CH)
        const { data } = await supabase.from('dispatch_orders').select('order_id').in('order_id', slice)
        for (const d of (data as { order_id: string }[] | null) || []) matchedSet.add(d.order_id)
      }
      const list = oids.map(oid => ({ order_id: oid, sku: byOrder[oid].sku, type: byOrder[oid].isRefund ? 'Refund' : 'Sale', net: byOrder[oid].net, matched: matchedSet.has(oid) }))
      list.sort((a, b) => (a.matched === b.matched ? 0 : a.matched ? 1 : -1))  // unmatched first
      const total = (rows || []).reduce((s, r) => s + (r.amount || 0), 0)
      setSummary({
        total, orders: oids.length,
        matched: list.filter(t => t.matched).length,
        unmatched: list.filter(t => !t.matched).length,
        sales: list.filter(t => t.type === 'Sale').length,
        refunds: list.filter(t => t.type === 'Refund').length,
      })
      setTx(list)
      setLoading(false)
    })()
  }, [file.name, supabase])

  const money = (n: number) => Math.round(n).toLocaleString('en-IN')

  return (
    <div style={{ position: 'relative' as const, marginTop: 18, ...card, padding: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{file.name}</div>
          <div style={{ fontSize: 11, color: 'var(--text3)', textTransform: 'capitalize' as const }}>{file.platform} settlement · transactions in this payout</div>
        </div>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', display: 'inline-flex' }}><X size={18} /></button>
      </div>

      {loading ? (
        <div style={{ padding: 24, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading transactions…</div>
      ) : (
        <div style={{ padding: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div style={{ background: 'var(--bg2)', borderRadius: 8, padding: '10px 12px' }}><div style={{ fontSize: 11, color: 'var(--text3)' }}>Total settled</div><div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>{money(summary.total)}</div></div>
            <div style={{ background: 'var(--bg2)', borderRadius: 8, padding: '10px 12px' }}><div style={{ fontSize: 11, color: 'var(--text3)' }}>Orders</div><div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text)', fontFamily: 'var(--font-mono)' }}>{summary.orders.toLocaleString()}</div></div>
            <div style={{ background: 'var(--dispatched-bg)', borderRadius: 8, padding: '10px 12px' }}><div style={{ fontSize: 11, color: 'var(--dispatched)' }}>Matched to dispatch</div><div style={{ fontSize: 18, fontWeight: 800, color: 'var(--dispatched)', fontFamily: 'var(--font-mono)' }}>{summary.matched.toLocaleString()}</div></div>
            <div style={{ background: 'var(--today-bg)', borderRadius: 8, padding: '10px 12px' }}><div style={{ fontSize: 11, color: 'var(--today)' }}>Unmatched</div><div style={{ fontSize: 18, fontWeight: 800, color: 'var(--today)', fontFamily: 'var(--font-mono)' }}>{summary.unmatched.toLocaleString()}</div></div>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 10 }}>{summary.sales.toLocaleString()} sales · {summary.refunds.toLocaleString()} refunds · unmatched = order id not found in dispatch (older orders or account-level rows).</div>

          <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'auto', maxHeight: 360 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12, minWidth: 560 }}>
              <thead style={{ background: 'var(--bg2)', position: 'sticky' as const, top: 0 }}>
                <tr>{['Order ID', 'SKU', 'Type', 'Net', 'Match'].map(h => <th key={h} style={{ padding: '7px 10px', textAlign: h === 'Net' ? 'right' as const : 'left' as const, fontSize: 11, fontWeight: 700, color: 'var(--text3)' }}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {tx.map((t, i) => (
                  <tr key={t.order_id + i} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '7px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)' }}>{t.order_id}</td>
                    <td style={{ padding: '7px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>{t.sku || '—'}</td>
                    <td style={{ padding: '7px 10px', color: t.type === 'Refund' ? 'var(--today)' : 'var(--text2)' }}>{t.type}</td>
                    <td style={{ padding: '7px 10px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', color: t.net < 0 ? 'var(--critical)' : 'var(--text2)' }}>{money(t.net)}</td>
                    <td style={{ padding: '7px 10px' }}>
                      <span style={{ background: t.matched ? 'var(--dispatched-bg)' : 'var(--today-bg)', color: t.matched ? 'var(--dispatched)' : 'var(--today)', padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700 }}>{t.matched ? 'matched' : 'unmatched'}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

function UploadCard({ platform, label, hint, count, busy, onFiles }: {
  platform: 'amazon' | 'flipkart' | 'website' | 'cod'; label: string; hint: string; count: number; busy: boolean;
  onFiles: (p: 'amazon' | 'flipkart' | 'website' | 'cod', f: File[]) => void
}) {
  const inputId = `recon-upload-${platform}`
  return (
    <div style={{ ...card, padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <FileText size={15} color="var(--accent)" />
        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>{label}</span>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 12 }}>{hint} · {count.toLocaleString()} rows stored</div>
      <label htmlFor={inputId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '10px', borderRadius: 8, border: '2px dashed var(--border)', cursor: busy ? 'wait' : 'pointer', color: 'var(--text2)', fontSize: 13, fontWeight: 700, background: 'var(--bg)' }}>
        <Upload size={15} /> {busy ? 'Working…' : 'Upload file(s)'}
      </label>
      <input id={inputId} type="file" multiple accept={platform === 'amazon' ? '.txt,.csv,.tsv' : platform === 'website' ? '.csv' : platform === 'cod' ? '.csv,.txt,.xlsx' : '.xlsx'} disabled={busy}
        onChange={e => { const picked = e.target.files ? Array.from(e.target.files) : []; e.currentTarget.value = ''; onFiles(platform, picked) }} style={{ display: 'none' }} />
    </div>
  )
}

// ── Orders: dispatched orders reconciled against settlements (net-amount status) ──
type OrderStatus = 'paid' | 'notpaid' | 'refunded'
interface OrderRow {
  order_id: string
  sku: string | null
  platform: string
  order_date: string | null
  dispatched_at: string | null
  delivered_at: string | null
  payment_date: string | null
  tracking_ids: string
  tracking_status: string | null
  invoiced: number | null
  net: number
  hasRefund: boolean
  status: OrderStatus
}

interface OrdCol {
  key: string
  label: string
  type: 'text' | 'category' | 'date' | 'number'
  get: (r: OrderRow) => string | number
  render?: (r: OrderRow) => ReactNode
  align?: 'left' | 'right'
}

// ── Charge aggregation (actuals): normalize Amazon amount_description lines + Flipkart raw
//    columns into the same buckets, splitting forward vs reverse. Fees kept at BASE (pre-GST).
const cnum = (v: unknown) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
function amazonBucket(desc: string): string {
  const d = desc || ''
  if (d === 'Principal') return 'sale'
  if (d === 'Commission') return 'commission'
  if (d === 'Fixed closing fee') return 'closing'
  if (d === 'FBA Pick & Pack Fee' || d === 'FBA Weight Handling Fee') return 'fba'
  if (d === 'Product Tax' || d === 'Shipping tax') return 'productTax'
  if (d.startsWith('TCS')) return 'tcs'
  if (d.startsWith('TDS')) return 'tds'
  if (/(IGST|CGST|SGST)$/.test(d)) return 'gstOnFees'
  if (d === 'Shipping' || d === 'Shipping commission') return 'shipping'
  return 'other'
}
const FKCOL: Record<string, (r: Record<string, unknown>) => number> = {
  sale: r => cnum(r['Sale Amount (Rs.)']) + cnum(r['Total Offer Amount (Rs.)']),
  commission: r => cnum(r['Commission (Rs.)']),
  closing: r => cnum(r['Fixed Fee  (Rs.)']),
  shipping: r => cnum(r['Shipping Fee (Rs.)']) + cnum(r['Collection Fee (Rs.)']),
  fba: r => cnum(r['Pick And Pack Fee (Rs.)']),
  productTax: r => cnum(r['Taxes (Rs.)']),
  tcs: r => cnum(r['TCS (Rs.)']),
  tds: r => cnum(r['TDS (Rs.)']),
  gstOnFees: r => cnum(r['GST on MP Fees (Rs.)']),
  net: r => cnum(r['Bank Settlement Value (Rs.)  = SUM(I:Q)']),
}
export interface ChargeAgg {
  sale: number; commission: number; closing: number; shipping: number; fba: number
  productTax: number; tcs: number; tds: number; gstOnFees: number; net: number; other: number
  reverseResidual: number; returned: boolean; commissionPct: number | null
  aggregator: string | null       // Website: which payment gateway (razorpay/cashfree/gokwik)
  codReceivable: number           // Website: amount still to be collected by the courier (COD / partial-COD)
  codRemitted: number             // Website: COD the courier has paid us (remittance files)
  onlineGross: number             // Website: amount paid online through the gateway (fee applies to this only)
  detail: { label: string; amount: number }[]
}
type SettleLine = { amount: number | null; transaction_type: string | null; amount_description: string | null; raw: Record<string, unknown> | null }
function platformOfOid(oid: string): string { const t = (oid || '').trim(); if (/^\d{3}-\d{7}-\d{7}$/.test(t)) return 'Amazon'; if (t.startsWith('OD')) return 'Flipkart'; if (/^\d{4,6}$/.test(t)) return 'Website'; return 'Other' }

// Rebuild the precomputed settlement_charges table using the EXACT same aggregateCharges logic
// the live view uses, so the stored numbers match. Heavy one-time/occasional job (loads all
// orders + settlements, aggregates per order, upserts). onProgress(done,total,phase).
async function rebuildSettlementCharges(supabase: ReturnType<typeof createClient>, onProgress: (msg: string) => void): Promise<number> {
  onProgress('Loading orders…')
  const orders = await fetchAllRows<{ order_id: string; sku: string | null; barcode_sku: string | null; order_date: string | null }>((from, to) =>
    supabase.from('dispatch_orders').select('order_id, sku, barcode_sku, order_date').eq('is_dispatched', true).eq('is_cancelled', false).range(from, to))
  const meta: Record<string, { sku: string | null; order_date: string | null }> = {}
  for (const o of orders) { const k = (o.order_id || '').trim(); if (k && !meta[k]) meta[k] = { sku: o.barcode_sku || o.sku, order_date: o.order_date } }
  const oids = Object.keys(meta)
  onProgress(`Loading settlements for ${oids.length} orders…`)
  const byOrder: Record<string, { lines: SettleLine[]; payDate: string | null }> = {}
  const CH = 300
  for (let i = 0; i < oids.length; i += CH) {
    const slice = oids.slice(i, i + CH)
    const rows = await fetchAllRows<{ order_id: string | null; amount: number | null; transaction_type: string | null; amount_description: string | null; settlement_date: string | null; raw: Record<string, unknown> | null }>((from, to) =>
      supabase.from('settlements').select('order_id, amount, transaction_type, amount_description, settlement_date, raw').in('order_id', slice).range(from, to))
    for (const r of rows) {
      const k = (r.order_id || '').trim(); if (!k) continue
      if (!byOrder[k]) byOrder[k] = { lines: [], payDate: null }
      byOrder[k].lines.push({ amount: r.amount, transaction_type: r.transaction_type, amount_description: r.amount_description, raw: r.raw })
      const pd = byOrder[k].payDate
      if (r.settlement_date && (!pd || r.settlement_date > pd)) byOrder[k].payDate = r.settlement_date
    }
    onProgress(`Settlements ${Math.min(i + CH, oids.length)}/${oids.length}…`)
  }
  const chargeRows = Object.keys(byOrder).map(oid => {
    const platform = platformOfOid(oid)
    const a = aggregateCharges(platform, byOrder[oid].lines)
    const m = meta[oid] || { sku: null, order_date: null }
    return { order_id: oid, sku: m.sku, platform, order_date: m.order_date, payment_date: byOrder[oid].payDate,
      sale: a.sale, commission: a.commission, commission_pct: a.commissionPct, closing: a.closing, shipping: a.shipping,
      fba: a.fba, product_tax: a.productTax, tcs: a.tcs, tds: a.tds, gst_on_fees: a.gstOnFees, net: a.net, other: a.other,
      reverse_residual: a.reverseResidual, returned: a.returned, updated_at: new Date().toISOString() }
  })
  onProgress(`Saving ${chargeRows.length} charge rows…`)
  for (let i = 0; i < chargeRows.length; i += 500) {
    const { error } = await supabase.from('settlement_charges').upsert(chargeRows.slice(i, i + 500), { onConflict: 'order_id' })
    if (error) throw new Error('Save failed: ' + error.message)
    onProgress(`Saved ${Math.min(i + 500, chargeRows.length)}/${chargeRows.length}…`)
  }
  return chargeRows.length
}

function aggregateCharges(platform: string, lines: SettleLine[], gwRates: Record<string, number> = {}): ChargeAgg {
  const b = { sale: 0, commission: 0, closing: 0, shipping: 0, fba: 0, productTax: 0, tcs: 0, tds: 0, gstOnFees: 0, net: 0, other: 0 }
  let reverseResidual = 0, returned = false, codReceivable = 0, codRemitted = 0, onlineGross = 0, aggregator: string | null = null
  const detail: { label: string; amount: number }[] = []
  if (platform === 'Amazon') {
    for (const l of lines) {
      const tt = (l.transaction_type || '').toLowerCase()
      const amt = l.amount || 0
      detail.push({ label: `${l.amount_description || l.transaction_type || 'line'}${tt !== 'order' ? ` (${l.transaction_type})` : ''}`, amount: amt })
      if (/refund|return/.test(tt)) { returned = true; reverseResidual += amt; continue }  // only an actual refund/return marks the order returned
      if (tt === 'order') {
        const key = amazonBucket(l.amount_description || '') as keyof typeof b
        b[key] += amt; b.net += amt
      } else {
        // Other non-order deductions/credits — Promotion Deduction (promo rebate / No-Cost EMI),
        // Adjustment, Service Fee, etc. Real money that belongs in net; bucket as "other". NOT a return.
        b.other += amt; b.net += amt
      }
    }
  } else if (platform === 'Flipkart') {
    let returnNet = 0
    for (const l of lines) {
      const tt = l.transaction_type || ''
      const isReturn = /return/i.test(tt)
      const amt = l.amount || 0
      const raw = l.raw || {}
      const fwd = !isReturn || amt >= 0
      if (isReturn) returnNet += amt
      detail.push({ label: `${isReturn ? 'Return ' : ''}${amt >= 0 ? 'forward' : 'reverse'} · settlement`, amount: FKCOL.net(raw) })
      if (!fwd) { reverseResidual += FKCOL.net(raw); continue }
      for (const k of Object.keys(FKCOL) as (keyof typeof b)[]) b[k] += FKCOL[k](raw)
    }
    // Decide by the NET of all return lines, not per line. A return request raised
    // then cancelled posts a reversal that nets back to >= 0 (payment kept) — not a
    // real return. Only a net that took money back (< 0) is a genuine return.
    if (returnNet < 0) returned = true
  } else if (platform === 'Website') {
    // D2C: online prepaid via Razorpay / Cashfree. sale = gross the customer paid; commission =
    // payment-gateway fee; gstOnFees = GST on that fee; net = amount actually settled to us.
    // (Logistics cost comes later from the monthly courier bills, not the payment file.)
    for (const l of lines) {
      const raw = (l.raw || {}) as Record<string, unknown>
      const num = (v: unknown) => { const n = parseFloat(String(v ?? '')); return isNaN(n) ? 0 : n }
      const desc = (l.amount_description || '')
      if (desc === 'cod') {
        // Cash collected on delivery and remitted by the courier — no gateway fee on it.
        const amt = l.amount || 0
        b.sale += amt; b.net += amt; codRemitted += amt
        const st = String(raw['_status'] || '')
        detail.push({ label: `COD · ${raw['_courier'] || 'courier'} · ${st === 'initiated' ? 'remittance initiated' : 'remitted'}${raw['_remitted_on'] ? ` ${raw['_remitted_on']}` : ''}${raw['_utr'] ? ` · ${raw['_utr']}` : ''}`, amount: amt })
        continue
      }
      if (desc) aggregator = aggregator && aggregator !== desc ? 'mixed' : desc
      let gross = 0, fee = 0, gst = 0, net = 0
      if (desc === 'gokwik') {
        // GoKwik order report carries NO actual fee — apply the configured all-in % (incl GST)
        // as the gateway fee. gross = amount received online (full for Paid, the partial token
        // for Partial Paid); the remainder of a partial order is a COD receivable the courier
        // collects later (reconciled against the courier remittance file when we have it).
        gross = num(raw['_online_gross']) || (l.amount || 0)
        const rate = (gwRates['gokwik'] ?? 0.75) / 100   // all-in, GST-inclusive
        fee = gross * rate
        gst = 0            // fee is all-in (GST already inside the %), no separate GST line
        net = gross - fee
        codReceivable += num(raw['_cod_receivable'])
        if (gross === 0 && num(raw['_cod_receivable']) === 0) { detail.push({ label: 'gokwik · cancelled / not settled', amount: 0 }); continue }
      } else if (desc === 'cashfree') {
        gross = num(raw['_gross']); fee = num(raw['_service_charge']); gst = num(raw['_gst'])
        net = num(raw['_settlement']) || (gross - fee - gst)
      } else {
        // razorpay: raw has amount/fee/tax; the stored line `amount` is already net (captured only)
        gross = num(raw['amount']); fee = num(raw['fee']); gst = num(raw['tax'])
        net = (l.amount || 0) || (gross - fee - gst)
      }
      // A failed/zero line (l.amount === 0) contributed nothing — skip so it doesn't inflate sale.
      if ((l.amount || 0) === 0 && net === 0 && desc !== 'gokwik') { detail.push({ label: `${desc || 'gateway'} · not settled`, amount: 0 }); continue }
      b.sale += gross
      onlineGross += gross
      b.commission += fee
      b.gstOnFees += gst
      b.net += net
      const codNote = desc === 'gokwik' && num(raw['_cod_receivable']) > 0 ? ` · +₹${Math.round(num(raw['_cod_receivable']))} COD to collect` : ''
      detail.push({ label: `${desc || 'gateway'} · online ${Math.round(net)}${codNote}`, amount: net })
    }
  }
  const feeBase = platform === 'Website' ? onlineGross : b.sale
  const commissionPct = feeBase ? Math.abs(b.commission) / feeBase * 100 : null
  codReceivable = Math.max(0, codReceivable - codRemitted)
  return { ...b, reverseResidual, returned, commissionPct, aggregator, codReceivable, codRemitted, onlineGross, detail }
}

// Expected settlement from the rate card (B2). All ₹ amounts are positive fees.
export interface Expected {
  toBeChargedPct: number | null   // expected commission % (Amazon rate×1.18, Flipkart rate)
  expComm: number; expClosing: number; closingPctOfSale: number
  expGst: number; expTcs: number; expTds: number
  expNet: number | null           // "To be received"
  gap: number | null              // actual net − expected net
  flagged: boolean; reason: string | null
  reward: number | null           // commission saved during a discount event = (normal − reduced) × principal
}
export interface ChargeRow {
  qty: number
  order_id: string; sku: string | null; platform: string; order_date: string | null
  payment_date: string | null; agg: ChargeAgg | null
  bau: number | null       // listing price × qty (New Price from master sheet, else recon_prices)
  category: string | null  // from master sheet, for the rate card
  exp: Expected | null     // expected charges + gap (B2)
  dispatch_date: string | null; delivery_date: string | null
  tracking_number: string | null; tracking_status: string | null
}
type ChgCol = { key: string; label: string; type: 'text' | 'category' | 'number' | 'date'; align?: 'right'; get: (r: ChargeRow) => string | number; render?: (r: ChargeRow) => ReactNode }

// Builds one row per dispatched order in the window: settlement lines aggregated, plus the
// rate-card expectation and gap. Shared by the Charges tab and the Recon overview.
export async function loadChargeRows(supabase: ReturnType<typeof createClient>, range: { from: string | null; to: string | null }): Promise<ChargeRow[]> {
  const platformOf = platformOfOid
  const orders = await fetchAllRows<{ order_id: string; sku: string | null; barcode_sku: string | null; order_date: string | null; dispatched_at: string | null; delivered_at: string | null; tracking_number: string | null; tracking_status: string | null; taxable_value: number | null; tax_amount: number | null }>((from, to) => {
    let q = supabase.from('dispatch_orders').select('order_id, sku, barcode_sku, order_date, dispatched_at, delivered_at, tracking_number, tracking_status, taxable_value, tax_amount').eq('is_dispatched', true).eq('is_cancelled', false)
    if (range.from) q = q.gte('order_date', range.from)
    if (range.to) q = q.lte('order_date', range.to)
    return q.order('order_date', { ascending: false }).order('id', { ascending: false }).range(from, to)
  })
  // Per-order dispatch/delivery/tracking (first row per order_id).
  const ometa: Record<string, { dispatched_at: string | null; delivered_at: string | null; tracking_number: string | null; tracking_status: string | null }> = {}
  for (const o of (orders || [])) { const k = (o.order_id || '').trim(); if (k && !ometa[k]) ometa[k] = { dispatched_at: o.dispatched_at, delivered_at: o.delivered_at, tracking_number: o.tracking_number, tracking_status: o.tracking_status } }
  const oids = Array.from(new Set((orders || []).map(o => o.order_id).filter(Boolean)))
  const byOrder: Record<string, SettleLine[]> = {}
  const payDate: Record<string, string> = {}
  type SettleRow = { order_id: string | null; amount: number | null; transaction_type: string | null; amount_description: string | null; settlement_date: string | null; uploaded_file: string | null; raw: Record<string, unknown> | null }
  // Amazon lines carry no date of their own; their settlement file's deposit date is the payout date.
  const { data: upDates } = await supabase.from('settlement_uploads').select('file_name, deposit_date')
  const depositByFile: Record<string, string> = {}
  for (const u of (upDates || []) as { file_name: string; deposit_date: string | null }[]) { const d = parseAnyDate(u.deposit_date); if (d) depositByFile[u.file_name] = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const CH = 100, LIMIT = 8   // 100 order_ids per query; up to 8 queries in flight at once
  const slices: string[][] = []
  for (let i = 0; i < oids.length; i += CH) slices.push(oids.slice(i, i + CH))
  // Fetch settlement chunks in parallel (bounded concurrency) instead of sequentially —
  // the sequential loop was the Charges tab's main load cost on large windows.
  for (let i = 0; i < slices.length; i += LIMIT) {
    const results = await Promise.all(slices.slice(i, i + LIMIT).map(slice =>
      fetchAllRows<SettleRow>((from, to) =>
        supabase.from('settlements').select('order_id, amount, transaction_type, amount_description, settlement_date, uploaded_file, raw').in('order_id', slice).order('id', { ascending: true }).range(from, to))))
    for (const chunk of results) for (const r of chunk) {
      const oid = (r.order_id || '').trim(); if (!oid) continue
      ;(byOrder[oid] ??= []).push({ amount: r.amount, transaction_type: r.transaction_type, amount_description: r.amount_description, raw: r.raw })
      const pd = r.settlement_date || (r.uploaded_file ? depositByFile[r.uploaded_file] : null)
      if (pd && !payDate[oid]) payDate[oid] = pd
    }
  }
  // ONE row per unique order_id. Multi-piece orders span several dispatch_orders rows with
  // the same order_id; without deduping we'd render the order 2-5 times (duplicate rows AND
  // duplicate React keys, which makes rows stick on filter changes).
  // Pieces per order = how many dispatch_orders rows share the order_id (multi-piece orders
  // span several rows). This is the "Qty" the charges cover.
  // Website order value: each box row of a multi-box order repeats the order total, so add
  // each distinct line value once (verified on real multi-box orders against their COD).
  const valsByOid: Record<string, Set<number>> = {}
  for (const o of (orders || [])) { const k = (o.order_id || '').trim(); const v = Math.round(((o.taxable_value || 0) + (o.tax_amount || 0)) * 100) / 100; if (k && v > 0) (valsByOid[k] ??= new Set()).add(v) }
  const qtyByOid: Record<string, number> = {}
  for (const o of (orders || [])) { const k = (o.order_id || '').trim(); if (k) qtyByOid[k] = (qtyByOid[k] || 0) + 1 }

  // Listing price (BAU) per SKU, effective-dated, from recon_prices. A SKU can have
  // several dated rows (e.g. a discounted price for an event window); pick the one in
  // effect on the order's date, else the most recent. Keyed by the normalised SKU
  // (strip spaces, uppercase) so it matches order SKUs and the sheet the same way.
  const normSku = (s: string | null) => (s || '').replace(/\s+/g, '').toUpperCase()
  const { data: priceRows } = await supabase.from('recon_prices').select('sku, price, effective_from, effective_to')
  const priceBySku: Record<string, { price: number; from: string | null; to: string | null }[]> = {}
  for (const p of (priceRows || [])) {
    const k = normSku(p.sku); if (!k) continue
    ;(priceBySku[k] ??= []).push({ price: Number(p.price) || 0, from: p.effective_from ?? null, to: p.effective_to ?? null })
  }
  const bauFor = (sku: string | null, date: string | null): number | null => {
    const k = normSku(sku); if (!k) return null
    const list = priceBySku[k]; if (!list || !list.length) return null
    const d = date || ''
    const inRange = list.filter(p => (!p.from || p.from <= d) && (!p.to || p.to >= d))
    const pick = (inRange.length ? inRange : list).slice().sort((a, b) => (b.from || '').localeCompare(a.from || ''))[0]
    return pick ? pick.price : null
  }

  // Master sheet (live): SKU → { category, newPrice }, keyed by every sku alias.
  // Non-fatal — if it fails, category/BAU-from-sheet just stay empty.
  let sheetSkus: Record<string, { category: string; newPrice: number | null }> = {}
  try { const res = await fetch('/api/recon/master'); if (res.ok) { const j = await res.json(); sheetSkus = j.skus || {} } } catch { /* ignore */ }
  const sheetFor = (sku: string | null) => sheetSkus[normSku(sku)] || null

  // Rate card (per platform/category) + global tax/tolerance config → expected charges.
  type Card = { rate_below: number; rate_above: number; threshold: number; closing_fee: number; closing_fee_pct: number }
  const rateCard: Record<string, Record<string, Card>> = {}
  const { data: rcData } = await supabase.from('recon_rate_card_categories').select('*')
  for (const c of (rcData || []) as Record<string, unknown>[]) {
    const p = String(c.platform ?? 'Amazon'), cat = String(c.category ?? '')
    ;(rateCard[p] ??= {})[cat] = { rate_below: Number(c.rate_below) || 0, rate_above: Number(c.rate_above) || 0, threshold: Number(c.threshold) || 0, closing_fee: Number(c.closing_fee) || 0, closing_fee_pct: Number(c.closing_fee_pct) || 0 }
  }
  const { data: cfgData } = await supabase.from('app_config').select('key, value').in('key', ['recon_tcs_rate', 'recon_tds_rate', 'recon_gst_on_fees_rate', 'recon_accuracy_threshold', 'recon_gw_razorpay', 'recon_gw_cashfree', 'recon_gw_gokwik'])
  const cfg: Record<string, number> = {}
  for (const r of (cfgData || []) as { key: string; value: unknown }[]) cfg[r.key] = Number(r.value) || 0
  const tcsR = (cfg['recon_tcs_rate'] || 0) / 100, tdsR = (cfg['recon_tds_rate'] || 0) / 100
  const gstR = (cfg['recon_gst_on_fees_rate'] || 18) / 100, accR = (cfg['recon_accuracy_threshold'] || 2) / 100
  // Website payment-gateway fee %, all-in (GST-inclusive). Defaults match the agreed rates.
  const gwRates: Record<string, number> = {
    razorpay: cfg['recon_gw_razorpay'] || 2,
    cashfree: cfg['recon_gw_cashfree'] || 1.95,
    gokwik: cfg['recon_gw_gokwik'] || 0.75,
  }

  // Discount events (Phase C): during an event window a SKU may carry a reduced
  // commission rate; the reward is the commission saved vs the normal rate.
  const { data: evData } = await supabase.from('recon_discount_events').select('*')
  const { data: evSkuData } = await supabase.from('recon_discount_event_skus').select('*')
  type EvSku = { discount: number; offA: number | null; offF: number | null }
  type Ev = { platform: string; start: string; end: string; skus: Record<string, EvSku> }
  const evList: Ev[] = []; const evById: Record<string, Ev> = {}
  for (const e of (evData || []) as Record<string, unknown>[]) { const x: Ev = { platform: String(e.platform ?? 'Both'), start: String(e.start_date ?? ''), end: String(e.end_date ?? ''), skus: {} }; evById[String(e.id)] = x; evList.push(x) }
  for (const s of (evSkuData || []) as Record<string, unknown>[]) {
    const e = evById[String(s.event_id)]; if (!e) continue
    const legacy = s.commission_rate == null ? null : Number(s.commission_rate)   // pre-C.2 single value
    e.skus[String(s.sku ?? '')] = { discount: Number(s.discount_pct) || 0, offA: s.commission_off_amazon == null ? legacy : Number(s.commission_off_amazon), offF: s.commission_off_flipkart == null ? legacy : Number(s.commission_off_flipkart) }
  }
  const eventFor = (platform: string, sku: string | null, date: string | null): { discount: number; off: number | null } | null => {
    const k = (sku || '').trim(), d = date || ''
    const resolve = (es: EvSku) => ({ discount: es.discount, off: platform === 'Amazon' ? es.offA : platform === 'Flipkart' ? es.offF : null })
    for (const e of evList) {
      if (e.platform !== 'Both' && e.platform !== platform) continue
      if (e.start && d < e.start) continue
      if (e.end && d > e.end) continue
      if (k && e.skus[k]) return resolve(e.skus[k])
      if (e.skus['__ALL__']) return resolve(e.skus['__ALL__'])
    }
    return null
  }

  const computeExpected = (platform: string, category: string | null, agg: ChargeAgg | null, sku: string | null, orderDate: string | null, qty: number, listingPrice: number | null, orderValue = 0): Expected | null => {
    if (!agg) return null
    if (agg.returned) return null   // refunded/returned order — we don't expect a payout, so no expected net / gap
    if (!(agg.sale > 0)) return null   // no positive sale (reimbursed return / pure adjustment) — no rate-card expectation
    if (platform === 'Website') {
      // D2C: the only "charge" is the payment-gateway fee (configurable all-in %). No rate card,
      // no TCS/TDS/closing. gross = amount received online. For Razorpay/Cashfree the actual fee
      // comes from the settlement file, so the gap flags a gateway over/undercharge. GoKwik's file
      // carries no fee — we apply the configured % as the deduction, so actual == expected (gap 0).
      // Online advance + COD remitted should add up to the order value; the gateway fee is
      // charged on the online part only. Without an order value, fall back to fee-only check.
      const online = agg.onlineGross || 0
      const rate = gwRates[agg.aggregator || ''] ?? 0      // percent, all-in
      const expComm = (rate / 100) * online
      const base = orderValue > 0 ? orderValue : (agg.sale || 0)
      const expNet = base - expComm
      const gap = agg.net - expNet
      const flagged = Math.abs(gap) > Math.max(1, accR * base)
      let reason: string | null = null
      if (flagged) {
        const amt = `₹${Math.abs(Math.round(gap)).toLocaleString('en-IN')}`
        if (orderValue <= 0) reason = `gateway fee ${gap > 0 ? 'under' : 'over'}charged ${amt}`
        else if (gap > 0) reason = `received ${amt} more than order value`
        else if (agg.codRemitted === 0 && online > 0) reason = `COD ${amt} not remitted yet`
        else if (online === 0 && agg.codRemitted > 0) reason = `online advance ${amt} missing`
        else reason = `short ${amt}`
      }
      return { toBeChargedPct: rate, expComm, expClosing: 0, closingPctOfSale: 0, expGst: 0, expTcs: 0, expTds: 0, expNet, gap, flagged, reason, reward: null }
    }
    const card = rateCard[platform]?.[category || 'Uncategorized'] || rateCard[platform]?.['Uncategorized']
    if (!card) return null
    const principal = agg.sale || 0
    const invoice = principal * 1.18
    const gross = platform === 'Amazon' ? invoice : principal   // customer-paid price
    // Commission tier (below/above threshold) is by the actual per-unit SELLING price the
    // customer paid AFTER discount (gross ÷ qty) — not the listing price. e.g. a ₹15,799
    // listing at 16% off sells for ₹13,271, under Amazon's ₹15k slab, so the 15.5% rate
    // applies (not 11%). The event "commission off" is then deducted from that base rate.
    // Listing price (BAU) is only a last-resort fallback if there's somehow no sale value.
    const tierBase = gross > 0 ? gross / (qty || 1) : (listingPrice ?? 0)
    const normalRate = tierBase <= card.threshold ? card.rate_below : card.rate_above
    const ev = eventFor(platform, sku, orderDate)
    // The event "commission off" is DEDUCTED (in percentage points) from the rate-card
    // rate, so it applies correctly across tiers (above/below the threshold have different
    // base rates). e.g. normal 15.5 with 8 off -> 7.5; a ₹15k+ order at 11 -> 3.
    const reduction = (ev && ev.off != null) ? ev.off : 0
    const effRate = Math.max(0, normalRate - reduction)
    const gstFactor = platform === 'Amazon' ? 1.18 : 1
    const toBeChargedPct = effRate * gstFactor
    const reward = (ev && ev.off != null) ? ((normalRate - effRate) * gstFactor / 100) * principal : null
    const expComm = (toBeChargedPct / 100) * principal
    const expClosing = card.closing_fee * (qty || 1) + (card.closing_fee_pct / 100) * gross   // flat closing/fixed fee is per piece
    const expGst = gstR * (expComm + expClosing)
    const expTcs = tcsR * gross, expTds = tdsR * gross
    const expNet = gross + (agg.shipping || 0) + (agg.fba || 0) + (agg.other || 0) - (expComm + expClosing + expGst + expTcs + expTds)
    const actualNet = agg.returned ? agg.net + agg.reverseResidual : agg.net
    const gap = actualNet - expNet
    const comps: [string, number][] = [
      ['commission', Math.abs(agg.commission) - expComm], ['closing', Math.abs(agg.closing) - expClosing],
      ['GST on fees', Math.abs(agg.gstOnFees) - expGst], ['TCS', Math.abs(agg.tcs) - expTcs], ['TDS', Math.abs(agg.tds) - expTds],
    ]
    const flagged = Math.abs(gap) > Math.max(1, accR * gross)
    let reason: string | null = null
    if (flagged) { const w = comps.slice().sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]; reason = `${w[0]} ${w[1] > 0 ? 'over' : 'under'}charged ₹${Math.abs(Math.round(w[1]))}` }
    return { toBeChargedPct, expComm, expClosing, closingPctOfSale: principal ? (expClosing / principal) * 100 : 0, expGst, expTcs, expTds, expNet, gap, flagged, reason, reward }
  }

  const seenOids = new Set<string>()
  const out: ChargeRow[] = []
  for (const o of (orders || [])) {
    if (!o.order_id) continue
    const oid = o.order_id.trim()
    if (seenOids.has(oid)) continue
    seenOids.add(oid)
    const plat = platformOf(oid); const lines = byOrder[oid]
    const sp = sheetFor(o.barcode_sku || o.sku)
    const agg = lines ? aggregateCharges(plat, lines, gwRates) : null
    const category = sp?.category ?? null
    const qty = qtyByOid[oid] || 1
    // Dated price history is authoritative — reconcile on the base in effect on the
    // order date; the live sheet price only fills SKUs with no recorded history yet.
    const perPieceBau = bauFor(o.barcode_sku || o.sku, o.order_date) ?? (sp?.newPrice ?? null)
    const om = ometa[oid]
    const orderValue = plat === 'Website' ? Array.from(valsByOid[oid] || []).reduce((a, v) => a + v, 0) : 0
    out.push({ order_id: o.order_id, qty, sku: o.barcode_sku || o.sku, platform: plat, order_date: o.order_date, payment_date: payDate[oid] ?? null, agg, bau: perPieceBau != null ? perPieceBau * qty : null, category, dispatch_date: om?.dispatched_at ?? null, delivery_date: om?.delivered_at ?? null, tracking_number: om?.tracking_number ?? null, tracking_status: om?.tracking_status ?? null, exp: computeExpected(plat, category, agg, o.barcode_sku || o.sku, o.order_date, qty, perPieceBau, orderValue) })
  }
  return out
}

function DateRangePicker({ from, to, onApply }: { from: string; to: string; onApply: (from: string, to: string) => void }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => { const d = from ? new Date(from + 'T00:00:00') : new Date(); return { y: d.getFullYear(), m: d.getMonth() } })
  const [pick, setPick] = useState<{ start: string | null; end: string | null }>({ start: from || null, end: to || null })
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h)
  }, [open])

  const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const fmt = (d: string) => { if (!d) return ''; const dt = new Date(d + 'T00:00:00'); return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) }
  const label = from && to ? `${fmt(from)} \u2013 ${fmt(to)} ${new Date(to + 'T00:00:00').getFullYear()}` : 'Pick a range'

  const clickDay = (day: string) => {
    if (!pick.start || pick.end) {
      setPick({ start: day, end: null })
    } else {
      let a = pick.start, b = day
      if (b < a) { const t = a; a = b; b = t }
      setPick({ start: a, end: b })
      onApply(a, b)          // auto-load on end selection
      setOpen(false)
    }
  }

  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate()
  const firstDow = new Date(view.y, view.m, 1).getDay()
  const monthName = new Date(view.y, view.m, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  const prevMonth = () => setView(v => v.m === 0 ? { y: v.y - 1, m: 11 } : { y: v.y, m: v.m - 1 })
  const nextMonth = () => setView(v => v.m === 11 ? { y: v.y + 1, m: 0 } : { y: v.y, m: v.m + 1 })
  const cells: (number | null)[] = [...Array(firstDow).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)]
  const inRange = (d: string) => pick.start && pick.end && d > pick.start && d < pick.end
  const isEnd = (d: string) => d === pick.start || d === pick.end

  return (
    <div style={{ position: 'relative' as const }} ref={ref}>
      <button onClick={() => setOpen(o => !o)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, cursor: 'pointer' }}>
        <Calendar size={14} style={{ color: 'var(--text3)' }} />
        <span style={{ fontFamily: 'var(--font-mono)' }}>{label}</span>
        <ChevronDown size={13} style={{ color: 'var(--text3)' }} />
      </button>
      {open && (
        <div style={{ position: 'absolute' as const, top: '100%', left: 0, marginTop: 4, zIndex: 60, width: 300, background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 12, boxShadow: '0 8px 28px rgba(0,0,0,0.16)', padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <button onClick={prevMonth} style={{ width: 28, height: 28, padding: 0, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer' }}><ChevronLeft size={15} /></button>
            <span style={{ fontSize: 14, fontWeight: 600 }}>{monthName}</span>
            <button onClick={nextMonth} style={{ width: 28, height: 28, padding: 0, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer' }}><ChevronRight size={15} /></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' as const }}>
            {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <div key={i} style={{ fontSize: 11, color: 'var(--text3)', padding: '4px 0' }}>{d}</div>)}
            {cells.map((day, i) => {
              if (day == null) return <div key={i} />
              const d = iso(view.y, view.m, day)
              const end = isEnd(d), mid = inRange(d)
              return (
                <div key={i} onClick={() => clickDay(d)} style={{ padding: '6px 0', fontSize: 13, cursor: 'pointer', borderRadius: 8,
                  background: end ? 'var(--accent)' : mid ? 'var(--accent-bg)' : 'transparent',
                  color: end ? '#fff' : mid ? 'var(--accent)' : 'var(--text)', fontWeight: end ? 700 : 400 }}>{day}</div>
              )
            })}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{pick.start ? fmt(pick.start) : 'start'} \u2013 {pick.end ? fmt(pick.end) : 'end'}</span>
            {pick.start && !pick.end && <span style={{ fontSize: 11, color: 'var(--text3)' }}>pick end date</span>}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Per-column (Excel-style) filters for the Charges table ──────────────────
type NumRange = { min: number | null; max: number | null }
type ColFilterState = { category?: string[]; tracking_status?: string[]; qty?: NumRange; commissionPct?: NumRange; gap?: NumRange; order_date?: { from: string; to: string } }
const FILTER_KINDS: Record<string, 'cat' | 'num' | 'date'> = { order_date: 'date', category: 'cat', tracking_status: 'cat', qty: 'num', commissionPct: 'num', gap: 'num' }
const colNumVal = (r: ChargeRow, k: string): number | null => k === 'qty' ? (r.qty ?? null) : k === 'commissionPct' ? (r.agg?.commissionPct ?? null) : k === 'gap' ? (r.exp?.gap ?? null) : null
function matchesColFilters(r: ChargeRow, f: ColFilterState): boolean {
  if (f.category?.length && !f.category.includes(r.category || '—')) return false
  if (f.tracking_status?.length && !f.tracking_status.includes(r.tracking_status || '—')) return false
  for (const k of ['qty', 'commissionPct', 'gap'] as const) {
    const rng = f[k]; if (!rng) continue
    const v = colNumVal(r, k); if (v == null || isNaN(v)) return false
    if (rng.min != null && v < rng.min) return false
    if (rng.max != null && v > rng.max) return false
  }
  if (f.order_date) { const v = r.order_date || ''; if (!v) return false; if (f.order_date.from && v < f.order_date.from) return false; if (f.order_date.to && v > f.order_date.to) return false }
  return true
}
const colFilterActive = (f: ColFilterState, key: string): boolean => {
  const v = (f as Record<string, unknown>)[key]
  if (!v) return false
  if (Array.isArray(v)) return v.length > 0
  const o = v as { min?: number | null; max?: number | null; from?: string; to?: string }
  if ('min' in o || 'max' in o) return o.min != null || o.max != null
  if ('from' in o || 'to' in o) return !!(o.from || o.to)
  return false
}
const countBy = (arr: ChargeRow[], f: (r: ChargeRow) => string): [string, number][] => {
  const m: Record<string, number> = {}
  for (const r of arr) { const k = f(r); m[k] = (m[k] || 0) + 1 }
  return Object.entries(m).sort((a, b) => b[1] - a[1])
}

function ChargesView() {
  const supabase = createClient()
  const [loading, setLoading] = useState(true)
  const [rows, setRows] = useState<ChargeRow[]>([])
  const [page, setPage] = useState(0)
  const PAGE_SIZE = 100
  const [win, setWin] = useState<'7d' | '30d' | '3mo' | 'all' | 'custom'>('7d')
  const [customFrom, setCustomFrom] = useState(''); const [customTo, setCustomTo] = useState('')
  const [platformF, setPlatformF] = useState<'all' | 'Amazon' | 'Flipkart' | 'Website'>('all')
  const [retF, setRetF] = useState<'all' | 'clean' | 'returned'>('all')
  const [text, setText] = useState('')
  const [pctFilter, setPctFilter] = useState<string[]>([])
  const [pctOpen, setPctOpen] = useState(false)
  const pctPopRef = useRef<HTMLDivElement>(null)
  const [sortKey, setSortKey] = useState('order_date')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [colFilters, setColFilters] = useState<ColFilterState>({})
  const [openFilter, setOpenFilter] = useState<string | null>(null)
  const [filterAnchor, setFilterAnchor] = useState<{ top: number; left: number; right: number; alignRight: boolean } | null>(null)

  useEffect(() => {
    if (!pctOpen) return
    const h = (e: MouseEvent) => { if (pctPopRef.current && !pctPopRef.current.contains(e.target as Node)) setPctOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [pctOpen])

  const range = useMemo<{ from: string | null; to: string | null }>(() => {
    const now = new Date(); const iso = (d: Date) => d.toISOString().slice(0, 10)
    const back = (days: number) => iso(new Date(now.getTime() - days * 86400000))
    if (win === '7d') return { from: back(6), to: null }
    if (win === '30d') return { from: back(29), to: null }
    if (win === '3mo') return { from: back(89), to: null }
    if (win === 'all') return { from: null, to: null }
    return { from: customFrom || null, to: customTo || null }
  }, [win, customFrom, customTo])

  const platformOf = (oid: string) => { const t = (oid || '').trim(); if (/^\d{3}-\d{7}-\d{7}$/.test(t)) return 'Amazon'; if (t.startsWith('OD')) return 'Flipkart'; if (/^\d{4,6}$/.test(t)) return 'Website'; return 'Other' }

  const loadWindow = useCallback(async () => {
    if (win === 'custom' && (!customFrom || !customTo)) { setRows([]); setLoading(false); return }
    setLoading(true)
    const out = await loadChargeRows(supabase, range)
    setRows(out); setLoading(false)
  }, [supabase, win, customFrom, customTo, range])
  useEffect(() => { if (win !== 'custom') void loadWindow(); else if (customFrom && customTo) void loadWindow() }, [win, customFrom, customTo, loadWindow])

  const fmt = (d: string | null) => { if (!d) return '—'; const s = String(d); const dt = new Date(s.length <= 10 ? s + 'T00:00:00' : s); return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) }
  const money = (n: number | null | undefined) => (n == null || n === 0) ? '—' : Math.round(n).toLocaleString('en-IN')
  const pctBucket = (p: number | null | undefined) => (p == null || p < 0) ? '—' : (Math.round(p * 2) / 2).toFixed(1)
  const pctSub = (fee: number | null | undefined, sale: number | null | undefined) => (fee && sale) ? <span style={{ display: 'block', fontSize: 10, color: 'var(--text3)' }}>{(Math.abs(fee) / sale * 100).toFixed(1)}%</span> : null

  // Invoice (sold-at, incl 18% GST) = Principal × 1.18, uniform across platforms.
  // Customer-paid price. Only Amazon's Principal is ex-GST (so ×1.18); Flipkart and
  // Website Principal is already the tax-inclusive selling price.
  const invoiceOf = (r: ChargeRow) => r.platform === 'Amazon' ? (r.agg?.sale ?? 0) * 1.18 : (r.agg?.sale ?? 0)
  const pctCell = (v: number | null) => v == null ? <span style={{ color: 'var(--text3)' }}>—</span> : <span style={{ fontFamily: 'var(--font-mono)' }}>{v.toFixed(1)}%</span>
  const COLS: ChgCol[] = useMemo(() => [
    { key: 'order_date', label: 'Order date', type: 'date', get: r => r.order_date || '', render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{fmt(r.order_date)}</span> },
    { key: 'dispatch_date', label: 'Dispatch date', type: 'date', get: r => r.dispatch_date || '', render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{fmt(r.dispatch_date)}</span> },
    { key: 'delivery_date', label: 'Delivery date', type: 'date', get: r => r.delivery_date || '', render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{fmt(r.delivery_date)}</span> },
    { key: 'payment_date', label: 'Payment date', type: 'date', get: r => r.payment_date || '', render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{fmt(r.payment_date)}</span> },
    { key: 'tracking', label: 'Tracking ID', type: 'text', get: r => r.tracking_number || '', render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{r.tracking_number || '—'}</span> },
    { key: 'tracking_status', label: 'Tracking status', type: 'text', get: r => r.tracking_status || '', render: r => <span style={{ fontSize: 11, color: 'var(--text2)' }}>{r.tracking_status || '—'}</span> },
    { key: 'qty', label: 'Qty', type: 'number', align: 'right', get: r => r.qty, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{r.qty}</span> },
    { key: 'category', label: 'Category', type: 'text', get: r => r.category || '', render: r => <span style={{ fontSize: 11, color: r.category ? 'var(--text2)' : 'var(--text3)' }}>{r.category || '—'}</span> },
    { key: 'bau', label: 'BAU (Listing Price)', type: 'number', align: 'right', get: r => r.bau ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.bau)}</span> },
    { key: 'invoice', label: 'Invoice Amount', type: 'number', align: 'right', get: r => invoiceOf(r), render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(invoiceOf(r))}</span> },
    { key: 'sale', label: 'Principal', type: 'number', align: 'right', get: r => r.agg?.sale ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.sale)}</span> },
    { key: 'discountPct', label: 'Discount %', type: 'number', align: 'right', get: r => r.bau ? ((r.bau - invoiceOf(r)) / r.bau * 100) : 0, render: r => pctCell(r.bau ? ((r.bau - invoiceOf(r)) / r.bau * 100) : null) },
    { key: 'commission', label: 'Commission', type: 'number', align: 'right', get: r => r.agg?.commission ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.commission)}</span> },
    { key: 'commissionPct', label: 'Comm %', type: 'number', align: 'right', get: r => r.agg?.commissionPct ?? -1, render: r => r.agg?.commissionPct != null ? <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--accent)' }}>{r.agg.commissionPct.toFixed(1)}%</span> : <span style={{ color: 'var(--text3)' }}>—</span> },
    { key: 'toBeChargedPct', label: 'To be charged %', type: 'number', align: 'right', get: r => r.exp?.toBeChargedPct ?? -1, render: r => pctCell(r.exp?.toBeChargedPct ?? null) },
    { key: 'closing', label: 'Closing', type: 'number', align: 'right', get: r => r.agg?.closing ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.closing)}</span> },
    { key: 'closingPct', label: 'Closing %', type: 'number', align: 'right', get: r => r.agg?.sale ? Math.abs(r.agg.closing) / r.agg.sale * 100 : 0, render: r => pctCell(r.agg?.sale ? Math.abs(r.agg.closing) / r.agg.sale * 100 : null) },
    { key: 'expClosing', label: 'To be charged Closing ₹', type: 'number', align: 'right', get: r => r.exp?.expClosing ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.exp?.expClosing)}</span> },
    { key: 'expClosingPct', label: 'To be charged Closing %', type: 'number', align: 'right', get: r => r.exp?.closingPctOfSale ?? 0, render: r => pctCell(r.exp ? r.exp.closingPctOfSale : null) },
    { key: 'shipping', label: 'Shipping', type: 'number', align: 'right', get: r => r.agg?.shipping ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.shipping)}{pctSub(r.agg?.shipping, r.agg?.sale)}</span> },
    { key: 'fba', label: 'FBA', type: 'number', align: 'right', get: r => r.agg?.fba ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.fba)}{pctSub(r.agg?.fba, r.agg?.sale)}</span> },
    { key: 'productTax', label: 'Tax', type: 'number', align: 'right', get: r => r.agg?.productTax ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.productTax)}</span> },
    { key: 'tcs', label: 'TCS', type: 'number', align: 'right', get: r => r.agg?.tcs ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.tcs)}</span> },
    { key: 'tds', label: 'TDS', type: 'number', align: 'right', get: r => r.agg?.tds ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.tds)}</span> },
    { key: 'gstOnFees', label: 'GST on fees', type: 'number', align: 'right', get: r => r.agg?.gstOnFees ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{money(r.agg?.gstOnFees)}</span> },
    { key: 'other', label: 'Other charges', type: 'number', align: 'right', get: r => r.agg?.other ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.agg?.other)}</span> },
    { key: 'net', label: 'Net', type: 'number', align: 'right', get: r => r.agg ? (r.agg.returned ? r.agg.net + r.agg.reverseResidual : r.agg.net) : 0, render: r => { const n = r.agg ? (r.agg.returned ? r.agg.net + r.agg.reverseResidual : r.agg.net) : null; return <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: (n ?? 0) < 0 ? 'var(--critical)' : 'var(--text)' }}>{r.agg ? money(n) : <span style={{ color: 'var(--critical)', fontWeight: 400 }}>not settled</span>}</span> } },
    { key: 'expNet', label: 'To be received', type: 'number', align: 'right', get: r => r.exp?.expNet ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.exp?.expNet)}</span> },
    { key: 'gap', label: 'Gap (actual − expected)', type: 'number', align: 'right', get: r => r.exp?.gap ?? 0, render: r => { if (!r.exp || r.exp.gap == null) return <span style={{ color: 'var(--text3)' }}>—</span>; const f = r.exp.flagged; return <span style={{ fontFamily: 'var(--font-mono)', fontWeight: f ? 700 : 400, color: f ? 'var(--critical)' : 'var(--text3)' }}>{money(r.exp.gap)}{f && r.exp.reason ? <span style={{ display: 'block', fontSize: 10, color: 'var(--critical)' }}>{r.exp.reason}</span> : null}</span> } },
    { key: 'cod', label: 'COD to collect', type: 'number', align: 'right', get: r => r.agg?.codReceivable ?? 0, render: r => (r.agg?.codReceivable ?? 0) > 0 ? <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }} title="Awaiting courier remittance (partial-COD / COD)">{money(r.agg!.codReceivable)}</span> : <span style={{ color: 'var(--text3)' }}>—</span> },
    { key: 'codRemitted', label: 'COD remitted', type: 'number', align: 'right', get: r => r.agg?.codRemitted ?? 0, render: r => (r.agg?.codRemitted ?? 0) > 0 ? <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--dispatched)' }} title="Cash collected on delivery and paid to us by the courier">{money(r.agg!.codRemitted)}</span> : <span style={{ color: 'var(--text3)' }}>—</span> },
    { key: 'reward', label: 'Reward received', type: 'number', align: 'right', get: r => r.exp?.reward ?? 0, render: r => r.exp?.reward != null ? <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--green)' }}>{money(r.exp.reward)}</span> : <span style={{ color: 'var(--text3)' }}>—</span> },
  ], [])

  // Rows filtered by platform/returned/text — but NOT by the commission-% filter. The %
  // distribution is computed from THIS set, so the counts reflect the current view.
  const baseFiltered = useMemo(() => rows.filter(r => {
    if (platformF !== 'all' && r.platform !== platformF) return false
    if (retF === 'clean' && r.agg?.returned) return false
    if (retF === 'returned' && !r.agg?.returned) return false
    if (text.trim()) { const q = text.toLowerCase(); if (!r.order_id.toLowerCase().includes(q) && !(r.sku || '').toLowerCase().includes(q)) return false }
    return true
  }), [rows, platformF, retF, text])

  // Commission-% distribution (rounded to nearest 0.5%) with order counts, over baseFiltered.
  const pctDist = useMemo(() => {
    const m: Record<string, number> = {}
    for (const r of baseFiltered) { const bk = pctBucket(r.agg?.commissionPct); m[bk] = (m[bk] || 0) + 1 }
    return Object.entries(m).sort((a, b) => a[0] === '—' ? 1 : b[0] === '—' ? -1 : parseFloat(a[0]) - parseFloat(b[0]))
  }, [baseFiltered])

  const filtered = useMemo(() => {
    let out = pctFilter.length ? baseFiltered.filter(r => pctFilter.includes(pctBucket(r.agg?.commissionPct))) : baseFiltered
    if (Object.keys(colFilters).length) out = out.filter(r => matchesColFilters(r, colFilters))
    const col = COLS.find(c => c.key === sortKey)
    const getV = (r: ChargeRow): string | number => sortKey === 'order_date' ? (r.order_date || '') : sortKey === 'order_id' ? r.order_id : col ? col.get(r) : ''
    out = [...out].sort((a, b) => { const va = getV(a), vb = getV(b); const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb)); return sortDir === 'asc' ? cmp : -cmp })
    return out
  }, [baseFiltered, pctFilter, colFilters, sortKey, sortDir, COLS])

  // ── Per-column filter options, setters, chips + the (fixed-position) popover ──
  const catOptions = useMemo(() => countBy(baseFiltered, r => r.category || '—'), [baseFiltered])
  const trackOptions = useMemo(() => countBy(baseFiltered, r => r.tracking_status || '—'), [baseFiltered])
  useEffect(() => {
    if (!openFilter) return
    const h = (e: MouseEvent) => { const t = e.target as HTMLElement; if (!t.closest('.col-filter-pop') && !t.closest('.col-filter-btn')) { setOpenFilter(null); setFilterAnchor(null) } }
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h)
  }, [openFilter])
  const toggleCat = (key: 'category' | 'tracking_status', val: string) => setColFilters(f => { const cur = f[key] || []; const next = cur.includes(val) ? cur.filter(x => x !== val) : [...cur, val]; return { ...f, [key]: next.length ? next : undefined } })
  const setRange = (key: 'qty' | 'commissionPct' | 'gap', part: 'min' | 'max', v: string) => setColFilters(f => { const cur = f[key] || { min: null, max: null }; const num = v.trim() === '' ? null : parseFloat(v); const next = { ...cur, [part]: (num == null || isNaN(num)) ? null : num }; return { ...f, [key]: (next.min == null && next.max == null) ? undefined : next } })
  const clearCol = (key: string) => setColFilters(f => { const n = { ...f } as Record<string, unknown>; delete n[key]; return n as ColFilterState })
  const activeColKeys = Object.keys(colFilters).filter(k => colFilterActive(colFilters, k))
  const chipLabel = (key: string): string => {
    const v = (colFilters as Record<string, unknown>)[key]
    if (key === 'category' || key === 'tracking_status') { const a = v as string[]; const nm = key === 'category' ? 'Category' : 'Tracking'; return `${nm}: ${a.length > 2 ? a.length + ' selected' : a.join(', ')}` }
    if (key === 'order_date') { const o = v as { from: string; to: string }; return `Order date: ${o.from || '…'} → ${o.to || '…'}` }
    const o = v as NumRange; const nm = key === 'qty' ? 'Qty' : key === 'commissionPct' ? 'Comm %' : 'Gap'; return `${nm}: ${o.min ?? 'any'}–${o.max ?? 'any'}`
  }
  const popStyle = (): CSSProperties => { const a = filterAnchor; if (!a) return { display: 'none' }; return { position: 'fixed', top: a.top + 4, ...(a.alignRight ? { right: a.right } : { left: a.left }), zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 10, boxShadow: '0 8px 28px rgba(0,0,0,0.16)', fontWeight: 400, textAlign: 'left', color: 'var(--text)' } }
  const inpS: CSSProperties = { border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px', fontSize: 12, fontFamily: 'var(--font-mono)', outline: 'none', width: '100%' }
  const clearBtn = (key: string) => <button onClick={() => clearCol(key)} style={{ marginTop: 10, width: '100%', padding: 5, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>Clear</button>
  const renderFilterPop = (c: ChgCol, kind: 'cat' | 'num' | 'date') => {
    if (kind === 'cat') {
      const key = c.key as 'category' | 'tracking_status'; const opts = key === 'category' ? catOptions : trackOptions; const sel = colFilters[key] || []
      return (
        <div className="col-filter-pop" style={{ ...popStyle(), width: 230, overflow: 'hidden' }}>
          <div style={{ padding: '9px 12px', borderBottom: '1px solid var(--border)', fontSize: 12, fontWeight: 700 }}>{c.label}</div>
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            {opts.length === 0 ? <div style={{ padding: 14, fontSize: 12, color: 'var(--text3)', textAlign: 'center' }}>No values</div> : opts.map(([val, n]) => (
              <label key={val} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', fontSize: 12, cursor: 'pointer', borderBottom: '1px solid var(--border)' }}>
                <input type="checkbox" checked={sel.includes(val)} onChange={() => toggleCat(key, val)} style={{ width: 14, height: 14 }} />
                <span style={{ flex: 1, color: val === '—' ? 'var(--text3)' : 'var(--text)' }}>{val === '—' ? '— (blank)' : val}</span>
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text3)', fontSize: 11 }}>{n}</span>
              </label>
            ))}
          </div>
          {sel.length > 0 && <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>{clearBtn(key)}</div>}
        </div>
      )
    }
    if (kind === 'num') {
      const key = c.key as 'qty' | 'commissionPct' | 'gap'; const rng = colFilters[key] || { min: null, max: null }
      return (
        <div className="col-filter-pop" style={{ ...popStyle(), width: 200, padding: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>{c.label} range</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, color: 'var(--text2)', fontWeight: 600 }}>Min<input type="number" value={rng.min ?? ''} onChange={e => setRange(key, 'min', e.target.value)} placeholder="any" style={inpS} /></label>
            <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, color: 'var(--text2)', fontWeight: 600 }}>Max<input type="number" value={rng.max ?? ''} onChange={e => setRange(key, 'max', e.target.value)} placeholder="any" style={inpS} /></label>
          </div>
          {(rng.min != null || rng.max != null) && clearBtn(key)}
        </div>
      )
    }
    const od = colFilters.order_date || { from: '', to: '' }
    return (
      <div className="col-filter-pop" style={{ ...popStyle(), padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>{c.label} range</div>
        <DateRangePicker from={od.from} to={od.to} onApply={(from, to) => setColFilters(f => ({ ...f, order_date: (from || to) ? { from, to } : undefined }))} />
        {(od.from || od.to) && clearBtn('order_date')}
      </div>
    )
  }

  const _cxg = useExportGate('recon', 'Recon charges export')
  const exportChargesCsv = () => {
    const esc = (v: string | number | null | undefined) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t }
    const headers = ['Order ID', 'SKU', 'Platform', ...COLS.map(c => c.label)]
    const lines = [headers.join(',')]
    for (const r of filtered) {
      const cells: (string | number)[] = [r.order_id, r.sku || '', r.platform,
        ...COLS.map(c => { const v = c.get(r); return (c.key === 'commissionPct' && (v as number) < 0) ? '' : v })]
      lines.push(cells.map(esc).join(','))
    }
    return lines.join('\n')
  }

  useEffect(() => { setPage(0) }, [platformF, retF, text, pctFilter, colFilters])
  const togglePct = (bk: string) => setPctFilter(prev => prev.includes(bk) ? prev.filter(x => x !== bk) : [...prev, bk])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const pageSafe = Math.min(page, pageCount - 1)
  const paged = useMemo(() => filtered.slice(pageSafe * PAGE_SIZE, (pageSafe + 1) * PAGE_SIZE), [filtered, pageSafe])
  const toggleSort = (key: string) => { if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortKey(key); setSortDir('desc') } }

  const winBtns = ([['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['3mo', 'Last 3 months'], ['all', 'All'], ['custom', 'Custom']] as [typeof win, string][])
  const segBtn = (active: boolean, label: string, onClick: () => void) => (
    <button onClick={onClick} style={{ padding: '5px 11px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: active ? 'var(--accent)' : 'transparent', color: active ? '#fff' : 'var(--text2)' }}>{label}</button>
  )

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' as const, alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 700 }}>Order date:</span>
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: 3 }}>
          {winBtns.map(([k, l]) => segBtn(win === k, l, () => setWin(k)))}
        </div>
        {win === 'custom' && (
          <DateRangePicker from={customFrom} to={customTo} onApply={(f, t) => { setCustomFrom(f); setCustomTo(t) }} />
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' as const, alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: 3 }}>
          {segBtn(platformF === 'all', 'All platforms', () => setPlatformF('all'))}
          {segBtn(platformF === 'Amazon', 'Amazon', () => setPlatformF('Amazon'))}
          {segBtn(platformF === 'Flipkart', 'Flipkart', () => setPlatformF('Flipkart'))}
          {segBtn(platformF === 'Website', 'Website', () => setPlatformF('Website'))}
        </div>
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: 3 }}>
          {segBtn(retF === 'all', 'All', () => setRetF('all'))}
          {segBtn(retF === 'clean', 'Clean', () => setRetF('clean'))}
          {segBtn(retF === 'returned', 'Returned', () => setRetF('returned'))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '5px 10px' }}>
          <Search size={13} style={{ color: 'var(--text3)' }} />
          <input value={text} onChange={e => setText(e.target.value)} placeholder="Order ID or SKU" style={{ border: 'none', background: 'transparent', color: 'var(--text)', fontSize: 12, outline: 'none', width: 150, fontFamily: 'var(--font-mono)' }} />
        </div>
        <div style={{ position: 'relative' as const }} ref={pctPopRef}>
          <button onClick={() => setPctOpen(o => !o)} style={{ display: 'flex', alignItems: 'center', gap: 6, background: pctFilter.length ? 'var(--accent)' : 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '6px 11px', color: pctFilter.length ? '#fff' : 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
            <Filter size={12} /> Commission %{pctFilter.length ? ` · ${pctFilter.length}` : ''}
            <ChevronDown size={12} />
          </button>
          {pctOpen && (
            <div style={{ position: 'absolute' as const, top: '100%', left: 0, marginTop: 4, zIndex: 50, width: 240, background: 'var(--surface)', border: '1px solid var(--border2)', borderRadius: 10, boxShadow: '0 8px 28px rgba(0,0,0,0.16)', overflow: 'hidden' }}>
              <div style={{ padding: '9px 12px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 12, fontWeight: 700 }}>Commission % charged</span>
                <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>this window</span>
              </div>
              <div style={{ maxHeight: 240, overflowY: 'auto' as const }}>
                {pctDist.length === 0 ? (
                  <div style={{ padding: 14, fontSize: 12, color: 'var(--text3)', textAlign: 'center' as const }}>No orders</div>
                ) : pctDist.map(([bk, n]) => {
                  const on = pctFilter.includes(bk)
                  return (
                    <label key={bk} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', fontSize: 12, cursor: 'pointer', borderBottom: '1px solid var(--border)' }}>
                      <input type="checkbox" checked={on} onChange={() => togglePct(bk)} style={{ width: 14, height: 14 }} />
                      <span style={{ flex: 1, fontFamily: 'var(--font-mono)', color: bk === '—' ? 'var(--text3)' : 'var(--text)' }}>{bk === '—' ? '— (no sale)' : bk + '%'}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{n}</span>
                    </label>
                  )
                })}
              </div>
              {pctFilter.length > 0 && (
                <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}>
                  <button onClick={() => setPctFilter([])} style={{ width: '100%', padding: 5, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>Clear</button>
                </div>
              )}
            </div>
          )}
        </div>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{filtered.length} orders</span>
        <button onClick={() => _cxg.handleExport({ rowCount: filtered.length, summary: (pctFilter.length ? 'filtered' : undefined), getCsv: exportChargesCsv, filename: `recon-charges-${new Date().toISOString().slice(0, 10)}.csv` })} disabled={loading || !filtered.length || _cxg.disabled} title="Export the charges rows (all in view)" style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: filtered.length ? 'var(--text2)' : 'var(--text3)', cursor: filtered.length ? 'pointer' : 'not-allowed', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Download size={13} /> {_cxg.label}
        </button>
      </div>

      {activeColKeys.length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' as const, marginBottom: 12 }}>
          {activeColKeys.map(k => (
            <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--accent-bg)', border: '1px solid var(--accent)', color: 'var(--accent)', borderRadius: 20, padding: '3px 10px', fontSize: 11.5, fontWeight: 600 }}>
              {chipLabel(k)}<span onClick={() => clearCol(k)} style={{ cursor: 'pointer', fontWeight: 700 }}>✕</span>
            </span>
          ))}
          <button onClick={() => setColFilters({})} style={{ fontSize: 11.5, color: 'var(--text3)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>Clear all</button>
        </div>
      )}

      {openFilter && filterAnchor && (() => { const c = COLS.find(x => x.key === openFilter); const kind = c ? FILTER_KINDS[c.key] : undefined; return c && kind ? renderFilterPop(c, kind) : null })()}

      {loading ? (
        <div style={{ ...card, padding: 40, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading charges…</div>
      ) : filtered.length === 0 ? (
        <div style={{ ...card, padding: 40, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>No orders with settlements in this window.</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' as const }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12, minWidth: 900 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border2)', background: 'var(--bg2)' }}>
                  <th style={{ padding: '8px 10px', textAlign: 'left' as const, fontSize: 11, color: 'var(--text3)', cursor: 'pointer' }} onClick={() => toggleSort('order_id')}>Order {sortKey === 'order_id' ? (sortDir === 'asc' ? '▲' : '▼') : ''}</th>
                  {COLS.map(c => { const kind = FILTER_KINDS[c.key]; const af = colFilterActive(colFilters, c.key); return (
                    <th key={c.key} style={{ padding: '8px 10px', textAlign: (c.align === 'right' ? 'right' : 'left') as 'right' | 'left', fontSize: 11, color: 'var(--text3)', whiteSpace: 'nowrap' as const }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexDirection: (c.align === 'right' ? 'row-reverse' : 'row') as 'row' | 'row-reverse' }}>
                        <span onClick={() => toggleSort(c.key)} style={{ cursor: 'pointer' }}>{c.label} {sortKey === c.key ? (sortDir === 'asc' ? '▲' : '▼') : ''}</span>
                        {kind && <button className="col-filter-btn" title="Filter" onClick={e => { e.stopPropagation(); const rect = (e.currentTarget as HTMLElement).getBoundingClientRect(); setFilterAnchor({ top: rect.bottom, left: rect.left, right: window.innerWidth - rect.right, alignRight: c.align === 'right' }); setOpenFilter(o => o === c.key ? null : c.key) }} style={{ border: 'none', background: af ? 'var(--accent-bg)' : 'transparent', color: af ? 'var(--accent)' : 'var(--text3)', borderRadius: 4, cursor: 'pointer', padding: 2, display: 'inline-flex', lineHeight: 0 }}><Filter size={11} /></button>}
                      </span>
                    </th>
                  ) })}
                </tr>
              </thead>
              <tbody>
                {paged.map((r, i) => (
                  <Fragment key={r.order_id}>
                    <tr style={{ borderBottom: '1px solid var(--border)', background: r.agg?.returned ? 'var(--today-bg)' : (i % 2 ? 'var(--bg2)' : 'transparent'), cursor: 'pointer' }} onClick={() => setExpanded(expanded === r.order_id ? null : r.order_id)}>
                      <td style={{ padding: '9px 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {expanded === r.order_id ? <ChevronDown size={13} style={{ color: 'var(--text3)' }} /> : <ChevronRight size={13} style={{ color: 'var(--text3)' }} />}
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, whiteSpace: 'nowrap' as const }}>{r.order_id}</span>
                          {r.agg?.returned && <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--today)', border: '1px solid #fed7aa', borderRadius: 4, padding: '0 4px' }}>returned</span>}
                        </div>
                        <div style={{ fontSize: 10, color: 'var(--text3)', marginLeft: 19, fontFamily: 'var(--font-mono)' }}>{r.platform} · {r.sku || '—'}</div>
                      </td>
                      {COLS.map(c => (
                        <td key={c.key} style={{ padding: '9px 10px', textAlign: (c.align === 'right' ? 'right' : 'left') as 'right' | 'left', whiteSpace: 'nowrap' as const }}>{c.render ? c.render(r) : c.get(r)}</td>
                      ))}
                    </tr>
                    {expanded === r.order_id && r.agg && (
                      <tr style={{ background: 'var(--bg2)' }}>
                        <td colSpan={COLS.length + 1} style={{ padding: '4px 10px 12px 29px' }}>
                          <div style={{ fontSize: 11, color: 'var(--text3)', margin: '6px 0 4px' }}>Full settlement lines{r.agg.returned ? ` · reverse residual ${money(r.agg.reverseResidual)}` : ''}</div>
                          <table style={{ width: 'auto', borderCollapse: 'collapse' as const, fontSize: 11 }}>
                            <tbody>
                              {r.agg.detail.map((d, j) => (
                                <tr key={j}><td style={{ padding: '3px 16px 3px 0', color: 'var(--text2)' }}>{d.label}</td><td style={{ padding: '3px 0', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', color: d.amount < 0 ? 'var(--critical)' : 'var(--text2)' }}>{d.amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
              <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={pageSafe === 0} style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: pageSafe === 0 ? 'var(--text3)' : 'var(--text)', fontSize: 12, cursor: pageSafe === 0 ? 'default' : 'pointer' }}>Prev</button>
              <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>Page {pageSafe + 1} of {pageCount}</span>
              <button onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))} disabled={pageSafe >= pageCount - 1} style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: pageSafe >= pageCount - 1 ? 'var(--text3)' : 'var(--text)', fontSize: 12, cursor: pageSafe >= pageCount - 1 ? 'default' : 'pointer' }}>Next</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function OrdersView() {
  const _xg = useExportGate('recon', 'Recon export')
  const supabase = createClient()
  const [loading, setLoading] = useState(true)
  const [rows, setRows] = useState<OrderRow[]>([])
  const [bucket, setBucket] = useState<'all' | OrderStatus>('all')
  const [page, setPage] = useState(0)
  const PAGE_SIZE = 100
  // Load window (by ORDER DATE) — keeps the tab fast as history grows.
  const [win, setWin] = useState<'7d' | '30d' | '3mo' | 'all' | 'custom'>('7d')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')

  const [sortKey, setSortKey] = useState<string>('dispatched_at')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [textFilters, setTextFilters] = useState<Record<string, string>>({})
  const [catFilters, setCatFilters] = useState<Record<string, string[]>>({})
  const [dateFilters, setDateFilters] = useState<Record<string, string[]>>({})
  const [openFilter, setOpenFilter] = useState<string | null>(null)
  const [dateTreeOpen, setDateTreeOpen] = useState<Record<string, boolean>>({})
  const popRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!openFilter) return
    const h = (e: MouseEvent) => { if (popRef.current && !popRef.current.contains(e.target as Node)) setOpenFilter(null) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [openFilter])

  // Resolve the active window to a from/to on order_date (ISO date strings).
  const range = useMemo<{ from: string | null; to: string | null }>(() => {
    const now = new Date()
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    const back = (days: number) => iso(new Date(now.getTime() - days * 86400000))
    if (win === '7d') return { from: back(6), to: null }
    if (win === '30d') return { from: back(29), to: null }
    if (win === '3mo') return { from: back(89), to: null }
    if (win === 'all') return { from: null, to: null }
    return { from: customFrom || null, to: customTo || null }  // custom
  }, [win, customFrom, customTo])

  const loadWindow = useCallback(async () => {
    if (win === 'custom' && (!customFrom || !customTo)) { setRows([]); setLoading(false); return }
    setLoading(true)
    const orders = await fetchAllRows<{ order_id: string; sku: string | null; barcode_sku: string | null; taxable_value: number | null; unit_price: number | null; order_date: string | null; dispatched_at: string | null; delivered_at: string | null; tracking_number: string | null; lr_number: string | null; tracking_status: string | null }>((from, to) => {
      let q = supabase.from('dispatch_orders')
        .select('order_id, sku, barcode_sku, taxable_value, unit_price, order_date, dispatched_at, delivered_at, tracking_number, lr_number, tracking_status')
        .eq('is_dispatched', true).eq('is_cancelled', false)
      if (range.from) q = q.gte('order_date', range.from)
      if (range.to) q = q.lte('order_date', range.to)
      return q.order('order_date', { ascending: false }).order('id', { ascending: false }).range(from, to)
    })

    // Only fetch settlements for the orders in this window (batched by order-id) — keeps it light.
    // Each order can have many settlement LINES (Amazon: ~10, up to 32), so a chunk of order-ids
    // can exceed Supabase's 1000-row response cap. Use a small chunk AND page each .in() request
    // through the cap, or orders past row 1000 silently come back with no settlement -> false "not paid".
    const oids = Array.from(new Set((orders || []).map(o => o.order_id).filter(Boolean)))
    const settle: { order_id: string | null; amount: number | null; transaction_type: string | null; settlement_date: string | null }[] = []
    const CH = 50
    for (let i = 0; i < oids.length; i += CH) {
      const slice = oids.slice(i, i + CH)
      const chunkRows = await fetchAllRows<{ order_id: string | null; amount: number | null; transaction_type: string | null; settlement_date: string | null }>((from, to) =>
        supabase.from('settlements').select('order_id, amount, transaction_type, settlement_date').in('order_id', slice).order('id', { ascending: true }).range(from, to))
      settle.push(...chunkRows)
    }

    const agg: Record<string, { net: number; hasRefund: boolean; payDate: string | null }> = {}
    for (const s of settle) {
      const oid = (s.order_id || '').trim()
      if (!oid) continue
      const a = agg[oid] || { net: 0, hasRefund: false, payDate: null }
      a.net += s.amount || 0
      const tt = (s.transaction_type || '').toLowerCase()
      if (tt === 'refund' || tt.includes('return')) a.hasRefund = true
      if (s.settlement_date && !a.payDate) a.payDate = s.settlement_date
      agg[oid] = a
    }

    const platformOf = (oid: string) => {
      const t = (oid || '').trim()
      if (/^\d{3}-\d{7}-\d{7}$/.test(t)) return 'Amazon'
      if (t.startsWith('OD')) return 'Flipkart'
      if (/^\d{4,6}$/.test(t)) return 'Website'
      return 'Other'
    }

    const out: OrderRow[] = (orders || []).filter(o => o.order_id).map(o => {
      const a = agg[o.order_id.trim()]
      let status: OrderStatus
      if (!a) status = 'notpaid'
      else if (a.net <= 0) status = 'refunded'
      else status = 'paid'
      const tids = [o.tracking_number, o.lr_number].filter(Boolean).join(' · ')
      return {
        order_id: o.order_id,
        sku: o.barcode_sku || o.sku,
        platform: platformOf(o.order_id),
        order_date: o.order_date,
        dispatched_at: o.dispatched_at,
        delivered_at: o.delivered_at,
        payment_date: a?.payDate ?? null,
        tracking_ids: tids || '—',
        tracking_status: o.tracking_status,
        invoiced: o.taxable_value ?? o.unit_price ?? null,
        net: a?.net ?? 0,
        hasRefund: a?.hasRefund ?? false,
        status,
      }
    })
    setRows(out)
    setLoading(false)
  }, [supabase, win, customFrom, customTo, range])

  // Auto-load on mount + when a preset window changes (custom waits for the Load button).
  useEffect(() => { if (win !== 'custom') void loadWindow(); else if (customFrom && customTo) void loadWindow() }, [win, customFrom, customTo, loadWindow])

  const fmt = (d: string | number | null) => { if (!d) return '—'; const s = String(d); const iso = s.length <= 10 ? s + 'T00:00:00' : s; const dt = new Date(iso); return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) }
  const money = (n: number | null) => n != null ? Math.round(n).toLocaleString('en-IN') : '—'
  const toDay = (v: string | number): string => { const s = String(v || ''); return s ? s.slice(0, 10) : '' }

  const statusLabel: Record<OrderStatus, string> = { paid: 'Paid', notpaid: 'Not paid', refunded: 'Refunded' }
  const pill = (r: OrderRow) => {
    const map: Record<OrderStatus, { bg: string; fg: string }> = {
      paid: { bg: 'var(--dispatched-bg)', fg: 'var(--dispatched)' },
      notpaid: { bg: 'var(--critical-bg)', fg: 'var(--critical)' },
      refunded: { bg: 'var(--today-bg)', fg: 'var(--today)' },
    }
    const m = map[r.status]
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <span style={{ background: m.bg, color: m.fg, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{statusLabel[r.status]}</span>
        {r.status === 'paid' && r.hasRefund && (<span style={{ background: 'var(--today-bg)', color: 'var(--today)', padding: '2px 6px', borderRadius: 6, fontSize: 10, fontWeight: 700 }}>+refund</span>)}
      </span>
    )
  }

  const COLS: OrdCol[] = useMemo(() => [
    { key: 'order_id', label: 'Order ID', type: 'text', get: r => r.order_id, render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{r.order_id}</span> },
    { key: 'order_date', label: 'Order date', type: 'date', get: r => r.order_date || '', render: r => fmt(r.order_date) },
    { key: 'dispatched_at', label: 'Dispatch date', type: 'date', get: r => r.dispatched_at || '', render: r => fmt(r.dispatched_at) },
    { key: 'delivered_at', label: 'Delivery date', type: 'date', get: r => r.delivered_at || '', render: r => fmt(r.delivered_at) },
    { key: 'payment_date', label: 'Payment date', type: 'date', get: r => toDay(r.payment_date || ''), render: r => fmt(toDay(r.payment_date || '')) },
    { key: 'tracking_ids', label: 'Tracking ID(s)', type: 'text', get: r => r.tracking_ids, render: r => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>{r.tracking_ids}</span> },
    { key: 'platform', label: 'Platform', type: 'category', get: r => r.platform },
    { key: 'tracking_status', label: 'Tracking status', type: 'category', get: r => r.tracking_status || '(blank)', render: r => <span style={{ color: 'var(--text3)' }}>{r.tracking_status || '—'}</span> },
    { key: 'invoiced', label: 'Amount', type: 'number', align: 'right', get: r => r.invoiced ?? 0, render: r => <span style={{ fontFamily: 'var(--font-mono)' }}>{money(r.invoiced)}</span> },
    { key: 'status', label: 'Status', type: 'category', get: r => statusLabel[r.status], render: r => pill(r) },
  ], [])
  const colByKey = useMemo(() => Object.fromEntries(COLS.map(c => [c.key, c])), [COLS])

  const catOptions = useMemo(() => {
    const m: Record<string, string[]> = {}
    for (const c of COLS) if (c.type === 'category') {
      const set = new Set<string>()
      for (const r of rows) set.add(String(c.get(r)) || '(blank)')
      m[c.key] = Array.from(set).sort()
    }
    return m
  }, [COLS, rows])

  const dateTrees = useMemo(() => {
    const m: Record<string, Record<string, Record<string, Set<string>>>> = {}
    for (const c of COLS) if (c.type === 'date') {
      const tree: Record<string, Record<string, Set<string>>> = {}
      for (const r of rows) {
        const day = toDay(c.get(r) as string | number)
        if (!day || day.length < 10) continue
        const [y, mo] = [day.slice(0, 4), day.slice(5, 7)]
        ;(tree[y] ??= {})[mo] ??= new Set<string>()
        tree[y][mo].add(day)
      }
      m[c.key] = tree
    }
    return m
  }, [COLS, rows])

  // bucket-filtered, then column-filtered, then sorted
  const filtered = useMemo(() => {
    let out = rows.filter(r => {
      if (bucket !== 'all' && r.status !== bucket) return false
      for (const key in textFilters) { const v = textFilters[key]; if (!v) continue; const col = colByKey[key]; if (col && !String(col.get(r)).toLowerCase().includes(v.toLowerCase())) return false }
      for (const key in catFilters) { const a = catFilters[key]; if (!a || !a.length) continue; const col = colByKey[key]; if (col && !a.includes(String(col.get(r)) || '(blank)')) return false }
      for (const key in dateFilters) { const days = dateFilters[key]; if (!days || !days.length) continue; const col = colByKey[key]; if (col && !days.includes(toDay(col.get(r) as string | number))) return false }
      return true
    })
    const col = colByKey[sortKey]
    if (col) out = [...out].sort((a, b) => {
      const va = col.get(a), vb = col.get(b)
      const cmp = col.type === 'number' ? (va as number) - (vb as number) : String(va).localeCompare(String(vb))
      return sortDir === 'asc' ? cmp : -cmp
    })
    return out
  }, [rows, bucket, colByKey, textFilters, catFilters, dateFilters, sortKey, sortDir])

  useEffect(() => { setPage(0) }, [bucket, textFilters, catFilters, dateFilters])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const pageSafe = Math.min(page, pageCount - 1)
  const paged = useMemo(() => filtered.slice(pageSafe * PAGE_SIZE, (pageSafe + 1) * PAGE_SIZE), [filtered, pageSafe])

  const counts = useMemo(() => {
    const c = { all: rows.length, paid: 0, notpaid: 0, refunded: 0 }
    for (const r of rows) c[r.status]++
    return c
  }, [rows])

  const toggleSort = (key: string) => { if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortKey(key); setSortDir('asc') } }
  const hasFilter = (key: string) => !!textFilters[key] || (catFilters[key]?.length ?? 0) > 0 || (dateFilters[key]?.length ?? 0) > 0
  const anyFilter = Object.values(textFilters).some(Boolean) || Object.values(catFilters).some(a => a?.length) || Object.values(dateFilters).some(a => a?.length)
  const clearAll = () => { setTextFilters({}); setCatFilters({}); setDateFilters({}) }

  // Export the currently filtered/sorted rows (all of them, not just the visible page).
  const exportCsv = () => {
    const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const headers = [...COLS.map(c => c.label), 'SKU', 'Net settled']
    const lines = [headers.join(',')]
    for (const r of filtered) lines.push([...COLS.map(c => csvCell(c.get(r))), csvCell(r.sku || ''), csvCell(r.net)].join(','))
    return lines.join('\n')
  }

  const monthName = (mo: string) => ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][parseInt(mo, 10)] || mo
  const dayNum = (day: string) => parseInt(day.slice(8, 10), 10)
  const toggleDays = (colKey: string, days: string[], on: boolean) => {
    setDateFilters(prev => { const cur = new Set(prev[colKey] || []); if (on) days.forEach(d => cur.add(d)); else days.forEach(d => cur.delete(d)); return { ...prev, [colKey]: Array.from(cur) } })
  }
  const daysUnder = (tree: Record<string, Record<string, Set<string>>>, y?: string, mo?: string): string[] => {
    const out: string[] = []
    for (const yy in tree) { if (y && yy !== y) continue; for (const mm in tree[yy]) { if (mo && mm !== mo) continue; tree[yy][mm].forEach(d => out.push(d)) } }
    return out
  }
  const allChecked = (colKey: string, days: string[]) => { const sel = new Set(dateFilters[colKey] || []); return days.length > 0 && days.every(d => sel.has(d)) }
  const someChecked = (colKey: string, days: string[]) => { const sel = new Set(dateFilters[colKey] || []); return days.some(d => sel.has(d)) }
  const treeNodeOpen = (k: string) => dateTreeOpen[k] ?? false
  const toggleNode = (k: string) => setDateTreeOpen(prev => ({ ...prev, [k]: !(prev[k] ?? false) }))

  const tabs: { key: 'all' | OrderStatus; label: string; n: number }[] = [
    { key: 'all', label: 'All', n: counts.all },
    { key: 'paid', label: 'Paid', n: counts.paid },
    { key: 'notpaid', label: 'Not paid', n: counts.notpaid },
    { key: 'refunded', label: 'Refunded', n: counts.refunded },
  ]

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' as const, alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 700 }}>Order date:</span>
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: 3 }}>
          {([['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['3mo', 'Last 3 months'], ['all', 'All'], ['custom', 'Custom']] as [typeof win, string][]).map(([key, label]) => (
            <button key={key} onClick={() => setWin(key)} style={{
              padding: '5px 11px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
              background: win === key ? 'var(--accent)' : 'transparent', color: win === key ? '#fff' : 'var(--text2)',
            }}>{label}</button>
          ))}
        </div>
        {win === 'custom' && (
          <DateRangePicker from={customFrom} to={customTo} onApply={(f, t) => { setCustomFrom(f); setCustomTo(t) }} />
        )}
      </div>

      <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' as const, alignItems: 'center' }}>
        {tabs.map(t => (
          <button key={t.key} onClick={() => setBucket(t.key)} style={{
            padding: '6px 14px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 700,
            border: bucket === t.key ? '2px solid var(--accent)' : '1px solid var(--border)',
            background: bucket === t.key ? 'var(--accent)' : 'var(--surface)',
            color: bucket === t.key ? '#fff' : 'var(--text2)',
          }}>{t.label} {loading ? '' : t.n.toLocaleString()}</button>
        ))}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
          <button onClick={() => _xg.handleExport({ rowCount: filtered.length, summary: anyFilter ? 'filtered' : undefined, getCsv: exportCsv, filename: `recon-orders-${win}-${new Date().toISOString().slice(0, 10)}.csv` })} disabled={loading || !filtered.length || _xg.disabled} title={anyFilter ? 'Export the filtered rows' : 'Export all rows in this window'} style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: filtered.length ? 'var(--text2)' : 'var(--text3)', cursor: filtered.length ? 'pointer' : 'not-allowed', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Download size={12} /> {_xg.label}{(_xg.status==='none'||_xg.status==='owner') && anyFilter ? ' (filtered)' : ''}
          </button>
          {anyFilter && (
            <button onClick={clearAll} style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--accent)', cursor: 'pointer', fontSize: 12, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}><X size={12} /> Clear filters</button>
          )}
        </div>
      </div>

      <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 8 }}>
        Showing {win === '7d' ? 'orders from the last 7 days' : win === '30d' ? 'orders from the last 30 days' : win === '3mo' ? 'orders from the last 3 months' : win === 'all' ? 'all orders' : 'a custom date range'} (by order date). Counts above reflect this window. Click a header to sort; the funnel to filter (date columns use a Year ▸ Month ▸ Day tree). Status by net settlement amount: no settlement = not paid · net &le; 0 = refunded · net &gt; 0 = paid.
      </div>

      {loading ? (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 24, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
      ) : (
        <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'auto', maxHeight: 560 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12, minWidth: 1040 }}>
            <thead style={{ background: 'var(--bg2)', position: 'sticky' as const, top: 0, zIndex: 10 }}>
              <tr>
                {COLS.map(col => (
                  <th key={col.key} style={{ padding: '8px 10px', textAlign: col.align === 'right' ? 'right' as const : 'left' as const, whiteSpace: 'nowrap' as const, position: 'relative' as const, userSelect: 'none' as const, background: 'var(--bg2)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, justifyContent: col.align === 'right' ? 'flex-end' : 'flex-start' }}>
                      <span onClick={() => toggleSort(col.key)} style={{ cursor: 'pointer', fontSize: 11, fontWeight: 700, color: sortKey === col.key ? 'var(--accent)' : 'var(--text3)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        {col.label}{sortKey === col.key && (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                      </span>
                      <button onClick={() => setOpenFilter(openFilter === col.key ? null : col.key)} title="Filter" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 1, display: 'inline-flex', color: hasFilter(col.key) ? 'var(--accent)' : 'var(--text3)', opacity: hasFilter(col.key) ? 1 : 0.45 }}><Filter size={11} /></button>
                    </div>
                    {openFilter === col.key && (
                      <div ref={popRef} style={{ position: 'absolute' as const, top: '100%', left: 0, marginTop: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 7, boxShadow: '0 6px 20px rgba(0,0,0,0.14)', padding: 10, zIndex: 50, minWidth: 170, textAlign: 'left' as const }}>
                        {col.type === 'category' ? (
                          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 3, maxHeight: 220, overflowY: 'auto' as const }}>
                            {(catOptions[col.key] || []).map(opt => { const cur = catFilters[col.key] || []; const on = cur.includes(opt); return (
                              <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text2)', cursor: 'pointer', padding: '2px 0' }}>
                                <input type="checkbox" checked={on} onChange={() => setCatFilters(prev => { const c = prev[col.key] || []; const next = c.includes(opt) ? c.filter(x => x !== opt) : [...c, opt]; return { ...prev, [col.key]: next } })} />{opt}
                              </label>) })}
                          </div>
                        ) : col.type === 'date' ? (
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
              </tr>
            </thead>
            <tbody>
              {paged.map((r, i) => (
                <tr key={r.order_id + i} style={{ borderTop: '1px solid var(--border)' }}>
                  {COLS.map(col => (
                    <td key={col.key} style={{ padding: '8px 10px', textAlign: col.align === 'right' ? 'right' as const : 'left' as const, color: 'var(--text2)', whiteSpace: col.key === 'order_id' || col.key === 'tracking_ids' ? 'nowrap' as const : undefined }}>
                      {col.render ? col.render(r) : (col.get(r) || '—')}
                    </td>
                  ))}
                </tr>
              ))}
              {!filtered.length && (
                <tr><td colSpan={COLS.length} style={{ padding: 24, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>No orders in this view.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {!loading && filtered.length > PAGE_SIZE && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }}>
          <span style={{ fontSize: 12, color: 'var(--text3)' }}>
            Showing {(pageSafe * PAGE_SIZE + 1).toLocaleString()}–{Math.min((pageSafe + 1) * PAGE_SIZE, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={pageSafe === 0} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: pageSafe === 0 ? 'var(--text3)' : 'var(--text2)', cursor: pageSafe === 0 ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 700 }}>Prev</button>
            <span style={{ fontSize: 12, color: 'var(--text2)', fontFamily: 'var(--font-mono)' }}>{pageSafe + 1} / {pageCount}</span>
            <button onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))} disabled={pageSafe >= pageCount - 1} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: pageSafe >= pageCount - 1 ? 'var(--text3)' : 'var(--text2)', cursor: pageSafe >= pageCount - 1 ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 700 }}>Next</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ════════════════════════════ Recon overview ════════════════════════════
// Month by month: did every order get paid, what did the platforms take, were we paid the
// right amount, how fast, and what did we keep. Same numbers as the Charges tab (loadChargeRows).
type ClaimAction = 'open' | 'claim_raised' | 'recovered' | 'written_off' | 'not_an_issue'
interface Claim { order_id: string; action: ClaimAction; amount: number | null; note: string | null; updated_by: string | null; updated_at: string }
const CLAIM_LABEL: Record<ClaimAction, string> = { open: 'Not done yet', claim_raised: 'Claim raised', recovered: 'Recovered', written_off: 'Written off', not_an_issue: 'Not an issue' }
type Problem = 'Not paid' | 'Paid less' | 'Paid more'
export interface PlatSum { orders: number; paid: number; sale: number; comm: number; closing: number; gst: number; tcsTds: number; refunds: number; refundN: number; payDays: number[] }
const PLATS = ['Amazon', 'Flipkart', 'Website'] as const

export function summarizeCharges(rows: ChargeRow[]) {
  const by: Record<string, PlatSum> = {}
  for (const p of PLATS) by[p] = { orders: 0, paid: 0, sale: 0, comm: 0, closing: 0, gst: 0, tcsTds: 0, refunds: 0, refundN: 0, payDays: [] }
  const problems: { row: ChargeRow; problem: Problem; amount: number; detail: string }[] = []
  let overCommission = 0
  for (const r of rows) {
    const s = by[r.platform]; if (!s) continue
    s.orders++
    const a = r.agg
    if (!a) { problems.push({ row: r, problem: 'Not paid', amount: 0, detail: 'No payment line in Recon' }); continue }
    s.paid++
    s.sale += a.sale || 0
    s.comm += Math.abs(a.commission || 0); s.closing += Math.abs(a.closing || 0); s.gst += Math.abs(a.gstOnFees || 0)
    s.tcsTds += Math.abs(a.tcs || 0) + Math.abs(a.tds || 0)
    if (a.returned) { s.refunds += -(a.reverseResidual || 0); s.refundN++ }
    const od = parseAnyDate(r.order_date), pd = parseAnyDate(r.payment_date)
    if (od && pd && pd >= od) s.payDays.push((pd.getTime() - od.getTime()) / 86400000)
    const e = r.exp
    if (e && r.platform !== 'Website') overCommission += Math.max(0, Math.abs(a.commission || 0) - e.expComm)
    if (e?.flagged && e.gap != null) problems.push({ row: r, problem: e.gap < 0 ? 'Paid less' : 'Paid more', amount: Math.abs(e.gap), detail: e.reason || '' })
  }
  return { by, problems, overCommission }
}

function ReconOverview() {
  const supabase = createClient()
  const now = new Date()
  const months = useMemo(() => Array.from({ length: 6 }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }).reverse(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [])
  const [loadedThrough, setLoadedThrough] = useState<Date | null>(null)
  const [month, setMonth] = useState<string | null>(null)
  const [rows, setRows] = useState<ChargeRow[] | null>(null)
  const [claims, setClaims] = useState<Record<string, Claim>>({})
  const [loading, setLoading] = useState(false)
  const [probF, setProbF] = useState<'all' | Problem>('all')
  const [actF, setActF] = useState<'all' | 'pending' | 'done'>('pending')
  const [sort, setSort] = useState<{ k: 'amount' | 'date'; d: 1 | -1 }>({ k: 'amount', d: -1 })
  const [drafts, setDrafts] = useState<Record<string, { action: ClaimAction; amount: string; note: string }>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  // A month counts as fully loaded when Amazon AND Flipkart are uploaded to at least 30 days past
  // its end (Flipkart pays ~24 days after the order).
  const monthEnd = (m: string) => new Date(+m.slice(0, 4), +m.slice(5, 7), 0)
  const isLoaded = useCallback((m: string) => !!loadedThrough && monthEnd(m).getTime() + 30 * 86400000 <= loadedThrough.getTime(), [loadedThrough])
  useEffect(() => {
    void (async () => {
      const { data } = await supabase.from('settlement_uploads').select('platform, period_end, deposit_date, row_count')
      const latest = (p: string) => ((data || []) as { platform: string; period_end: string | null; deposit_date: string | null; row_count: number | null }[])
        .filter(u => u.platform === p && (u.row_count || 0) > 0).map(u => parseAnyDate(p === 'amazon' ? (u.period_end || u.deposit_date) : u.deposit_date))
        .filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] || null
      const a = latest('amazon'), f = latest('flipkart')
      const lt = a && f ? (a < f ? a : f) : (a || f)
      setLoadedThrough(lt)
      const ok = months.filter(m => !!lt && monthEnd(m).getTime() + 30 * 86400000 <= lt.getTime())
      setMonth(ok[ok.length - 1] || months[months.length - 1])
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadClaims = useCallback(async () => {
    const all = await fetchAllRows<Claim>((f, t) => supabase.from('recon_claims').select('*').order('order_id').range(f, t))
    const m: Record<string, Claim> = {}; for (const c of all) m[c.order_id] = c; setClaims(m)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!month) return
    let off = false
    setLoading(true); setRows(null)
    const from = `${month}-01`, to = (() => { const d = monthEnd(month); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
    void Promise.all([loadChargeRows(supabase, { from, to }), loadClaims()]).then(([r]) => { if (!off) { setRows(r); setLoading(false) } })
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month])

  const sum = useMemo(() => rows ? summarizeCharges(rows) : null, [rows])
  const inr = (n: number) => '₹' + (Math.abs(n) >= 1e7 ? (n / 1e7).toFixed(2) + ' Cr' : Math.abs(n) >= 1e5 ? (n / 1e5).toFixed(2) + ' L' : Math.round(n).toLocaleString('en-IN'))
  const pct = (a: number, b: number) => b ? (a / b * 100).toFixed(1) + '%' : '—'
  const ml = (m: string) => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
  const panel: CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12 }
  const th: CSSProperties = { textAlign: 'left', fontSize: 12, color: 'var(--text2)', fontWeight: 600, padding: '8px 12px', borderBottom: '1px solid var(--border)', background: 'var(--surface2)', whiteSpace: 'nowrap' }
  const td: CSSProperties = { padding: '8px 12px', borderBottom: '1px solid var(--border)', fontSize: 13 }
  const num: CSSProperties = { ...td, textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 12.5 }
  const Kpi = ({ tone, l, v, s, dashed, onClick, active }: { tone?: 'g' | 'a' | 'r' | 'm'; l: string; v: string | number; s: string; dashed?: boolean; onClick?: () => void; active?: boolean }) => (
    <div onClick={onClick} style={{ ...panel, padding: '14px 16px', borderStyle: dashed ? 'dashed' : 'solid', cursor: onClick ? 'pointer' : 'default', borderColor: active ? 'var(--text)' : 'var(--border)', boxShadow: active ? '0 0 0 1px var(--text)' : 'none' }}>
      <div style={{ fontSize: 12.5, color: 'var(--text2)', fontWeight: 500 }}>{l}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 600, marginTop: 4, color: tone === 'g' ? 'var(--dispatched)' : tone === 'a' ? 'var(--today)' : tone === 'r' ? 'var(--critical)' : tone === 'm' ? 'var(--text3)' : 'var(--text)' }}>{v}</div>
      <div style={{ fontSize: 12, color: 'var(--text3)' }}>{s}</div>
    </div>)
  const Sec = ({ n, t, q, children }: { n: string; t: string; q: string; children: ReactNode }) => (
    <div><div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)', border: '1px solid var(--border2)', borderRadius: 6, padding: '0 6px' }}>{n}</span>
      <span style={{ fontSize: 16, fontWeight: 600 }}>{t}</span><span style={{ color: 'var(--text3)', fontSize: 13 }}>{q}</span></div>{children}</div>)
  const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }

  const saveClaim = async (oid: string) => {
    const d = drafts[oid]; if (!d) return
    setSaving(oid); setMsg(null)
    const { data: { user } } = await supabase.auth.getUser()
    const row = { order_id: oid, action: d.action, amount: d.amount.trim() ? Number(d.amount) : null, note: d.note.trim() || null, updated_by: user?.email ?? null, updated_at: new Date().toISOString() }
    const { error } = await supabase.from('recon_claims').upsert(row)
    if (error) setMsg('Could not save: ' + error.message)
    else { setClaims(c => ({ ...c, [oid]: row as Claim })); setDrafts(p => { const n = { ...p }; delete n[oid]; return n }) }
    setSaving(null)
  }

  if (!month) return <div style={{ color: 'var(--text3)', padding: 20 }}>Loading…</div>
  const by = sum?.by
  const tot = by ? PLATS.reduce((t, p) => ({ orders: t.orders + by[p].orders, paid: t.paid + by[p].paid }), { orders: 0, paid: 0 }) : { orders: 0, paid: 0 }
  const fees = (s: PlatSum) => s.comm + s.closing + s.gst
  const mp = by ? [by.Amazon, by.Flipkart] : []
  const mpSale = mp.reduce((a, s) => a + s.sale, 0), mpFees = mp.reduce((a, s) => a + fees(s), 0), mpTax = mp.reduce((a, s) => a + s.tcsTds, 0), mpRef = mp.reduce((a, s) => a + s.refunds, 0), mpPaid = mp.reduce((a, s) => a + s.paid, 0)
  const avg = (a: number[]) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null
  const probs = sum?.problems || []
  const less = probs.filter(p => p.problem === 'Paid less'), notPaid = probs.filter(p => p.problem === 'Not paid')
  const isDone = (oid: string) => { const c = claims[oid]; return !!c && c.action !== 'open' }
  const recovered = probs.reduce((a, p) => a + (claims[p.row.order_id]?.action === 'recovered' ? (claims[p.row.order_id]?.amount || 0) : 0), 0)
  const list = probs.filter(p => (probF === 'all' || p.problem === probF) && (actF === 'all' || (actF === 'done' ? isDone(p.row.order_id) : !isDone(p.row.order_id))))
    .sort((a, b) => sort.k === 'amount' ? (a.amount - b.amount) * sort.d : String(a.row.order_date || '').localeCompare(String(b.row.order_date || '')) * sort.d)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <div style={{ ...panel, display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, color: 'var(--text3)', marginRight: 4 }}>Order month</span>
        {months.map(m => { const on = m === month, ok = isLoaded(m); return (
          <button key={m} onClick={() => setMonth(m)} title={ok ? '' : 'Not fully loaded yet'} style={{ padding: '6px 12px', borderRadius: 20, border: `1px ${ok || on ? 'solid' : 'dashed'} ${on ? 'var(--text)' : 'var(--border2)'}`, background: on ? 'var(--text)' : 'var(--surface)', color: on ? '#fff' : ok ? 'var(--text2)' : 'var(--text3)', fontSize: 12.5, fontWeight: 500, cursor: 'pointer' }}>{ml(m)}</button>) })}
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)' }}>Dashed months aren&apos;t fully uploaded yet{loadedThrough ? ` · Amazon and Flipkart loaded to ${loadedThrough.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}</span>
      </div>
      {!isLoaded(month) && <div style={{ ...panel, background: 'var(--today-bg)', borderColor: 'var(--today)', padding: '10px 14px', fontSize: 13, color: 'var(--today)' }}>{ml(month)} isn&apos;t fully uploaded yet, so many orders will show as not paid. Upload the latest settlement files in the Inbox first.</div>}
      {loading || !by ? <div style={{ ...panel, padding: 30, textAlign: 'center', color: 'var(--text3)' }}>Working out {ml(month)}… this reads every order and payment line, so it takes a few seconds.</div> : (<>
        <Sec n="1" t="Did we get paid for every order?" q="Every dispatched order should have a payment line.">
          <div style={grid}>
            <Kpi l="Orders dispatched" v={tot.orders.toLocaleString('en-IN')} s={ml(month)} />
            <Kpi tone="g" l="Paid" v={tot.paid.toLocaleString('en-IN')} s={`${pct(tot.paid, tot.orders)} have a payment line`} />
            <Kpi tone={notPaid.length ? 'r' : 'g'} l="Not paid" v={notPaid.length} s="click to list them" onClick={() => { setProbF('Not paid'); setActF('all'); document.getElementById('rc-work')?.scrollIntoView({ behavior: 'smooth' }) }} active={probF === 'Not paid'} />
          </div>
          <div style={{ ...panel, overflow: 'hidden', marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>Platform</th><th style={{ ...th, textAlign: 'right' }}>Dispatched</th><th style={{ ...th, textAlign: 'right' }}>Paid</th><th style={{ ...th, textAlign: 'right' }}>Not paid</th><th style={th}>Status</th></tr></thead>
              <tbody>{PLATS.map(p => { const s = by[p], u = s.orders - s.paid; return (
                <tr key={p}><td style={td}>{p}</td><td style={num}>{s.orders}</td><td style={num}>{s.paid}</td><td style={num}>{u}</td>
                  <td style={td}><span style={{ fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: u === 0 ? 'var(--dispatched-bg)' : u < 10 ? 'var(--today-bg)' : 'var(--critical-bg)', color: u === 0 ? 'var(--dispatched)' : u < 10 ? 'var(--today)' : 'var(--critical)' }}>{u === 0 ? 'All paid' : `${u} to chase`}</span></td></tr>) })}</tbody></table>
          </div>
        </Sec>

        <Sec n="2" t="What the platforms take" q="Fees as a share of the sale value.">
          <div style={grid}>
            <Kpi l="Sale value" v={inr(mpSale)} s="Amazon + Flipkart, before tax" />
            <Kpi tone="r" l="Platform fees" v={inr(mpFees)} s={`${pct(mpFees, mpSale)} of sales`} />
            <Kpi l="Amazon fees" v={pct(fees(by.Amazon), by.Amazon.sale)} s={inr(fees(by.Amazon))} />
            <Kpi l="Flipkart fees" v={pct(fees(by.Flipkart), by.Flipkart.sale)} s={inr(fees(by.Flipkart))} />
          </div>
          <div style={{ ...panel, overflow: 'hidden', marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}><thead><tr><th style={th}>Platform</th><th style={{ ...th, textAlign: 'right' }}>Sale</th><th style={{ ...th, textAlign: 'right' }}>Commission</th><th style={{ ...th, textAlign: 'right' }}>Closing fee</th><th style={{ ...th, textAlign: 'right' }}>GST on fees</th><th style={{ ...th, textAlign: 'right' }}>TCS + TDS</th><th style={{ ...th, textAlign: 'right' }}>Total taken</th><th style={{ ...th, textAlign: 'right' }}>% of sale</th></tr></thead>
              <tbody>{PLATS.filter(p => by[p].sale > 0).map(p => { const s = by[p], t = fees(s) + s.tcsTds; return (
                <tr key={p}><td style={td}>{p}{p === 'Website' ? <span style={{ color: 'var(--text3)', fontSize: 12 }}> · gateway fee</span> : null}</td><td style={num}>{inr(s.sale)}</td><td style={num}>{inr(s.comm)}</td><td style={num}>{inr(s.closing)}</td><td style={num}>{inr(s.gst)}</td><td style={num}>{inr(s.tcsTds)}</td><td style={{ ...num, fontWeight: 700 }}>{inr(t)}</td><td style={{ ...num, fontWeight: 700 }}>{pct(t, s.sale)}</td></tr>) })}</tbody></table>
          </div>
        </Sec>

        <Sec n="3" t="Were we paid the right amount?" q="Actual payout against the rate card.">
          <div style={grid}>
            <Kpi tone={less.length ? 'r' : 'g'} l="Paid less than expected" v={less.length} s={`${inr(less.reduce((a, p) => a + p.amount, 0))} short`} onClick={() => { setProbF('Paid less'); setActF('all'); document.getElementById('rc-work')?.scrollIntoView({ behavior: 'smooth' }) }} active={probF === 'Paid less'} />
            <Kpi tone="r" l="Commission above the rate card" v={inr(sum!.overCommission)} s="Amazon + Flipkart · to claim back" />
            <Kpi tone="a" l="Claims raised" v={probs.filter(p => claims[p.row.order_id]?.action === 'claim_raised').length} s={`of ${probs.length} problem orders`} />
            <Kpi tone="g" l="Recovered" v={inr(recovered)} s="from rows marked Recovered" />
          </div>
        </Sec>

        <Sec n="4" t="How fast we get paid" q="Days from order to payout, average.">
          <div style={grid}>
            {PLATS.map(p => { const a = avg(by[p].payDays); return <Kpi key={p} tone={a == null ? 'm' : undefined} dashed={a == null} l={p} v={a == null ? '—' : `${a.toFixed(1)} days`} s={a == null ? (p === 'Website' ? 'needs COD remittance files' : 'no payout dates yet') : `${by[p].payDays.length} paid orders`} /> })}
          </div>
        </Sec>

        <Sec n="5" t="What we keep" q="After platform fees and refunds.">
          <div style={grid}>
            <Kpi l="After fees" v={inr(mpSale - mpFees - mpTax)} s={`${pct(mpSale - mpFees - mpTax, mpSale)} of sales`} />
            <Kpi tone="r" l="Taken back for refunds" v={inr(mpRef)} s={`${by.Amazon.refundN + by.Flipkart.refundN} refunded or returned orders`} />
            <Kpi tone="g" l="Kept after fees and refunds" v={inr(mpSale - mpFees - mpTax - mpRef)} s={`${pct(mpSale - mpFees - mpTax - mpRef, mpSale)} of sales`} />
            <Kpi l="Per order" v={inr(mpPaid ? (mpSale - mpFees - mpTax - mpRef) / mpPaid : 0)} s="Amazon + Flipkart, average" />
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 8 }}>&quot;Taken back for refunds&quot; is the net amount Amazon and Flipkart deducted from payouts for refunded or returned orders, after reversing part of their fees.</div>
        </Sec>

        {/* Work list */}
        <div id="rc-work" style={{ ...panel, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>Orders to sort out · {ml(month)}</span>
            <span style={{ color: 'var(--text3)', fontSize: 13 }}>{list.length} shown</span>
            <span style={{ marginLeft: 12, display: 'flex', gap: 6 }}>{(['all', 'Not paid', 'Paid less', 'Paid more'] as const).map(k => (
              <button key={k} onClick={() => setProbF(k)} style={{ padding: '5px 11px', borderRadius: 16, border: `1px solid ${probF === k ? 'var(--text)' : 'var(--border)'}`, background: 'var(--surface)', fontSize: 12.5, fontWeight: probF === k ? 600 : 500, cursor: 'pointer', color: 'var(--text)' }}>{k === 'all' ? 'All problems' : k} <span style={{ color: 'var(--text3)' }}>{k === 'all' ? probs.length : probs.filter(p => p.problem === k).length}</span></button>))}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>{([['pending', 'Not done yet'], ['done', 'Done'], ['all', 'All']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setActF(k)} style={{ padding: '5px 11px', borderRadius: 16, border: `1px solid ${actF === k ? 'var(--text)' : 'var(--border)'}`, background: actF === k ? 'var(--text)' : 'var(--surface)', color: actF === k ? '#fff' : 'var(--text2)', fontSize: 12.5, cursor: 'pointer' }}>{l}</button>))}</span>
          </div>
          {msg && <div style={{ padding: '8px 16px', color: 'var(--critical)', fontSize: 13 }}>{msg}</div>}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1050 }}>
              <thead><tr>
                <th style={th}>Order</th><th style={th}>Platform</th>
                <th style={{ ...th, cursor: 'pointer' }} onClick={() => setSort(s => ({ k: 'date', d: s.k === 'date' ? (-s.d as 1 | -1) : -1 }))}>Order date {sort.k === 'date' ? (sort.d > 0 ? '▲' : '▼') : '⇅'}</th>
                <th style={th}>Problem</th>
                <th style={{ ...th, textAlign: 'right', cursor: 'pointer' }} onClick={() => setSort(s => ({ k: 'amount', d: s.k === 'amount' ? (-s.d as 1 | -1) : -1 }))}>Gap {sort.k === 'amount' ? (sort.d > 0 ? '▲' : '▼') : '⇅'}</th>
                <th style={th}>Detail</th><th style={th}>What was done</th><th style={th}>Recovered ₹</th><th style={th}>Note</th><th style={th} />
              </tr></thead>
              <tbody>
                {list.slice(0, 200).map(p => {
                  const oid = p.row.order_id, c = claims[oid], d = drafts[oid] || { action: c?.action || 'open', amount: c?.amount != null ? String(c.amount) : '', note: c?.note || '' }
                  const dirty = !!drafts[oid]
                  const set = (patch: Partial<typeof d>) => setDrafts(x => ({ ...x, [oid]: { ...d, ...patch } }))
                  const inp: CSSProperties = { padding: '5px 7px', border: '1px solid var(--border2)', borderRadius: 7, fontSize: 12.5, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'var(--font-sans)' }
                  return (
                    <tr key={oid + p.problem}>
                      <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{oid}</td><td style={td}>{p.row.platform}</td>
                      <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize: 12.5, whiteSpace: 'nowrap' }}>{p.row.order_date || ''}</td>
                      <td style={td}><span style={{ fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 10, whiteSpace: 'nowrap', background: p.problem === 'Paid more' ? 'var(--bg2)' : 'var(--critical-bg)', color: p.problem === 'Paid more' ? 'var(--text2)' : 'var(--critical)' }}>{p.problem}</span></td>
                      <td style={num}>{p.amount ? inr(p.amount) : '—'}</td>
                      <td style={{ ...td, color: 'var(--text2)' }}>{p.detail}</td>
                      <td style={td}><select value={d.action} onChange={e => set({ action: e.target.value as ClaimAction })} style={inp}>{(Object.keys(CLAIM_LABEL) as ClaimAction[]).map(k => <option key={k} value={k}>{CLAIM_LABEL[k]}</option>)}</select></td>
                      <td style={td}><input value={d.amount} onChange={e => set({ amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="—" style={{ ...inp, width: 90, fontFamily: 'var(--font-mono)' }} /></td>
                      <td style={td}><input value={d.note} onChange={e => set({ note: e.target.value })} placeholder={c?.updated_by ? `by ${c.updated_by.split('@')[0]}` : 'Claim ID, remark…'} style={{ ...inp, width: 180 }} /></td>
                      <td style={td}>{dirty && <button disabled={saving === oid} onClick={() => saveClaim(oid)} style={{ padding: '5px 11px', borderRadius: 7, border: '1px solid var(--text)', background: 'var(--text)', color: '#fff', fontSize: 12.5, cursor: 'pointer' }}>{saving === oid ? 'Saving…' : 'Save'}</button>}</td>
                    </tr>)
                })}
                {!list.length && <tr><td colSpan={10} style={{ ...td, textAlign: 'center', color: 'var(--text3)', padding: 24 }}>Nothing here. {actF === 'pending' ? 'Every problem order has an action.' : ''}</td></tr>}
              </tbody>
            </table>
          </div>
          {list.length > 200 && <div style={{ padding: '10px 16px', color: 'var(--text3)', fontSize: 12.5 }}>Showing the first 200 of {list.length}. Narrow it with the filters above.</div>}
        </div>
      </>)}
    </div>
  )
}
