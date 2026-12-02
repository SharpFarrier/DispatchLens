// Settlement parsers ported from ReconLens (battle-tested column mappings).
// Amazon: MTR/flat-file TSV (.txt), deduped by settlement-id.
// Flipkart: settlement .xlsx ("Orders" sheet), deduped by NEFT ID.

export interface SettlementRow {
  platform: 'amazon' | 'flipkart' | 'website'
  order_id: string | null
  order_item_code: string | null
  sku: string | null
  amount: number
  transaction_type: string | null
  amount_description: string | null
  dedup_key: string          // settlement-id (amazon) / neft_id (flipkart) / payment-id (aggregator)
  settlement_date: string | null
  raw: Record<string, unknown>
}

export interface ParsedFile {
  platform: 'amazon' | 'flipkart' | 'website'
  rows: SettlementRow[]
  dedupIds: string[]         // all distinct settlement-ids / neft-ids / payment-ids in the file
}

// ── TSV parser (Amazon flat file) ──
function parseTSV(text: string): Record<string, string>[] {
  const lines = text.split('\n').filter(l => l.trim())
  if (!lines.length) return []
  const headers = lines[0].split('\t').map(h => h.trim())
  return lines.slice(1).map(line => {
    const vals = line.split('\t')
    const row: Record<string, string> = {}
    headers.forEach((h, i) => { row[h] = (vals[i] || '').trim() })
    return row
  })
}

// Amazon: parse a .txt settlement flat-file into settlement lines.
export function parseAmazonText(text: string): ParsedFile {
  const raw = parseTSV(text)
  const dedupSet = new Set<string>()
  const rows: SettlementRow[] = []
  for (const r of raw) {
    const settleId = String(r['settlement-id'] || '').trim()
    if (settleId) dedupSet.add(settleId)
    // Keep only actual order/transaction lines (skip file header/summary rows without a settlement id).
    rows.push({
      platform: 'amazon',
      order_id: (r['order-id'] || '').trim() || null,
      order_item_code: (r['order-item-code'] || '').trim() || null,
      sku: (r['sku'] || '').trim() || null,
      amount: parseFloat(r['amount']) || 0,
      transaction_type: (r['transaction-type'] || '').trim() || null,
      amount_description: (r['amount-description'] || '').trim() || null,
      dedup_key: settleId,
      settlement_date: (r['deposit-date'] || r['settlement-start-date'] || '').trim() || null,
      raw: r,
    })
  }
  return { platform: 'amazon', rows, dedupIds: [...dedupSet] }
}

// ── Flipkart XLSX ──
// SheetJS is loaded on demand from CDN (no npm dependency added).
let xlsxPromise: Promise<unknown> | null = null
function loadXLSX(): Promise<unknown> {
  if (typeof window !== 'undefined' && (window as unknown as { XLSX?: unknown }).XLSX) {
    return Promise.resolve((window as unknown as { XLSX: unknown }).XLSX)
  }
  if (xlsxPromise) return xlsxPromise
  xlsxPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
    s.onload = () => resolve((window as unknown as { XLSX: unknown }).XLSX)
    s.onerror = () => reject(new Error('Failed to load spreadsheet reader (XLSX CDN)'))
    document.head.appendChild(s)
  })
  return xlsxPromise
}

type XLSXLike = {
  read: (data: ArrayBuffer, opts: { type: string }) => { SheetNames: string[]; Sheets: Record<string, unknown> }
  utils: { sheet_to_json: (ws: unknown, opts: { header: 1 }) => unknown[][] }
}

