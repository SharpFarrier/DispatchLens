// FBA dispatch helpers: Amazon box label parsing, missing-box maths, and the
// "Manage FBA Inventory" report → FNSKU map. Pure functions (tested in node).

/** Amazon FBA box label barcode, e.g. FBA15K8XYZ12U000012 → { shipmentId: 'FBA15K8XYZ12', boxNo: 12 }. */
export function parseBoxLabel(raw: string): { shipmentId: string; boxNo: number } | null {
  const v = (raw || '').trim().toUpperCase()
  const m = v.match(/^(FBA[0-9A-Z]+)U(\d{3,})$/)
  if (!m) return null
  const boxNo = parseInt(m[2], 10)
  if (!boxNo) return null
  return { shipmentId: m[1], boxNo }
}

/** Box numbers 1..expected that have not been scanned yet. */
export function missingBoxes(scanned: number[], expected: number | null | undefined): number[] {
  if (!expected || expected < 1) return []
  const have = new Set(scanned)
  const out: number[] = []
  for (let i = 1; i <= expected; i++) if (!have.has(i)) out.push(i)
  return out
}

/** "1, 2, 3, 7, 9, 10, 11" → "1–3, 7, 9–11" (keeps long lists readable). */
export function compactRanges(nums: number[]): string {
  const s = [...nums].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < s.length; i++) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    parts.push(j > i ? `${s[i]}–${s[j]}` : `${s[i]}`)
    i = j
  }
  return parts.join(', ')
}

function splitLine(line: string, delim: string): string[] {
  if (delim === '\t') return line.split('\t').map(c => c.trim().replace(/^"|"$/g, ''))
  const out: string[] = []; let cur = ''; let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (ch === ',' && !q) { out.push(cur.trim()); cur = '' }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}

export interface InvRow { amazonSku: string; fnsku: string; asin: string }

/** Parse Amazon's Manage FBA Inventory report (tab-delimited .txt or .csv). Needs sku + fnsku columns. */
export function parseInventoryReport(text: string): { rows: InvRow[]; error?: string } {
  const lines = (text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim())
  if (lines.length < 2) return { rows: [], error: 'The file is empty' }
  const delim = lines[0].includes('\t') ? '\t' : ','
  const head = splitLine(lines[0], delim).map(h => h.toLowerCase().replace(/[\s_]+/g, '-'))
  const iSku = head.findIndex(h => h === 'sku' || h === 'seller-sku' || h === 'merchant-sku' || h === 'msku')
  const iFn = head.findIndex(h => h === 'fnsku' || h === 'fulfillment-channel-sku')
  const iAsin = head.findIndex(h => h === 'asin')
  if (iSku < 0 || iFn < 0) return { rows: [], error: 'Could not find the SKU and FNSKU columns — upload the Amazon Fulfilled Inventory or Manage FBA Inventory report' }
  const seen = new Set<string>()
  const rows: InvRow[] = []
  for (const l of lines.slice(1)) {
    const c = splitLine(l, delim)
    const fnsku = (c[iFn] || '').trim().toUpperCase()
    const amazonSku = (c[iSku] || '').trim()
    if (!fnsku || !amazonSku || seen.has(fnsku)) continue
    seen.add(fnsku)
    rows.push({ amazonSku, fnsku, asin: iAsin >= 0 ? (c[iAsin] || '').trim().toUpperCase() : '' })
  }
  return { rows }
}

export interface SkuMapRow { master_sku: string; amazon_sku: string | null; amazon_asin: string | null; other_sku: string | null; other_sku_2: string | null }

/** FBA listings reuse our Amazon SKU behind a prefix (SF-, FB-, FBA-, SFHT-, SF-HT-, HF-, or glued SF/FB).
 *  Candidate base SKUs to try against the SKU map, most specific first. */
export function skuCandidates(amazonSku: string): string[] {
  const s = amazonSku.trim()
  const out = [s]
  const dashed = ['SF-HT-', 'SFHT-', 'FBA-', 'SF-', 'FB-', 'HF-']
  const hit = dashed.find(p => s.toUpperCase().startsWith(p))
  if (hit) {
    const rest = s.slice(hit.length)
    out.push(rest, `HT-${rest}`, `HT${rest}`)
  } else {
    const glued = s.match(/^(SF|FB)([A-Z].*)$/i)   // SFMD-3x6BL → HTMD-3x6BL
    if (glued) out.push(`HT${glued[2]}`, glued[2], `HT-${glued[2]}`)
  }
  return [...new Set(out)]
}

/** Attach our master SKU to each report row: exact Amazon SKU, then the SKU without its FBA prefix, then ASIN.
 *  `conflict` = the SKU-name match and the ASIN match point at different SKUs (Amazon listing data looks wrong). */
export function mapToMaster(rows: InvRow[], map: SkuMapRow[]) {
  const bySku = new Map<string, string>(), byAsin = new Map<string, string>()
  for (const m of map) {
    for (const k of [m.amazon_sku, m.other_sku, m.other_sku_2]) if (k) bySku.set(k.trim().toLowerCase(), m.master_sku)
    if (m.amazon_asin) byAsin.set(m.amazon_asin.trim().toUpperCase(), m.master_sku)
  }
  return rows.map(r => {
    const cands = skuCandidates(r.amazonSku)
    const exact = bySku.get(cands[0].toLowerCase())
    let viaName: string | undefined
    for (const c of cands.slice(1)) { const hit = bySku.get(c.toLowerCase()); if (hit) { viaName = hit; break } }
    const viaAsin = r.asin ? byAsin.get(r.asin) : undefined
    const master = exact || viaName || viaAsin || null
    const via: 'sku' | 'name' | 'asin' | null = exact ? 'sku' : viaName ? 'name' : viaAsin ? 'asin' : null
    const conflict = !exact && !!viaName && !!viaAsin && viaName !== viaAsin ? viaAsin : null
    return { ...r, master, via, conflict }
  })
}
