'use client'
import { useState, useMemo, useEffect, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { SkuMap } from '@/types'
import { buildSkuLookup, resolveBarcodeSku } from '@/lib/skuResolver'
import { Search, Plus, X, Pencil, Trash2, Upload, Package, CheckCircle, AlertCircle, RefreshCw } from 'lucide-react'
import AddProductWizard from './AddProductWizard'
import { packedSize, PM_SIZES, COLOURS } from '@/lib/catalogueMap'

// Frame-attribute vocab for the Product Sync pre-fill + datalists.
const MATTRESS_TYPES = ['Without Mattress', 'Single Layer', 'Double Layer', 'Ortho Tri', 'Ortho']
const FINISH_TYPES = ['American Oak', 'Stone Grain', 'Wenge Black', 'Natural Ash', 'Frosty White', 'Walnut', 'Oak', 'Teak']
const MATTRESS_VOCAB: [RegExp, string][] = [
  [/ortho\s*tri(\s*layer)?/i, 'Ortho Tri'],
  [/double\s*layer/i, 'Double Layer'],
  [/single\s*layer/i, 'Single Layer'],
  [/without\s*mattress|(^|[-\s])metal([-\s]|$)/i, 'Without Mattress'],
  [/with\s*mattress/i, 'With Mattress'],
  [/ortho/i, 'Ortho'],
]
const COLOUR_VOCAB = ['Black', 'White', 'Grey', 'Gray', 'Brown', 'Golden', 'Ivory', 'Silver']
const SIZE_VOCAB: [RegExp, string][] = [
  [/2\.5\s*[x×]\s*6/i, 'Single 2.5ft'],
  [/(^|[^.\d])3\s*[x×]\s*6/i, 'Single 3ft'],
  [/(^|[^.\d])4\s*[x×]\s*6/i, 'Double 4ft'],
  [/(^|[^.\d])5\s*[x×]\s*6/i, 'Queen 5ft'],
  [/(^|[^.\d])6\s*[x×]\s*6/i, 'King 6ft'],
]
// Best-effort parse of a structured description ("Luvo-Ortho Tri-American Oak-Black-5x6.5")
// into the four frame attributes. Anything it can't match is left blank for manual entry.
function parseDescription(desc: string): { size: string; mattress: string; finish: string; colour: string } {
  const d = desc || ''
  let mattress = ''; for (const [re, v] of MATTRESS_VOCAB) { if (re.test(d)) { mattress = v; break } }
  let finish = ''; for (const f of FINISH_TYPES) { if (new RegExp(f.replace(/\s+/g, '\\s*'), 'i').test(d)) { finish = f; break } }
  let colour = ''; for (const c of COLOUR_VOCAB) { if (new RegExp('(^|[-\\s])' + c + '([-\\s]|$)', 'i').test(d)) { colour = c === 'Gray' ? 'Grey' : c; break } }
  let size = ''; for (const [re, v] of SIZE_VOCAB) { if (re.test(d)) { size = v; break } }
  return { size, mattress, finish, colour }
}
const skuNorm = (s: string | null) => (s || '').replace(/\s+/g, '').toUpperCase()
const slugify = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

interface SyncRow {
  masterSku: string; family: string; category: string; description: string
  amazonSku: string; amazonAsin: string; flipkartSku: string; websiteSku: string
  size: string; mattress: string; finish: string; colour: string
}

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }

const emptyDraft = (): Partial<SkuMap> => ({
  master_sku: '', product_name: '', amazon_sku: '', amazon_asin: '', flipkart_sku: '', website_sku: '', other_sku: '', other_sku_2: '',
})