// Flipkart: parse a settlement .xlsx buffer into settlement lines.
export async function parseFlipkartBuffer(buf: ArrayBuffer): Promise<ParsedFile> {
  const XLSX = (await loadXLSX()) as XLSXLike
  const wb = XLSX.read(buf, { type: 'array' })
  const sheetName = wb.SheetNames.find(n => n === 'Orders') || wb.SheetNames[0]
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 })

  // Header row is detected by the presence of "Order item ID" (within first 5 rows).
  let hi = -1
  for (let i = 0; i < Math.min(grid.length, 5); i++) {
    if (grid[i] && grid[i].some(c => String(c || '').includes('Order item ID'))) { hi = i; break }
  }
  if (hi === -1) throw new Error('Flipkart file: could not find the "Order item ID" header row')

  const headers = grid[hi].map(h => String(h || '').trim().replace(/\n/g, ' ').replace(/\r/g, ''))
  const bankCol = headers.find(h => h.includes('Bank Settlement Value')) || ''

  const dedupSet = new Set<string>()
  const rows: SettlementRow[] = []
  for (const row of grid.slice(hi + 1)) {
    if (!row || row.length < 4) continue
    const obj: Record<string, unknown> = {}
    headers.forEach((h, i) => { obj[h] = row[i] !== undefined ? row[i] : '' })
    const oid = String(obj['Order item ID'] || '').trim()
    if (!oid || oid === 'Order item ID') continue
    const amt = parseFloat(String(obj[bankCol] || 0)) || 0
    const payDate = String(obj['Payment Date'] || '').trim()
    // Dedup per settlement LINE, not by NEFT ID. In newer Flipkart "disbursement" reports the
    // "NEFT ID" column holds a status (e.g. "DISBURSEMENT_CREATED") that repeats on every row,
    // which collapses a whole file to one dedup id and makes every later file look duplicate.
    // Order item ID + payment date + amount uniquely identifies a line across payouts/returns.
    const rowKey = `${oid}|${payDate}|${amt.toFixed(2)}`
    dedupSet.add(rowKey)
    rows.push({
      platform: 'flipkart',
      order_id: String(obj['Order ID'] || '').trim() || null,
      order_item_code: oid || null,
      sku: String(obj['Seller SKU'] || '').trim() || null,
      amount: amt,
      transaction_type: (v => (v === 'Customer Return' || v === 'Logistics Return') ? v : 'Order')(String(obj['Return Type'] ?? '').trim()),
      amount_description: null,
      dedup_key: rowKey,
      settlement_date: payDate || null,
      raw: obj,
    })
  }
  return { platform: 'flipkart', rows, dedupIds: [...dedupSet] }
}

// Read a File as text (Amazon) or ArrayBuffer (Flipkart).
export function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('Read failed'))
    r.readAsText(file)
  })
}
export function readFileBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.onerror = () => reject(new Error('Read failed'))
    r.readAsArrayBuffer(file)
  })
}

// ── CSV parser (handles quoted fields containing commas/newlines) ──
// Needed because Razorpay's `notes` column is a JSON blob full of commas.
function parseCSV(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let field = '', row: string[] = [], inQuotes = false
  const src = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++ } else inQuotes = false }
      else field += c
    } else {
      if (c === '"') inQuotes = true
      else if (c === ',') { row.push(field); field = '' }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = '' }
      else field += c
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row) }
  const nonEmpty = rows.filter(r => r.some(v => v.trim() !== ''))
  if (!nonEmpty.length) return []
  const headers = nonEmpty[0].map(h => h.trim())
  return nonEmpty.slice(1).map(vals => {
    const o: Record<string, string> = {}
    headers.forEach((h, i) => { o[h] = (vals[i] ?? '').trim() })
    return o
  })
}

// Detect which aggregator a CSV is, from its header columns.
export function detectWebsiteAggregator(text: string): 'razorpay' | 'cashfree' | 'gokwik' | null {
  const firstLine = (text.split('\n')[0] || '').toLowerCase()
  if (firstLine.includes('merchant order id') && firstLine.includes('grand total')) return 'gokwik'
  if (firstLine.includes('order_id') && firstLine.includes('notes') && firstLine.includes('captured')) return 'razorpay'
  if (firstLine.includes('cashfree order id') || (firstLine.includes('order id') && firstLine.includes('payment mode'))) return 'cashfree'
  return null
}

