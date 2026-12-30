'use client'
import { useState, useMemo, useEffect, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useProductStore } from './useProductStore'
import { PM_SIZES, COLOURS, COLOUR_HEX, packedSize, SIZE_PACKED_TO_SUPPLY, mattressGroup, loadFamilyShapes } from '@/lib/catalogueMap'
import { X, Check, Plus, Loader2, ChevronRight, ChevronLeft } from 'lucide-react'

// One entry point that fans out to products / product_variants / packed_skus /
// dispatch_sku_map (and category + shape for a new family) via the create_product_full RPC.
//
// Two vocabularies, kept mapped:
//   • Frames (products / product_variants / pieces) only know size + With/Without mattress.
//     Variants are written per size with mattress = null ("both"), the same as most products.
//   • Box SKUs (packed_skus) carry the exact mattress TYPE (Single Layer / Double Layer / Ortho Tri …),
//     frame colour (fcolor) and mattress/cloth colour (clothcolor).
// Adding to an EXISTING family: the family's current SKUs are loaded, combinations that already
// exist are shown and left untouched, only new combinations are saved, and a master SKU that is
// already in use anywhere is refused (the RPC would otherwise overwrite that SKU's details).

type FamilyMode = 'existing' | 'new'

interface FinishedRow {
  key: string
  size: string | null        // packed size code, e.g. 3x6
  mattress: string | null    // exact type, e.g. Ortho Tri
  colour: string | null      // frame colour
  cloth: string | null       // mattress / cloth colour
  existingSku: string | null // set when this combination already exists in the family
  master_sku: string
  amazon_sku: string
  amazon_asin: string
  flipkart_sku: string
  website_sku: string
}

interface FamilySku { sku: string; size: string | null; mattress: string | null; fcolor: string | null; clothcolor: string | null }

// Box-SKU mattress words. 'Metal' = frame only, no mattress (the one word used on box SKUs).
const BASE_MATTRESS = ['Metal', 'Single Layer', 'Double Layer', 'Ortho Tri']
const PM_PACKED = PM_SIZES.map(s => packedSize(s) as string)   // 2.5x6, 3x6, 4x6.25, 5x6.25, 6x6.25

const norm = (v: string | null | undefined) => (v || '').trim().toLowerCase()
export const comboKey = (size: string | null, mattress: string | null, colour: string | null, cloth: string | null) =>
  [norm(size), norm(mattress), norm(colour), norm(cloth)].join('|')