export default function SkuMapTab() {
  const supabase = createClient()
  const [maps, setMaps] = useState<SkuMap[]>([])
  const [backfill, setBackfill] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<SkuMap | null>(null)
  const [draft, setDraft] = useState<Partial<SkuMap>>(emptyDraft())
  const [isNew, setIsNew] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [showBulk, setShowBulk] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const [bulkResult, setBulkResult] = useState<{ added: number; updated: number; errors: number } | null>(null)
  const [bulkRunning, setBulkRunning] = useState(false)
  const [showWizard, setShowWizard] = useState(false)

  // Product Sync — pull new SKUs from the master sheet, complete their frame
  // attributes, import to the full catalogue.
  const [showSync, setShowSync] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncRows, setSyncRows] = useState<SyncRow[]>([])
  const [syncErr, setSyncErr] = useState('')
  const [importing, setImporting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from('dispatch_sku_map').select('*').order('master_sku', { ascending: true })
    setMaps((data as SkuMap[]) || [])
    setLoading(false)
  }, [supabase])

  useEffect(() => { load() }, [load])

  const filtered = useMemo(() => {
    if (!search.trim()) return maps
    const q = search.toLowerCase()
    return maps.filter(m =>
      m.master_sku?.toLowerCase().includes(q) ||
      m.product_name?.toLowerCase().includes(q) ||
      m.amazon_sku?.toLowerCase().includes(q) ||
      m.amazon_asin?.toLowerCase().includes(q) ||
      m.flipkart_sku?.toLowerCase().includes(q) ||
      m.website_sku?.toLowerCase().includes(q) ||
      m.other_sku?.toLowerCase().includes(q) ||
      m.other_sku_2?.toLowerCase().includes(q)
    )
  }, [maps, search])

  const openNew = () => { setDraft(emptyDraft()); setIsNew(true); setEditing({ id: 'new' } as SkuMap) }
  const openEdit = (m: SkuMap) => { setDraft({ ...m }); setIsNew(false); setEditing(m) }
  const closeDrawer = () => { setEditing(null); setDraft(emptyDraft()); setIsNew(false) }

  // Back-fill: apply the current SKU map to existing orders that imported unmapped.
  // Returns how many orders got a barcode_sku assigned.
  const reResolveUnmapped = async (currentMaps: SkuMap[]): Promise<number> => {
    const { data: rows } = await supabase
      .from('dispatch_orders')
      .select('id, order_id, sku, barcode_sku, is_cancelled')
      .is('barcode_sku', null)
      .eq('is_cancelled', false)
    const orders = (rows as { id: string; order_id: string; sku: string; barcode_sku: string | null }[]) || []
    if (!orders.length) return 0
    const lookup = buildSkuLookup(currentMaps)
    let mapped = 0
    for (const o of orders) {
      const resolved = resolveBarcodeSku(o.order_id, o.sku, lookup)
      if (resolved) {
        await supabase.from('dispatch_orders').update({ barcode_sku: resolved, sku_mapped: true }).eq('id', o.id)
        mapped++
      }
    }
    return mapped
  }

  const save = async () => {
    if (!draft.master_sku?.trim()) return
    setSaving(true)
    const payload = {
      master_sku: draft.master_sku!.trim(),
      product_name: draft.product_name?.trim() || null,
      amazon_sku: draft.amazon_sku?.trim() || null,
      amazon_asin: draft.amazon_asin?.trim() || null,
      flipkart_sku: draft.flipkart_sku?.trim() || null,
      website_sku: draft.website_sku?.trim() || null,
      other_sku: draft.other_sku?.trim() || null,
      other_sku_2: draft.other_sku_2?.trim() || null,
      updated_at: new Date().toISOString(),
    }
    let nextMaps = maps
    if (isNew) {
      const { data } = await supabase.from('dispatch_sku_map').insert(payload).select().single()
      if (data) {
        nextMaps = [...maps, data as SkuMap].sort((a, b) => a.master_sku.localeCompare(b.master_sku))
        setMaps(nextMaps)
      }
    } else if (editing) {
      await supabase.from('dispatch_sku_map').update(payload).eq('id', editing.id)
      nextMaps = maps.map(m => m.id === editing.id ? { ...m, ...payload } as SkuMap : m)
      setMaps(nextMaps)
    }
    closeDrawer()
    // Back-fill existing unmapped orders with the updated map.
    const mapped = await reResolveUnmapped(nextMaps)
    setBackfill(mapped > 0 ? `Mapped ${mapped} existing order${mapped !== 1 ? 's' : ''}.` : null)
    setSaving(false)
    if (mapped > 0) setTimeout(() => setBackfill(null), 6000)
  }

  const remove = async () => {
    if (!editing || isNew) return
    setDeleting(true)
    await supabase.from('dispatch_sku_map').delete().eq('id', editing.id)
    setMaps(prev => prev.filter(m => m.id !== editing.id))
    setDeleting(false)
    closeDrawer()
  }

  // Bulk paste: tab/comma-separated. Columns: master_sku, product_name, amazon_sku, amazon_asin, flipkart_sku, website_sku
  // Upserts on master_sku.
  const runBulk = async () => {
    setBulkRunning(true)
    setBulkResult(null)
    const lines = bulkText.trim().split('\n').filter(l => l.trim())
    let added = 0, updated = 0, errors = 0
    const existing = new Map(maps.map(m => [m.master_sku.toLowerCase(), m]))
    const toInsert: Record<string, unknown>[] = []
    const toUpdate: { id: string; payload: Record<string, unknown> }[] = []

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]
      // Skip a header row if present
      if (i === 0 && /master\s*sku/i.test(raw)) continue
      const cols = raw.includes('\t') ? raw.split('\t') : raw.split(',')
      const master = (cols[0] || '').trim()
      if (!master) { errors++; continue }
      const payload = {
        master_sku: master,
        product_name: (cols[1] || '').trim() || null,
        amazon_sku: (cols[2] || '').trim() || null,
        amazon_asin: (cols[3] || '').trim() || null,
        flipkart_sku: (cols[4] || '').trim() || null,
        website_sku: (cols[5] || '').trim() || null,
        other_sku: (cols[6] || '').trim() || null,
        other_sku_2: (cols[7] || '').trim() || null,
        updated_at: new Date().toISOString(),
      }
      const hit = existing.get(master.toLowerCase())
      if (hit) { toUpdate.push({ id: hit.id, payload }); updated++ }
      else { toInsert.push(payload); added++ }
    }

    if (toInsert.length) await supabase.from('dispatch_sku_map').insert(toInsert)
    for (const u of toUpdate) await supabase.from('dispatch_sku_map').update(u.payload).eq('id', u.id)

    setBulkResult({ added, updated, errors })
    await load()
    // Back-fill existing unmapped orders with the updated map.
    const { data: freshMaps } = await supabase.from('dispatch_sku_map').select('*')
    const mapped = await reResolveUnmapped((freshMaps as SkuMap[]) || maps)
    setBackfill(mapped > 0 ? `Mapped ${mapped} existing order${mapped !== 1 ? 's' : ''}.` : null)
    setBulkRunning(false)
    if (mapped > 0) setTimeout(() => setBackfill(null), 6000)
  }

  // Fetch the sheet rows and show only the Master SKUs not yet in dispatch_sku_map.
  const openSync = async () => {
    setShowSync(true); setSyncErr(''); setSyncLoading(true); setSyncRows([])
    try {
      const res = await fetch('/api/products/sheet')
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || 'Could not read the master sheet')
      const have = new Set(maps.map(m => skuNorm(m.master_sku)))
      type Row = { masterSku: string; productName: string; category: string; description: string; amazonSku: string; amazonAsin: string; flipkartSku: string; websiteSku: string }
      const fresh = ((j.rows as Row[]) || []).filter(r => r.masterSku && !have.has(skuNorm(r.masterSku)))
      const rows: SyncRow[] = fresh.map(r => {
        const p = parseDescription(r.description)
        return { masterSku: r.masterSku, family: r.productName, category: r.category, description: r.description, amazonSku: r.amazonSku, amazonAsin: r.amazonAsin, flipkartSku: r.flipkartSku, websiteSku: r.websiteSku, size: p.size, mattress: p.mattress, finish: p.finish, colour: p.colour }
      })
      rows.sort((a, b) => (a.family || '').localeCompare(b.family || '') || a.masterSku.localeCompare(b.masterSku))
      setSyncRows(rows)
    } catch (e) { setSyncErr((e as Error).message) }
    setSyncLoading(false)
  }

  const setSyncRow = (i: number, patch: Partial<SyncRow>) => setSyncRows(prev => prev.map((r, idx) => idx === i ? { ...r, ...patch } : r))

  // Import: group the completed rows by family, write each via create_product_full.
  const importSync = async () => {
    if (!syncRows.length) return
    setImporting(true); setSyncErr('')
    try {
      const byFamily = new Map<string, SyncRow[]>()
      for (const r of syncRows) { const k = r.family || '(no family)'; (byFamily.get(k) || byFamily.set(k, []).get(k)!).push(r) }
      let imported = 0
      for (const [family, rows] of byFamily) {
        const variantKeys = new Set<string>()
        const variants: Array<Record<string, unknown>> = []
        for (const r of rows) {
          const vk = `${r.size}|${r.mattress}`
          if (variantKeys.has(vk)) continue
          variantKeys.add(vk)
          variants.push({ size: r.size || null, mattress: r.mattress || null, has_colour: true, is_assembly: false })
        }
        const finished = rows.map(r => ({
          master_sku: r.masterSku.trim(), product_name: family,
          amazon_sku: r.amazonSku || null, amazon_asin: r.amazonAsin || null, flipkart_sku: r.flipkartSku || null, website_sku: r.websiteSku || null,
          other_sku: null, other_sku_2: null,
          packed: { product: family, size: packedSize(r.size || null), fcolor: r.colour || null, wood: r.finish || null, mattress: r.mattress === 'Without Mattress' ? 'Metal' : (r.mattress || null), clothcolor: null, descr: [family, r.finish, r.colour, packedSize(r.size || null)].filter(Boolean).join(' ') },
        }))
        const category = rows.find(r => r.category)?.category || null
        const payload = {
          family: { category, shape_name: family, shape_slug: slugify(family), shape_image_url: null },
          product: { name: family, has_size: rows.some(r => r.size), has_mattress: rows.some(r => r.mattress), colour: null, notes: null },
          variants, finished,
        }
        const { error } = await supabase.rpc('create_product_full', { payload })
        if (error) throw new Error(`${family}: ${error.message}`)
        imported += finished.length
      }
      setShowSync(false)
      await load()
      setBackfill(`Imported ${imported} SKU(s) from the master sheet ✓`)
      setTimeout(() => setBackfill(null), 6000)
    } catch (e) { setSyncErr((e as Error).message) }
    setImporting(false)
  }

  const field = (label: string, key: keyof SkuMap, placeholder: string, required = false) => (
    <div style={{ marginBottom: 14 }}>
      <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 6, fontWeight: 500 }}>
        {label}{required && <span style={{ color: 'var(--critical)' }}> *</span>}
      </label>
      <input
        value={(draft[key] as string) || ''}
        onChange={e => setDraft(prev => ({ ...prev, [key]: e.target.value }))}
        placeholder={placeholder}
        style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none' }}
        onFocus={e => e.target.style.borderColor = 'var(--accent)'}
        onBlur={e => e.target.style.borderColor = 'var(--border)'}
      />
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' as const }}>
        <h1 style={{ fontSize: 18, fontWeight: 600 }}>SKU Map</h1>
        <span style={{ fontSize: 13, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{filtered.length} of {maps.length} products</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '5px 12px' }}>
            <Search size={13} style={{ color: 'var(--text3)' }} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search SKUs…"
              style={{ border: 'none', background: 'transparent', color: 'var(--text)', fontSize: 13, outline: 'none', fontFamily: 'var(--font-sans)', width: 200 }} />
            {search && <button onClick={() => setSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0 }}><X size={12} /></button>}
          </div>
          <button onClick={() => { setShowBulk(true); setBulkResult(null); setBulkText('') }} style={{ padding: '7px 14px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
            <Upload size={13} /> Bulk Paste
          </button>
          <button onClick={openNew} style={{ padding: '7px 14px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
            <Plus size={14} /> Add Mapping
          </button>
          <button onClick={openSync} style={{ padding: '7px 14px', borderRadius: 7, border: '1px solid var(--accent)', background: 'var(--surface)', color: 'var(--accent)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <RefreshCw size={13} /> Sync from sheet
          </button>
          <button onClick={() => setShowWizard(true)} style={{ padding: '7px 14px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Package size={14} /> New Product
          </button>
        </div>
      </div>

      {backfill && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: 'var(--dispatched-bg)', border: '1px solid #bbf7d0', borderRadius: 8, color: 'var(--dispatched)', fontSize: 13, fontWeight: 500 }}>
          <CheckCircle size={15} /> {backfill}
        </div>
      )}

      {loading ? (
        <div style={{ ...card, padding: 60, textAlign: 'center' as const, color: 'var(--text3)' }}>Loading SKU map…</div>
      ) : filtered.length === 0 ? (
        <div style={{ ...card, padding: 60, textAlign: 'center' as const, color: 'var(--text2)' }}>
          {maps.length === 0 ? 'No SKU mappings yet. Run the migration or use Bulk Paste to seed.' : 'No products match your search.'}
        </div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' as const }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13, minWidth: 900 }}>
              <thead>
                <tr style={{ background: 'var(--bg2)', borderBottom: '2px solid var(--border2)' }}>
                  {['Master SKU (Barcode)', 'Product', 'Amazon SKU', 'Amazon ASIN', 'Flipkart SKU', 'Website SKU', 'Other SKU', 'Other SKU 2', ''].map(h => (
                    <th key={h} style={{ padding: '9px 14px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((m, i) => (
                  <tr key={m.id} style={{ borderBottom: i < filtered.length - 1 ? '1px solid var(--border)' : 'none', background: i % 2 === 0 ? 'transparent' : 'var(--bg2)', cursor: 'pointer' }}
                    onClick={() => openEdit(m)}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--accent-bg)'}
                    onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'transparent' : 'var(--bg2)'}>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, color: 'var(--accent)', whiteSpace: 'nowrap' as const }}>{m.master_sku}</td>
                    <td style={{ padding: '9px 14px', fontSize: 13, color: 'var(--text)', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{m.product_name || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{m.amazon_sku || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>{m.amazon_asin || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{m.flipkart_sku || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{m.website_sku || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{m.other_sku || '—'}</td>
                    <td style={{ padding: '9px 14px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{m.other_sku_2 || '—'}</td>
                    <td style={{ padding: '9px 14px' }}>
                      <Pencil size={12} style={{ color: 'var(--text3)' }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit drawer */}
      {editing && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)', display: 'flex', justifyContent: 'flex-end' }} onClick={closeDrawer}>
          <div style={{ background: 'var(--surface)', borderLeft: '1px solid var(--border)', width: 440, maxWidth: '90vw', height: '100%', padding: 28, overflowY: 'auto', boxShadow: '-8px 0 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
              <span style={{ fontWeight: 700, fontSize: 16 }}>{isNew ? 'Add Product' : 'Edit Product'}</span>
              <button onClick={closeDrawer} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><X size={18} /></button>
            </div>

            {field('Master SKU (barcode value)', 'master_sku', 'e.g. L3-B-BR-TR-3', true)}
            {field('Product Name', 'product_name', 'e.g. Xyra')}
            <div style={{ height: 1, background: 'var(--border)', margin: '20px 0' }} />
            <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)', marginBottom: 12, letterSpacing: '0.05em' }}>PLATFORM SKUs</div>
            {field('Amazon SKU', 'amazon_sku', 'Amazon seller SKU')}
            {field('Amazon ASIN', 'amazon_asin', 'B0XXXXXXXX')}
            {field('Flipkart SKU', 'flipkart_sku', 'Flipkart SKU')}
            {field('Website SKU', 'website_sku', 'D2C / website SKU')}
            {field('Other SKU', 'other_sku', 'Any other / new-platform SKU')}
            {field('Other SKU 2', 'other_sku_2', 'A second alternate SKU')}

            <div style={{ display: 'flex', gap: 10, marginTop: 24 }}>
              <button onClick={save} disabled={saving || !draft.master_sku?.trim()} style={{ flex: 1, padding: '10px', borderRadius: 7, border: 'none', background: saving || !draft.master_sku?.trim() ? 'var(--bg2)' : 'var(--accent)', color: saving || !draft.master_sku?.trim() ? 'var(--text3)' : '#fff', fontSize: 13, fontWeight: 600, cursor: saving || !draft.master_sku?.trim() ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <CheckCircle size={14} /> {saving ? 'Saving…' : isNew ? 'Add Product' : 'Save Changes'}
              </button>
              {!isNew && (
                <button onClick={remove} disabled={deleting} style={{ padding: '10px 16px', borderRadius: 7, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Trash2 size={14} /> {deleting ? '…' : 'Delete'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk paste modal */}
      {showBulk && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setShowBulk(false)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 28, width: 600, maxWidth: '90vw', maxHeight: '85vh', overflow: 'auto', boxShadow: '0 20px 40px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <span style={{ fontWeight: 700, fontSize: 15 }}>Bulk Paste SKU Mappings</span>
              <button onClick={() => setShowBulk(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><X size={16} /></button>
            </div>
            <p style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 12, lineHeight: 1.5 }}>
              Paste rows (tab or comma separated). Columns in order:<br />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>Master SKU · Product Name · Amazon SKU · Amazon ASIN · Flipkart SKU · Website SKU · Other SKU · Other SKU 2</span><br />
              A header row is auto-detected and skipped. Existing Master SKUs are updated; new ones added.
            </p>
            <textarea value={bulkText} onChange={e => { setBulkText(e.target.value); setBulkResult(null) }}
              placeholder={'L3-B-BR-TR-3\tXyra\tSW-TR-BL-BR-3\tB0FPM59XH7\tSW-TR-BL-BR-3\t3L-B-BR-TR-3'}
              style={{ height: 240, width: '100%', padding: '12px 14px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 7, color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 12, resize: 'vertical' as const, outline: 'none', lineHeight: 1.5 }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 14 }}>
              <button onClick={runBulk} disabled={bulkRunning || !bulkText.trim()} style={{ padding: '9px 20px', borderRadius: 7, background: bulkRunning || !bulkText.trim() ? 'var(--bg2)' : 'var(--accent)', border: 'none', color: bulkRunning || !bulkText.trim() ? 'var(--text3)' : '#fff', fontWeight: 600, fontSize: 13, cursor: bulkRunning || !bulkText.trim() ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Upload size={14} /> {bulkRunning ? 'Importing…' : 'Import Mappings'}
              </button>
              {bulkResult && (
                <span style={{ fontSize: 13, color: 'var(--dispatched)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckCircle size={14} /> {bulkResult.added} added · {bulkResult.updated} updated
                  {bulkResult.errors > 0 && <span style={{ color: 'var(--critical)' }}> · {bulkResult.errors} skipped</span>}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full product wizard — fans out to the whole catalogue, then refreshes this list */}
      {showWizard && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', overflowY: 'auto', padding: '24px 12px' }} onClick={() => setShowWizard(false)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 20, width: 800, maxWidth: '96vw', boxShadow: '0 20px 40px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
            <AddProductWizard onClose={() => setShowWizard(false)} onSaved={() => { setShowWizard(false); void load() }} />
          </div>
        </div>
      )}

      {/* Product Sync — new SKUs from the master sheet */}
      {showSync && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', overflowY: 'auto', padding: '24px 12px' }} onClick={() => setShowSync(false)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 20, width: 1040, maxWidth: '97vw', boxShadow: '0 20px 40px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
            <datalist id="ps-sizes">{PM_SIZES.map(s => <option key={s} value={s} />)}</datalist>
            <datalist id="ps-mattress">{MATTRESS_TYPES.map(s => <option key={s} value={s} />)}</datalist>
            <datalist id="ps-finish">{FINISH_TYPES.map(s => <option key={s} value={s} />)}</datalist>
            <datalist id="ps-colour">{COLOURS.map(s => <option key={s} value={s} />)}</datalist>

            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>Sync from master sheet</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 3 }}>SKUs in the sheet not yet connected. Fill Size · Mattress · Finish · Colour (pre-filled from the description — correct where needed), then import.</div>
              </div>
              <button onClick={() => setShowSync(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><X size={18} /></button>
            </div>

            {syncErr && <div style={{ fontSize: 12.5, color: 'var(--critical)', background: 'var(--critical-bg)', padding: '9px 12px', borderRadius: 8, margin: '8px 0' }}>{syncErr}</div>}

            {syncLoading ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Reading the sheet…</div>
            ) : !syncRows.length ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text2)', fontSize: 13 }}>Every sheet SKU is already connected. Nothing new to import.</div>
            ) : (
              <>
                <div style={{ fontSize: 12, color: 'var(--text2)', margin: '10px 0' }}><b>{syncRows.length}</b> new SKU{syncRows.length !== 1 ? 's' : ''} across {new Set(syncRows.map(r => r.family)).size} famil{new Set(syncRows.map(r => r.family)).size !== 1 ? 'ies' : 'y'}.</div>
                <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 10, maxHeight: '58vh', overflowY: 'auto' }}>
                  <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, minWidth: 960 }}>
                    <thead><tr style={{ background: 'var(--bg2)' }}>
                      {['Master SKU', 'Family', 'Category', 'Amazon', 'Flipkart', 'Size *', 'Mattress *', 'Finish', 'Colour'].map(h => (
                        <th key={h} style={{ textAlign: 'left', padding: '8px 10px', fontSize: 10, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text3)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--bg2)' }}>{h}</th>
                      ))}
                    </tr></thead>
                    <tbody>
                      {syncRows.map((r, i) => {
                        const cell = (key: 'size' | 'mattress' | 'finish' | 'colour', list: string) => (
                          <input value={r[key]} list={list} onChange={e => setSyncRow(i, { [key]: e.target.value })}
                            style={{ width: '100%', minWidth: 96, padding: '5px 7px', border: '1px solid var(--border2)', borderRadius: 6, background: r[key] ? 'var(--accent-bg)' : '#fff', color: 'var(--text)', fontSize: 12, outline: 'none' }} />
                        )
                        return (
                          <tr key={r.masterSku} style={{ borderTop: '1px solid var(--border)' }}>
                            <td style={{ padding: '5px 10px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--accent)', fontWeight: 600, whiteSpace: 'nowrap' }}>{r.masterSku}</td>
                            <td style={{ padding: '5px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>{r.family || '—'}</td>
                            <td style={{ padding: '5px 10px', color: 'var(--text2)' }}>{r.category || '—'}</td>
                            <td style={{ padding: '5px 10px', fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text3)', whiteSpace: 'nowrap' }}>{r.amazonSku || '—'}</td>
                            <td style={{ padding: '5px 10px', fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text3)', whiteSpace: 'nowrap' }}>{r.flipkartSku || '—'}</td>
                            <td style={{ padding: '4px 6px' }}>{cell('size', 'ps-sizes')}</td>
                            <td style={{ padding: '4px 6px' }}>{cell('mattress', 'ps-mattress')}</td>
                            <td style={{ padding: '4px 6px' }}>{cell('finish', 'ps-finish')}</td>
                            <td style={{ padding: '4px 6px' }}>{cell('colour', 'ps-colour')}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 14 }}>
                  <button onClick={importSync} disabled={importing} style={{ padding: '9px 18px', borderRadius: 8, background: importing ? 'var(--bg2)' : 'var(--accent)', border: 'none', color: importing ? 'var(--text3)' : '#fff', fontWeight: 700, fontSize: 13, cursor: importing ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CheckCircle size={14} /> {importing ? 'Importing…' : `Import ${syncRows.length} SKU${syncRows.length !== 1 ? 's' : ''} → connect to frames & barcodes`}
                  </button>
                  <span style={{ fontSize: 11.5, color: 'var(--text3)' }}>Writes products · variants · packed SKUs · SKU map. Already-connected SKUs are skipped.</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