// ── Razorpay CSV ──
// Join key = notes.merchant_order_id (the website order-id). Net = amount - fee - tax - amount_refunded.
// Amounts are in RUPEES. dedup by Razorpay payment id (`id`). Only captured payments count as paid.
export function parseRazorpayText(text: string): ParsedFile {
  const raw = parseCSV(text)
  const rows: SettlementRow[] = []
  const dedupSet = new Set<string>()
  for (const r of raw) {
    const payId = (r['id'] || '').trim()
    if (!payId) continue
    // Website order-id lives in the notes JSON as merchant_order_id.
    let orderId: string | null = null
    try { const n = JSON.parse(r['notes'] || '{}'); orderId = String(n.merchant_order_id || n.merchant_order_no || '').trim() || null } catch { orderId = null }
    const captured = (r['status'] || '').toLowerCase() === 'captured' || r['captured'] === '1'
    const gross = parseFloat(r['amount']) || 0
    const fee = parseFloat(r['fee']) || 0
    const tax = parseFloat(r['tax']) || 0
    const refunded = parseFloat(r['amount_refunded']) || 0
    const net = gross - fee - tax - refunded
    dedupSet.add(payId)
    rows.push({
      platform: 'website',
      order_id: orderId,
      order_item_code: null,
      sku: null,
      // Advance/prepaid online payment. Failed captures carry 0 so they never count as paid.
      amount: captured ? net : 0,
      transaction_type: 'advance',
      amount_description: 'razorpay',
      dedup_key: payId,
      settlement_date: (r['created_at'] || '').trim() || null,
      raw: r,
    })
  }
  return { platform: 'website', rows, dedupIds: [...dedupSet] }
}

// ── Cashfree CSV ──
// Join key = "Order Id" (already the website order-id, plain column). No fee/tax breakout,
// so net = Transaction Amount. dedup by "Cashfree Order ID". Only SUCCESS counts as paid.
export function parseCashfreeText(text: string): ParsedFile {
  const raw = parseCSV(text)
  const rows: SettlementRow[] = []
  const dedupSet = new Set<string>()
  for (const r of raw) {
    // Cashfree's export: "Order Id" is the website order-id; dedup on "Reference Id" (the unique
    // payment reference) falling back to "Bank Reference No." then order-id+time.
    const refId = (r['Reference Id'] || r['Cashfree Order ID'] || r['Bank Reference No.'] || '').trim()
    const orderId = (r['Order Id'] || '').trim() || null
    const key = refId || `${orderId}-${r['Transaction Time'] || ''}`
    if (!key) continue
    const success = (r['Transaction Status'] || '').toUpperCase() === 'SUCCESS'
    const refunded = (r['Refunded'] || '').toUpperCase() === 'YES' || (r['Refunded'] || '').toUpperCase() === 'TRUE'
    // Real Cashfree columns: Amount (gross), Service Charge + ST/GST (gateway cost), Settlement Amount (net received).
    const gross = parseFloat(r['Amount'] || r['Order Amount'] || r['Transaction Amount']) || 0
    const serviceCharge = parseFloat(r['Service Charge']) || 0
    const gst = parseFloat(r['ST/GST']) || 0
    const settlementAmt = parseFloat(r['Settlement Amount']) || 0
    const gatewayFee = serviceCharge + gst
    // Net received = Settlement Amount (gross - service charge - GST). Fall back to the computation
    // if the Settlement Amount column is blank on a given row.
    const net = settlementAmt || (gross - gatewayFee)
    dedupSet.add(key)
    rows.push({
      platform: 'website',
      order_id: orderId,
      order_item_code: null,
      sku: null,
      // Advance/prepaid online payment. Only SUCCESS and non-refunded carry the settled amount.
      amount: success ? (refunded ? 0 : net) : 0,
      transaction_type: 'advance',
      amount_description: 'cashfree',
      dedup_key: key,
      settlement_date: (r['Transaction Time'] || '').trim() || null,
      raw: { ...r, _gross: gross, _gateway_fee: gatewayFee, _service_charge: serviceCharge, _gst: gst, _settlement: settlementAmt },
    })
  }
  return { platform: 'website', rows, dedupIds: [...dedupSet] }
}