const uniq = (list: (string | null | undefined)[]) => {
  const seen = new Set<string>(); const out: string[] = []
  for (const v of list) { const t = (v || '').trim(); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t) } }
  return out
}
const sizeLabel = (code: string) => { const s = SIZE_PACKED_TO_SUPPLY[code]; return s ? `${s} · ${code}` : code }
const supplySize = (code: string | null) => (code ? (SIZE_PACKED_TO_SUPPLY[code] ?? code) : null)
export const describe = (family: string, r: { mattress: string | null; cloth: string | null; colour: string | null; size: string | null }) =>
  `${family} ${[r.mattress, r.cloth, r.colour, r.size].filter(Boolean).join('-')}`.trim()

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12 }
const lbl = { fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' as const, color: 'var(--text3)', margin: '0 0 8px' }
const inp = { width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-mono)', boxSizing: 'border-box' as const }
const chip = (on: boolean) => ({ padding: '7px 13px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: on ? '1.5px solid var(--accent)' : '1px solid var(--border)', background: on ? 'var(--accent-bg)' : 'var(--surface)', color: on ? 'var(--accent)' : 'var(--text2)' })
const hint = { textTransform: 'none' as const, fontWeight: 500, color: 'var(--text3)', letterSpacing: 0 }

// A chip row with an inline "+ Add" box for values not in the list yet.
function ChipPicker({ options, selected, onToggle, onAdd, placeholder, render, existing }: {
  options: string[]; selected: string[]; onToggle: (v: string) => void; onAdd: (v: string) => void
  placeholder: string; render?: (v: string) => React.ReactNode; existing?: Set<string>
}) {
  const [adding, setAdding] = useState(false)
  const [val, setVal] = useState('')
  const commit = () => { const v = val.trim(); if (v) onAdd(v); setVal(''); setAdding(false) }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      {options.map(o => (
        <button key={o} onClick={() => onToggle(o)} style={chip(selected.includes(o))} title={existing?.has(norm(o)) ? 'Already used in this family' : undefined}>
          {render ? render(o) : o}{existing?.has(norm(o)) && <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--text3)' }}>●</span>}
        </button>
      ))}
      {adding ? (
        <span style={{ display: 'inline-flex', gap: 6 }}>
          <input autoFocus value={val} onChange={e => setVal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setAdding(false) }}
            placeholder={placeholder} style={{ ...inp, width: 170, padding: '7px 10px', fontFamily: 'inherit' }} />
          <button onClick={commit} style={{ ...chip(true), padding: '7px 11px' }}>Add</button>
        </span>
      ) : (
        <button onClick={() => setAdding(true)} style={{ ...chip(false), display: 'inline-flex', alignItems: 'center', gap: 4, borderStyle: 'dashed' }}><Plus size={13} /> Add</button>
      )}
    </div>
  )
}

export default function AddProductWizard({ onClose, onSaved }: { onClose?: () => void; onSaved?: (summary: Record<string, unknown>) => void }) {
  const supabase = useMemo(() => createClient(), [])
  const { categories, shapes, products, variants: allVariants, reload } = useProductStore()

  const [step, setStep] = useState(1)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ text: string; type: 'error' | 'success' } | null>(null)

  // Step 1 — family
  const [familyMode, setFamilyMode] = useState<FamilyMode>('existing')
  const [familyLabels, setFamilyLabels] = useState<string[]>([])
  const [familyLabel, setFamilyLabel] = useState('')        // packed_skus.product (e.g. "Atlas")
  const [familySkus, setFamilySkus] = useState<FamilySku[]>([])
  const [linkedProductId, setLinkedProductId] = useState('') // existing frame product (products.id)
  const [frameShape, setFrameShape] = useState('')           // pieces.shape the family's frames are coated as (sku_families)
  const [categoryName, setCategoryName] = useState('')
  const [shapeName, setShapeName] = useState('')
  const [shapeImage, setShapeImage] = useState('')

  // Step 2 — product (new family only; an existing family uses its linked product)
  const [productName, setProductName] = useState('')
  const [hasSize, setHasSize] = useState(true)
  const [hasMattress, setHasMattress] = useState(true)
  const [hasColour, setHasColour] = useState(true)

  // Step 3 — dimensions (+ values added by hand)
  const [sizes, setSizes] = useState<string[]>([])           // packed codes
  const [mattresses, setMattresses] = useState<string[]>([])
  const [colours, setColours] = useState<string[]>([])
  const [cloths, setCloths] = useState<string[]>([])
  const [extra, setExtra] = useState<{ size: string[]; mattress: string[]; colour: string[]; cloth: string[] }>({ size: [], mattress: [], colour: [], cloth: [] })

  // Step 4 — finished SKU rows
  const [rows, setRows] = useState<FinishedRow[]>([])

  const loadFamilies = useCallback(async () => {
    const { data } = await supabase.from('packed_skus').select('product').order('product')
    const set = new Set<string>()
    ;(data as { product: string | null }[] | null)?.forEach(r => { if (r.product) set.add(r.product) })
    setFamilyLabels([...set])
  }, [supabase])
  useEffect(() => { void loadFamilies() }, [loadFamilies])

  const flash = (text: string, type: 'error' | 'success' = 'success') => { setMsg({ text, type }); if (type === 'success') setTimeout(() => setMsg(null), 4000) }
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v])

  const linkedProduct = products.find(p => p.id === linkedProductId) || null
  const productCategory = (p: typeof linkedProduct) => categories.find(c => c.id === p?.category_id)?.name || ''
  const productShape = (p: typeof linkedProduct) => shapes.find(s => s.id === p?.shape_id) || null

  // Picking an existing family: load its SKUs and guess the frame product it is made from.
  async function pickFamily(label: string) {
    setFamilyLabel(label); setRows([])
    const { data } = await supabase.from('packed_skus').select('sku, size, mattress, fcolor, clothcolor').eq('product', label).eq('active', true)
    const list = (data as FamilySku[]) || []
    setFamilySkus(list)
    const famShapes = await loadFamilyShapes(supabase)
    const shapeGuess = famShapes[label] || ''
    const byShape = shapeGuess ? products.filter(p => productShape(p)?.name.toLowerCase() === shapeGuess.toLowerCase()) : []
    const byName = products.filter(p => p.name.toLowerCase().startsWith(label.toLowerCase()))
    const guess = byName[0] || byShape[0] || null
    setLinkedProductId(guess?.id || '')
    setFrameShape(shapeGuess || productShape(guess)?.name || '')
    // Start step 3 with nothing ticked; the family's own values are offered as chips.
    setSizes([]); setMattresses([]); setColours([]); setCloths([])
    setHasColour(list.some(s => s.fcolor))
  }

  // Effective flags for the product being added to.
  const effHasSize = familyMode === 'existing' ? (linkedProduct?.has_size ?? true) : hasSize
  const effHasMattress = familyMode === 'existing' ? (linkedProduct?.has_mattress ?? true) || familySkus.some(s => s.mattress) : hasMattress
  const effHasColour = familyMode === 'existing' ? familySkus.some(s => s.fcolor) || hasColour : hasColour

  // Chip options = standard list ∪ what the family already uses ∪ what was added by hand.
  const famSizes = new Set(familySkus.map(s => norm(s.size)))
  const famMatt = new Set(familySkus.map(s => norm(s.mattress)))
  const famCol = new Set(familySkus.map(s => norm(s.fcolor)))
  const famCloth = new Set(familySkus.map(s => norm(s.clothcolor)))
  const sizeOptions = uniq([...PM_PACKED, ...familySkus.map(s => s.size), ...extra.size])
  const mattressOptions = uniq([...BASE_MATTRESS, ...familySkus.map(s => s.mattress), ...extra.mattress])
  const colourOptions = uniq([...COLOURS, ...familySkus.map(s => s.fcolor), ...extra.colour])
  const clothOptions = uniq([...familySkus.map(s => s.clothcolor), ...extra.cloth])

  const existingByCombo = useMemo(() => {
    const m = new Map<string, string>()
    for (const s of familySkus) m.set(comboKey(s.size, s.mattress, s.fcolor, s.clothcolor), s.sku)
    return m
  }, [familySkus])

  function buildRows() {
    const szList = effHasSize ? (sizes.length ? sizes : [null]) : [null]
    const mtList = effHasMattress ? (mattresses.length ? mattresses : [null]) : [null]
    const clList = effHasColour ? (colours.length ? colours : [null]) : [null]
    const ctList = cloths.length ? cloths : [null]
    const next: FinishedRow[] = []
    for (const s of szList) for (const m of mtList) for (const c of clList) for (const ct of ctList) {
      const key = comboKey(s, m, c, ct)
      const prev = rows.find(r => r.key === key)
      const existingSku = existingByCombo.get(key) || null
      next.push(prev ? { ...prev, existingSku } : { key, size: s, mattress: m, colour: c, cloth: ct, existingSku, master_sku: '', amazon_sku: '', amazon_asin: '', flipkart_sku: '', website_sku: '' })
    }
    setRows(next)
  }
  const setRow = (key: string, patch: Partial<FinishedRow>) => setRows(prev => prev.map(r => r.key === key ? { ...r, ...patch } : r))

  const newRows = rows.filter(r => !r.existingSku)
  const comboCount = (effHasSize ? Math.max(1, sizes.length) : 1) * (effHasMattress ? Math.max(1, mattresses.length) : 1) * (effHasColour ? Math.max(1, colours.length) : 1) * Math.max(1, cloths.length)

  // Frame variants to add: one per supply size, mattress null ("both"). For an existing product only
  // sizes it doesn't have yet, so its current frame setup is never changed.
  const variantsToAdd = useMemo(() => {
    if (!effHasSize) {
      if (familyMode === 'existing' && linkedProduct && allVariants.some(v => v.product_id === linkedProduct.id)) return []
      return [{ size: null as string | null }]
    }
    const have = new Set(familyMode === 'existing' && linkedProduct ? allVariants.filter(v => v.product_id === linkedProduct.id).map(v => norm(v.size)) : [])
    const out: { size: string | null }[] = []
    const seen = new Set<string>()
    for (const code of newRows.map(r => r.size)) {
      const sup = supplySize(code)
      if (!sup || seen.has(norm(sup)) || have.has(norm(sup))) continue
      seen.add(norm(sup)); out.push({ size: sup })
    }
    return out
  }, [effHasSize, familyMode, linkedProduct, allVariants, newRows])

  function validateBeforeSave(): string | null {
    if (!familyLabel.trim()) return 'Pick or type the family (it becomes the barcode generator’s product)'
    if (familyMode === 'existing') {
      if (!linkedProduct) return 'Pick the frame product this family is made from (step 1)'
      if (!frameShape.trim()) return 'Pick the frame shape (step 1)'
    } else {
      if (!productName.trim()) return 'Product name is required'
      if (!categoryName.trim()) return 'New family needs a category'
      if (!shapeName.trim()) return 'New family needs a shape name'
    }
    if (!rows.length) return 'No SKUs yet — pick the options in step 3 and build the list'
    if (!newRows.length) return 'Every combination you picked already exists in this family — nothing new to add'
    const missing = newRows.filter(r => !r.master_sku.trim())
    if (missing.length) return `${missing.length} new SKU(s) have no master SKU`
    const seen = new Set<string>()
    for (const r of newRows) {
      const k = r.master_sku.trim().toUpperCase()
      if (seen.has(k)) return `Duplicate master SKU in the list: ${r.master_sku.trim()}`
      seen.add(k)
    }
    return null
  }

  function slugify(s: string) { return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }

  async function handleSave() {
    const err = validateBeforeSave()
    if (err) { flash(err, 'error'); return }
    setSaving(true)
    try {
      // Refuse master SKUs already in use: saving them would overwrite that SKU's details.
      const codes = newRows.map(r => r.master_sku.trim())
      const [{ data: inPacked }, { data: inMap }] = await Promise.all([
        supabase.from('packed_skus').select('sku').in('sku', codes),
        supabase.from('dispatch_sku_map').select('master_sku').in('master_sku', codes),
      ])
      const taken = uniq([...((inPacked as { sku: string }[]) || []).map(r => r.sku), ...((inMap as { master_sku: string }[]) || []).map(r => r.master_sku)])
      if (taken.length) { flash(`Already in use, pick a new code: ${taken.slice(0, 4).join(', ')}${taken.length > 4 ? '…' : ''}`, 'error'); setSaving(false); return }

      let family: Record<string, unknown>
      let product: Record<string, unknown>
      if (familyMode === 'existing' && linkedProduct) {
        // Match the existing product exactly (category + name), keeping its own flags.
        const sh = productShape(linkedProduct)
        family = { category: productCategory(linkedProduct) || null, shape_name: sh?.name || null, shape_slug: sh?.slug || null, shape_image_url: null }
        product = { name: linkedProduct.name, has_size: linkedProduct.has_size, has_mattress: linkedProduct.has_mattress, colour: null, notes: null }
      } else {
        const existingShape = shapes.find(s => s.name.toLowerCase() === shapeName.trim().toLowerCase())
        family = { category: categoryName.trim() || null, shape_name: shapeName.trim() || null, shape_slug: shapeName.trim() ? (existingShape ? existingShape.slug : slugify(shapeName)) : null, shape_image_url: shapeImage.trim() || null }
        product = { name: productName.trim(), has_size: hasSize, has_mattress: hasMattress, colour: hasColour && colours.length === 1 ? colours[0] : null, notes: null }
      }

      const variants = variantsToAdd.map(v => ({ size: v.size, mattress: null, has_colour: effHasColour, is_assembly: false }))
      const fam = familyLabel.trim()
      const finished = newRows.map(r => ({
        master_sku: r.master_sku.trim(),
        product_name: fam,
        amazon_sku: r.amazon_sku.trim() || null,
        amazon_asin: r.amazon_asin.trim() || null,
        flipkart_sku: r.flipkart_sku.trim() || null,
        website_sku: r.website_sku.trim() || null,
        other_sku: null,
        other_sku_2: null,
        packed: { product: fam, size: r.size, fcolor: r.colour, wood: null, mattress: r.mattress, clothcolor: r.cloth, descr: describe(fam, r) },
      }))

      const { data, error } = await supabase.rpc('create_product_full', { payload: { family, product, variants, finished } })
      if (error) throw error
      // Keep the family → frame shape link, so Pack & Map can shape-check its boxes.
      const shapeToSave = (familyMode === 'existing' ? frameShape : shapeName).trim()
      if (shapeToSave) {
        const { data: { user } } = await supabase.auth.getUser()
        await supabase.from('sku_families').upsert({ family: fam, frame_shape: shapeToSave, updated_at: new Date().toISOString(), updated_by: user?.email ?? null }, { onConflict: 'family' })
      }
      await reload()
      flash(`Saved — ${finished.length} new SKU(s) added to ${fam} ✓`)
      onSaved?.(data as Record<string, unknown>)
      setTimeout(() => onClose?.(), 900)
    } catch (e) {
      flash('Error: ' + (e as Error).message, 'error')
    }
    setSaving(false)
  }

  const steps = ['Family', 'Product', 'Variants', 'Finished SKUs', 'Review']
  const colourDot = (c: string) => <><span style={{ width: 13, height: 13, borderRadius: '50%', border: '1px solid var(--border2)', background: COLOUR_HEX[c] || '#bbb', display: 'inline-block', verticalAlign: -2, marginRight: 7 }} />{c}</>

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 820 }}>
      {msg && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 2000, padding: '11px 20px', borderRadius: 999, fontSize: 13, fontWeight: 700, boxShadow: '0 4px 16px rgba(0,0,0,0.15)', background: msg.type === 'error' ? 'var(--critical-bg)' : 'var(--dispatched-bg)', color: msg.type === 'error' ? 'var(--critical)' : 'var(--dispatched)', border: '1px solid var(--border)' }}>{msg.text}</div>
      )}

      {/* stepper */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div className="no-scrollbar" style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
          {steps.map((s, i) => (
            <button key={s} onClick={() => { if (i + 1 >= 4) buildRows(); setStep(i + 1) }}
              style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 11px', borderRadius: 999, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, background: step === i + 1 ? 'var(--accent)' : 'var(--bg2)', color: step === i + 1 ? '#fff' : 'var(--text3)' }}>
              <span style={{ opacity: 0.8 }}>{i + 1}</span>{s}
            </button>
          ))}
        </div>
        {onClose && <button onClick={onClose} aria-label="Close" style={{ flex: '0 0 auto', width: 32, height: 32, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text3)', cursor: 'pointer' }}><X size={15} /></button>}
      </div>

      {/* STEP 1 — Family */}
      {step === 1 && (
        <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 9, overflow: 'hidden', alignSelf: 'flex-start' }}>
            {(['existing', 'new'] as FamilyMode[]).map(m => (
              <button key={m} onClick={() => { setFamilyMode(m); setRows([]); if (m === 'new') { setFamilySkus([]); setLinkedProductId('') } }} style={{ padding: '7px 14px', border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, background: familyMode === m ? 'var(--accent)' : 'var(--surface)', color: familyMode === m ? '#fff' : 'var(--text3)' }}>{m === 'existing' ? 'Add to existing family' : '+ New family'}</button>
            ))}
          </div>

          {familyMode === 'existing' ? (
            <>
              <div>
                <div style={lbl}>Family <span style={hint}>(the name on box labels)</span></div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {familyLabels.map(f => <button key={f} onClick={() => void pickFamily(f)} style={chip(familyLabel === f)}>{f}</button>)}
                </div>
              </div>
              {familyLabel && (
                <>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', background: 'var(--bg2)', borderRadius: 9, padding: '10px 12px', lineHeight: 1.6 }}>
                    <b>{familyLabel}</b> has <b>{familySkus.length}</b> SKU{familySkus.length === 1 ? '' : 's'} today
                    {familySkus.length > 0 && <> · sizes {uniq(familySkus.map(s => s.size)).join(', ') || '—'} · mattress {uniq(familySkus.map(s => s.mattress)).join(', ') || '—'} · colours {uniq(familySkus.map(s => s.fcolor)).join(', ') || '—'}{uniq(familySkus.map(s => s.clothcolor)).length ? <> · mattress colour {uniq(familySkus.map(s => s.clothcolor)).join(', ')}</> : null}</>}.
                    {' '}Existing SKUs are kept as they are; only new combinations are added.
                  </div>
                  <div>
                    <div style={lbl}>Frame product <span style={hint}>(what the frame is made as — keeps frames, coating and Pack & Map matched)</span></div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {products.filter(p => p.is_active).map(p => (
                        <button key={p.id} onClick={() => { setLinkedProductId(p.id); if (!frameShape) setFrameShape(productShape(p)?.name || '') }} style={chip(linkedProductId === p.id)}>
                          {p.name}<span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text3)' }}>{productShape(p)?.name}</span>
                        </button>
                      ))}
                    </div>
                    {!linkedProduct && <div style={{ fontSize: 12, color: 'var(--critical)', marginTop: 6 }}>Pick one — the app couldn’t guess it for {familyLabel}.</div>}
                  </div>
                  <div>
                    <div style={lbl}>Frame shape <span style={hint}>(what its frames are coated as — Pack & Map checks this)</span></div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {uniq([...shapes.map(sh => sh.name), frameShape]).map(n => <button key={n} onClick={() => setFrameShape(n)} style={chip(frameShape === n)}>{n}</button>)}
                    </div>
                  </div>
                </>
              )}
            </>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div><div style={lbl}>Family label</div><input style={inp} placeholder="e.g. Atlas" value={familyLabel} onChange={e => setFamilyLabel(e.target.value)} /></div>
              <div><div style={lbl}>Category</div>
                <input style={inp} list="pm-cats" placeholder="e.g. Bed" value={categoryName} onChange={e => setCategoryName(e.target.value)} />
                <datalist id="pm-cats">{categories.map(c => <option key={c.id} value={c.name} />)}</datalist>
              </div>
              <div><div style={lbl}>Shape</div>
                <input style={inp} list="pm-shapes" placeholder="e.g. Round" value={shapeName} onChange={e => setShapeName(e.target.value)} />
                <datalist id="pm-shapes">{shapes.map(s => <option key={s.id} value={s.name} />)}</datalist>
              </div>
              <div><div style={lbl}>Shape image URL <span style={hint}>(optional)</span></div><input style={inp} placeholder="https://…/round.png" value={shapeImage} onChange={e => setShapeImage(e.target.value)} /></div>
            </div>
          )}
        </div>
      )}

      {/* STEP 2 — Product */}
      {step === 2 && (
        <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {familyMode === 'existing' ? (
            linkedProduct ? (
              <div style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.7 }}>
                New SKUs are added to <b>{familyLabel}</b>, made from the frame product <b>{linkedProduct.name}</b>
                {' '}({[productCategory(linkedProduct), productShape(linkedProduct)?.name].filter(Boolean).join(' · ')}).
                <br />Has size: <b>{linkedProduct.has_size ? 'yes' : 'no'}</b> · has mattress: <b>{effHasMattress ? 'yes' : 'no'}</b> · has colour: <b>{effHasColour ? 'yes' : 'no'}</b>. Nothing about this product is changed.
              </div>
            ) : <div style={{ fontSize: 13, color: 'var(--critical)' }}>Go back to step 1 and pick the family and its frame product.</div>
          ) : (
            <>
              <div><div style={lbl}>Product name <span style={hint}>(the frame product)</span></div><input style={{ ...inp, maxWidth: 360 }} placeholder="e.g. Atlas Metal Bed" value={productName} onChange={e => setProductName(e.target.value)} /></div>
              <div>
                <div style={lbl}>Has these attributes</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {([['Size', hasSize, setHasSize], ['Mattress', hasMattress, setHasMattress], ['Colour', hasColour, setHasColour]] as [string, boolean, (v: boolean) => void][]).map(([name, val, set]) => (
                    <button key={name} onClick={() => set(!val)} style={chip(val)}>{val ? '✓' : '—'} {name}</button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* STEP 3 — Options */}
      {step === 3 && (
        <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {familySkus.length > 0 && <div style={{ fontSize: 12, color: 'var(--text3)' }}>● = already used in {familyLabel}. Pick what the new SKUs should have.</div>}
          {effHasSize && (
            <div><div style={lbl}>Sizes <span style={hint}>(box size code)</span></div>
              <ChipPicker options={sizeOptions} selected={sizes} onToggle={v => toggle(sizes, setSizes, v)} existing={famSizes}
                onAdd={v => { setExtra(e => ({ ...e, size: [...e.size, v] })); setSizes(s => s.includes(v) ? s : [...s, v]) }} placeholder="e.g. 4x6.5" render={sizeLabel} />
            </div>
          )}
          {effHasMattress && (
            <div><div style={lbl}>Mattress type</div>
              <ChipPicker options={mattressOptions} selected={mattresses} onToggle={v => toggle(mattresses, setMattresses, v)} existing={famMatt}
                onAdd={v => { setExtra(e => ({ ...e, mattress: [...e.mattress, v] })); setMattresses(s => s.includes(v) ? s : [...s, v]) }} placeholder="e.g. Memory Foam" />
              <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 6 }}>Frames are tracked as {mattresses.length ? uniq(mattresses.map(m => mattressGroup(m) === 'without' ? 'Without Mattress' : 'With Mattress')).join(' + ') : 'With / Without Mattress'}; the box SKU keeps the exact type.</div>
            </div>
          )}
          {effHasColour && (
            <div><div style={lbl}>Frame colours</div>
              <ChipPicker options={colourOptions} selected={colours} onToggle={v => toggle(colours, setColours, v)} existing={famCol} render={colourDot}
                onAdd={v => { setExtra(e => ({ ...e, colour: [...e.colour, v] })); setColours(s => s.includes(v) ? s : [...s, v]) }} placeholder="e.g. Brown" />
            </div>
          )}
          <div><div style={lbl}>Mattress / cloth colour <span style={hint}>(optional — e.g. Xyra Black / Brown, Duke table tops)</span></div>
            <ChipPicker options={clothOptions} selected={cloths} onToggle={v => toggle(cloths, setCloths, v)} existing={famCloth}
              onAdd={v => { setExtra(e => ({ ...e, cloth: [...e.cloth, v] })); setCloths(s => s.includes(v) ? s : [...s, v]) }} placeholder="e.g. Grey" />
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text2)', background: 'var(--accent-bg)', border: '1px solid var(--border)', borderRadius: 9, padding: '10px 12px' }}>
            This makes <b>{comboCount}</b> combination{comboCount !== 1 ? 's' : ''}. Any that already exist in {familyLabel || 'the family'} are shown in the next step and left untouched.
          </div>
          <button onClick={() => { buildRows(); setStep(4) }} style={{ alignSelf: 'flex-start', padding: '10px 16px', borderRadius: 9, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>Build SKU list <ChevronRight size={15} /></button>
        </div>
      )}

      {/* STEP 4 — Finished SKUs */}
      {step === 4 && (
        <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!rows.length ? (
            <div style={{ fontSize: 13, color: 'var(--text3)' }}>Go back to step 3, pick the options, then “Build SKU list”.</div>
          ) : (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--text2)' }}><b>{newRows.length}</b> new · <b>{rows.length - newRows.length}</b> already exist (kept as is). Type a master SKU for each new one.</div>
              <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12.5, minWidth: 860 }}>
                  <thead><tr style={{ background: 'var(--bg2)' }}>
                    {['Combination', 'Master SKU *', 'Amazon SKU', 'Amazon ASIN', 'Flipkart', 'Website'].map(h => (
                      <th key={h} style={{ textAlign: 'left', padding: '8px 10px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text3)', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)' }}>{h}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {rows.map(r => (
                      <tr key={r.key} style={{ borderTop: '1px solid var(--border)', opacity: r.existingSku ? 0.6 : 1 }}>
                        <td style={{ padding: '6px 10px', whiteSpace: 'nowrap', color: 'var(--text2)' }}>
                          {[r.size, r.mattress, r.colour, r.cloth].filter(Boolean).join(' · ') || '—'}
                          <div style={{ fontSize: 11, color: 'var(--text3)' }}>{describe(familyLabel, r)}</div>
                        </td>
                        {r.existingSku ? (
                          <td colSpan={5} style={{ padding: '6px 10px', color: 'var(--text3)' }}>Already exists as <b style={{ fontFamily: 'var(--font-mono)', color: 'var(--text2)' }}>{r.existingSku}</b> — kept as is</td>
                        ) : (
                          <>
                            <td style={{ padding: '6px 6px' }}><input style={{ ...inp, minWidth: 150 }} value={r.master_sku} onChange={e => setRow(r.key, { master_sku: e.target.value })} placeholder="Type new code" /></td>
                            <td style={{ padding: '6px 6px' }}><input style={{ ...inp, minWidth: 150 }} value={r.amazon_sku} onChange={e => setRow(r.key, { amazon_sku: e.target.value })} /></td>
                            <td style={{ padding: '6px 6px' }}><input style={{ ...inp, minWidth: 120 }} value={r.amazon_asin} onChange={e => setRow(r.key, { amazon_asin: e.target.value })} /></td>
                            <td style={{ padding: '6px 6px' }}><input style={{ ...inp, minWidth: 150 }} value={r.flipkart_sku} onChange={e => setRow(r.key, { flipkart_sku: e.target.value })} /></td>
                            <td style={{ padding: '6px 6px' }}><input style={{ ...inp, minWidth: 150 }} value={r.website_sku} onChange={e => setRow(r.key, { website_sku: e.target.value })} /></td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {familySkus.length > 0 && (
                <details>
                  <summary style={{ fontSize: 12, color: 'var(--text3)', cursor: 'pointer' }}>See {familyLabel}’s existing SKU codes (to follow the same pattern)</summary>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 8, fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text2)' }}>
                    {familySkus.map(s => <span key={s.sku} title={[s.size, s.mattress, s.fcolor, s.clothcolor].filter(Boolean).join(' · ')}>{s.sku}</span>)}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {/* STEP 5 — Review */}
      {step === 5 && (
        <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--text2)' }}>One save adds, without changing anything that already exists:</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
            {[
              ['Family (box labels)', familyLabel || '—'],
              ['Frame product', familyMode === 'existing' ? (linkedProduct?.name || '—') : (productName || '—')],
              ['Frame shape (Pack & Map check)', (familyMode === 'existing' ? frameShape : shapeName) || '—'],
              ['New frame sizes', variantsToAdd.length ? variantsToAdd.map(v => v.size || 'one size').join(', ') : 'none (already set up)'],
              ['New box SKUs + SKU map', String(newRows.length)],
              ['Skipped (already exist)', String(rows.length - newRows.length)],
            ].map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 11px', background: 'var(--bg2)', borderRadius: 8 }}>
                <span style={{ color: 'var(--text3)' }}>{k}</span><b style={{ color: 'var(--text)', textAlign: 'right' as const }}>{v}</b>
              </div>
            ))}
          </div>
          <button onClick={handleSave} disabled={saving} style={{ padding: 13, borderRadius: 10, border: 'none', background: saving ? 'var(--bg2)' : 'var(--accent)', color: saving ? 'var(--text3)' : '#fff', fontSize: 14, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            {saving ? <><Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> Saving…</> : <><Check size={16} /> Save {newRows.length} new SKU{newRows.length === 1 ? '' : 's'}</>}
          </button>
        </div>
      )}

      {/* nav */}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
        <button onClick={() => setStep(s => Math.max(1, s - 1))} disabled={step === 1} style={{ padding: '9px 14px', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, fontWeight: 600, cursor: step === 1 ? 'not-allowed' : 'pointer', opacity: step === 1 ? 0.4 : 1, display: 'flex', alignItems: 'center', gap: 5 }}><ChevronLeft size={15} /> Back</button>
        {step < 5
          ? <button onClick={() => { if (step >= 3) buildRows(); setStep(s => Math.min(5, s + 1)) }} style={{ padding: '9px 16px', borderRadius: 9, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}>Next <ChevronRight size={15} /></button>
          : <span />}
      </div>
    </div>
  )
}