// ── GoKwik CSV (Shopify checkout order report) ──
// Join key = "Merchant Order ID" (the website order-id). This is an ORDER report, not a bank
// settlement, so there is NO fee column — the gateway fee (configurable %) is applied downstream.
// Paid        -> full "Grand Total" received online via GoKwik.
// Partial Paid -> only "Partial Paid Amount" came online; (Grand Total - Partial) is a COD
//                 receivable collected later by the courier (reconciled against the courier file).
// dedup by "Payment ID" (KWIK...). Cancelled orders carry 0 (no money kept).
export function parseGokwikText(text: string): ParsedFile {
  const raw = parseCSV(text)
  const rows: SettlementRow[] = []
  const dedup = new Set<string>()
  const num = (v: unknown) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n }
  for (const r of raw) {
    const orderId = (r['Merchant Order ID'] || r['Shopify Order Name'] || '').trim() || null
    const payId = (r['Payment ID'] || '').trim() || (orderId ? `GK-${orderId}` : '')
    if (!payId) continue
    const grand = num(r['Grand Total'])
    const partial = num(r['Partial Paid Amount'])
    const status = (r['Payment Status'] || '').trim()
    const cancelled = (r['Merchant Order Status'] || '').trim().toLowerCase() === 'cancelled'
    const isPartial = /partial/i.test(status)
    const onlineGross = cancelled ? 0 : (isPartial ? partial : grand)        // received online via GoKwik
    const codReceivable = cancelled ? 0 : (isPartial ? Math.max(0, grand - partial) : 0)
    dedup.add(payId)
    rows.push({
      platform: 'website',
      order_id: orderId,
      order_item_code: null,
      sku: null,
      amount: onlineGross,                 // gross received online; the % gateway fee is applied from config
      transaction_type: isPartial ? 'partial_cod' : 'advance',
      amount_description: 'gokwik',
      dedup_key: payId,
      settlement_date: (r['Payment At'] || '').trim() || null,
      raw: { ...r, _grand: grand, _partial: partial, _online_gross: onlineGross, _cod_receivable: codReceivable, _status: status, _cancelled: cancelled, _awb: (r['AWB Number'] || '').trim() },
    })
  }
  return { platform: 'website', rows, dedupIds: [...dedup] }
}

// ── COD remittance (courier → us) ──────────────────────────────────────────────
// Cash the courier collected on delivery and paid into our bank. Stored as Website
// settlement lines (amount_description 'cod') so it adds up with the online advance
// in the existing Recon tables. One line per parcel (AWB), deduped across files.
export interface CodRow {
  courier: 'Bluedart' | 'Shiprocket'
  awb: string
  ref: string | null          // order number the courier quotes (Bluedart REF NO)
  cod: number                 // COD amount collected
  remitted: number            // amount paid to us
  status: 'paid' | 'initiated' | 'not_paid'
  delivered: string | null    // YYYY-MM-DD (Bluedart: deposit date)
  remittedOn: string | null   // YYYY-MM-DD
  utr: string | null          // bank / remittance reference
  entity: string | null       // company the courier paid into
}
const MON: Record<string, string> = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' }
function codDate(s: unknown): string | null {
  const t = String(s ?? '').trim()
  let m = t.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/)                 // 28-JUL-26
  if (m && MON[m[2].toUpperCase()]) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${MON[m[2].toUpperCase()]}-${m[1].padStart(2, '0')}` }
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/)                                  // 2026-08-31 12:44:35
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/)                        // 31/08/2026
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return null
}
const codNum = (v: unknown) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isNaN(n) ? 0 : n }

export type CodKind = 'bluedart' | 'shiprocket_csv' | 'shiprocket_xlsx'
export function detectCodKind(fileName: string, text: string | null): CodKind | null {
  if (/\.xlsx$/i.test(fileName)) return 'shiprocket_xlsx'
  if (!text) return null
  if (/AWBNO#/i.test(text) && /BANK PAY REF/i.test(text)) return 'bluedart'
  const head = text.slice(0, 400).toLowerCase()
  if (head.includes('awb') && head.includes('order value') && head.includes('delivered date')) return 'shiprocket_csv'
  return null
}

// Bluedart COD remittance statement (fixed-width CSV with a banner + dashed rules).
export function parseBluedartCodText(text: string): CodRow[] {
  const entity = (text.match(/Portal Name\s*:\s*(.+)/i)?.[1] || '').trim() || null
  const out: CodRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const p = line.split(',').map(x => x.trim())
    if (p.length < 10 || !/^\d{9,14}$/.test(p[0])) continue
    const amt = codNum(p[3])
    out.push({ courier: 'Bluedart', awb: p[0], ref: p[5] || null, cod: amt, remitted: amt, status: 'paid',
      delivered: codDate(p[7]), remittedOn: codDate(p[9]), utr: p[8] || null, entity })
  }
  return out
}

// Shiprocket "COD remittance initiated" CSV (AWB, Delivered Date, Order Id, Courier, Order Value).
// The file name carries the remittance date and id, e.g. ..._2026-09-09_SRC11577101.csv.
export function parseShiprocketCodCsv(text: string, fileName: string): CodRow[] {
  const d = fileName.match(/(\d{4}-\d{2}-\d{2})/)?.[1] || null
  const ref = fileName.match(/(SRC\d+)/i)?.[1] || null
  return parseCSV(text).filter(r => (r['AWB'] || '').trim()).map(r => {
    const amt = codNum(r['Order Value'])
    return { courier: 'Shiprocket' as const, awb: r['AWB'].trim(), ref: null, cod: amt, remitted: amt, status: 'initiated' as const,
      delivered: codDate(r['Delivered Date']), remittedOn: d, utr: ref, entity: null }
  })
}

// Shiprocket remittance report (.xlsx): Awb, Remittance Status, Cod Or To Pay Amount,
// Amount Received From Carrier, Payment Refrence Number, …
export async function parseShiprocketCodBuffer(buf: ArrayBuffer): Promise<CodRow[]> {
  const XLSX = (await loadXLSX()) as XLSXLike
  const wb = XLSX.read(buf, { type: 'array' })
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })
  const hi = grid.findIndex(r => r && r.some(c => String(c || '').trim().toLowerCase() === 'awb'))
  if (hi === -1) throw new Error('Shiprocket remittance: could not find the "Awb" header')
  const h = grid[hi].map(x => String(x || '').trim().toLowerCase())
  const col = (name: string) => h.indexOf(name.toLowerCase())
  const cA = col('Awb'), cS = col('Remittance Status'), cC = col('Cod Or To Pay Amount'), cR = col('Amount Received From Carrier'), cR2 = col('Remittance Amount'), cU = col('Payment Refrence Number'), cD = col('Actual Delivery Date')
  const out: CodRow[] = []
  for (const r of grid.slice(hi + 1)) {
    const awb = String(r?.[cA] ?? '').trim(); if (!awb) continue
    const st = String(r[cS] ?? '').trim().toLowerCase()
    const cod = codNum(r[cC])
    const rem = codNum(cR >= 0 ? r[cR] : undefined) || codNum(cR2 >= 0 ? r[cR2] : undefined)
    out.push({ courier: 'Shiprocket', awb, ref: null, cod, remitted: st === 'paid' ? (rem || cod) : 0,
      status: st === 'paid' ? 'paid' : 'not_paid', delivered: codDate(r[cD]), remittedOn: null,
      utr: String(r[cU] ?? '').trim() || null, entity: null })
  }
  return out
}
