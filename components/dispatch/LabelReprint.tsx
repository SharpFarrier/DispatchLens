'use client'
// Admin-only: download labels that were already generated, as the same PDF the first print used.
//   kind 'box'   → SW box labels (packed_units): barcode + SKU, like Pack › Box labels.
//   kind 'frame' → HT frame labels (pieces): barcode + shape/size/colour/mattress, like a coating trolley.
// Takes barcodes pasted or scanned (any separator) and ranges ("SW-05800 to SW-05820" or "SW-05800-SW-05820").
// Read-only: nothing in the database changes.
import { useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Download, ChevronDown, ChevronRight } from 'lucide-react'
import { sharePackedLabelsPDF, type LabelUnit } from './packedLabelGenerator'
import { shareLabelsPDF, type LabelPiece } from './labelGenerator'

const MAX_LABELS = 500

// "SW-05800 to SW-05820", "SW-05800-SW-05820", "SW-05800..SW-05820" → every code in between, same padding.
export function expandCodes(text: string): { codes: string[]; error: string | null } {
  const out: string[] = []
  const t = text.replace(/\s+(to|till|until)\s+/gi, '..').replace(/([A-Za-z]+-\d+)\s*(?:-|–|\.\.)\s*([A-Za-z]+-\d+)/g, '$1..$2')
  for (const tok of t.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)) {
    const m = tok.match(/^([A-Za-z]+-)(\d+)\.\.([A-Za-z]+-)(\d+)$/)
    if (m) {
      if (m[1].toUpperCase() !== m[3].toUpperCase()) return { codes: [], error: `${tok}: both ends need the same prefix` }
      const a = parseInt(m[2], 10), b = parseInt(m[4], 10), pad = m[2].length
      if (b < a) return { codes: [], error: `${tok}: the range runs backwards` }
      if (b - a + 1 > MAX_LABELS) return { codes: [], error: `${tok}: more than ${MAX_LABELS} labels in one go` }
      for (let n = a; n <= b; n++) out.push(m[1].toUpperCase() + String(n).padStart(pad, '0'))
    } else out.push(tok.toUpperCase())
  }
  return { codes: [...new Set(out)], error: null }
}

interface Found { barcode: string; status: string; line: string; unit: LabelUnit | LabelPiece }

export default function LabelReprint({ kind }: { kind: 'box' | 'frame' }) {
  const supabase = useMemo(() => createClient(), [])
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [found, setFound] = useState<Found[] | null>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [done, setDone] = useState<string | null>(null)
  const prefix = kind === 'box' ? 'SW-' : 'HT-'

  const check = async () => {
    setErr(null); setDone(null); setFound(null); setMissing([])
    const { codes, error } = expandCodes(text)
    if (error) { setErr(error); return }
    if (!codes.length) { setErr('Type, paste or scan at least one barcode'); return }
    if (codes.length > MAX_LABELS) { setErr(`${codes.length} labels — the limit is ${MAX_LABELS} per download`); return }
    setBusy(true)
    try {
      const rows: Found[] = []
      for (let i = 0; i < codes.length; i += 200) {
        const chunk = codes.slice(i, i + 200)
        if (kind === 'box') {
          const { data, error: e } = await supabase.from('packed_units').select('barcode, sku, status').in('barcode', chunk)
          if (e) throw e
          for (const r of (data || []) as { barcode: string; sku: string | null; status: string }[])
            rows.push({ barcode: r.barcode, status: r.status, line: r.sku || '—', unit: { barcode: r.barcode, descr: r.sku || '' } })
        } else {
          const { data, error: e } = await supabase.from('pieces').select('barcode, shape, size, colour, mattress, status').in('barcode', chunk)
          if (e) throw e
          for (const r of (data || []) as (LabelPiece & { status: string })[])
            rows.push({ barcode: r.barcode, status: r.status, line: [r.shape, r.size, r.colour, r.mattress].filter(Boolean).join(' · ') || '—',
              unit: { barcode: r.barcode, shape: r.shape, size: r.size, colour: r.colour, mattress: r.mattress } })
        }
      }
      const got = new Set(rows.map(r => r.barcode.toUpperCase()))
      // Keep the order they were typed in.
      const order = new Map(codes.map((c, i) => [c, i]))
      rows.sort((a, b) => (order.get(a.barcode.toUpperCase()) ?? 0) - (order.get(b.barcode.toUpperCase()) ?? 0))
      setFound(rows)
      setMissing(codes.filter(c => !got.has(c)))
    } catch (e) { setErr('Error: ' + (e as Error).message) }
    finally { setBusy(false) }
  }

  const download = async () => {
    if (!found?.length) return
    setBusy(true); setErr(null)
    try {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
      const name = `${kind === 'box' ? 'box' : 'frame'}-labels-${found[0].barcode}${found.length > 1 ? `-x${found.length}` : ''}-${stamp}.pdf`
      const r = kind === 'box'
        ? await sharePackedLabelsPDF(found.map(f => f.unit as LabelUnit), name)
        : await shareLabelsPDF(found.map(f => f.unit as LabelPiece), name)
      if (r !== 'cancelled') setDone(`${found.length} label${found.length === 1 ? '' : 's'} ${r === 'shared' ? 'shared' : 'downloaded'}`)
    } catch (e) { setErr('Error: ' + (e as Error).message) }
    finally { setBusy(false) }
  }

  const statusCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const f of found || []) m[f.status] = (m[f.status] || 0) + 1
    return Object.entries(m)
  }, [found])

  const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12 }
  const btn = { padding: '9px 16px', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, border: 'none' } as const

  return (
    <div style={{ ...card, padding: 14, marginBottom: 16 }}>
      <button onClick={() => setOpen(o => !o)} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none', padding: 0, cursor: 'pointer', width: '100%', textAlign: 'left' as const }}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <Download size={15} style={{ color: 'var(--accent)' }} />
        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>Download {kind === 'box' ? 'box' : 'frame'} labels again</span>
        <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 'auto' }}>Admin only · nothing changes in stock</span>
      </button>

      {open && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--text2)' }}>
            Scan, paste or type barcodes, or a range: <span style={{ fontFamily: 'var(--font-mono)' }}>{prefix}{kind === 'box' ? '05800' : '022240'} to {prefix}{kind === 'box' ? '05820' : '022260'}</span>. Up to {MAX_LABELS} at a time.
          </div>
          <textarea value={text} onChange={e => { setText(e.target.value); setFound(null); setDone(null) }}
            placeholder={kind === 'box' ? 'SW-05881, SW-05882\nSW-06000 to SW-06010' : 'HT-022249\nHT-022240 to HT-022260'}
            rows={3} style={{ width: '100%', padding: '10px 12px', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 13, outline: 'none', resize: 'vertical' as const }} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
            <button onClick={() => void check()} disabled={busy || !text.trim()} style={{ ...btn, background: 'var(--surface2)', color: 'var(--text)', border: '1px solid var(--border)', opacity: busy || !text.trim() ? 0.5 : 1 }}>Check barcodes</button>
            {found && found.length > 0 && (
              <button onClick={() => void download()} disabled={busy} style={{ ...btn, background: 'var(--accent)', color: '#fff', opacity: busy ? 0.5 : 1 }}><Download size={14} /> Download {found.length} label{found.length === 1 ? '' : 's'}</button>
            )}
          </div>

          {err && <div style={{ fontSize: 12.5, color: 'var(--critical)', fontWeight: 600 }}>{err}</div>}
          {done && <div style={{ fontSize: 12.5, color: 'var(--dispatched)', fontWeight: 600 }}>✓ {done}</div>}
          {missing.length > 0 && (
            <div style={{ fontSize: 12.5, color: 'var(--critical)' }}>
              Not in the system ({missing.length}), left out: <span style={{ fontFamily: 'var(--font-mono)' }}>{missing.slice(0, 12).join(', ')}{missing.length > 12 ? ` +${missing.length - 12} more` : ''}</span>
            </div>
          )}

          {found && found.length > 0 && (
            <div>
              <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 6 }}>
                {found.length} found · {statusCounts.map(([s, n]) => `${n} ${s}`).join(' · ')}
                {statusCounts.some(([s]) => s === 'void' || s === 'dispatched' || s === 'scrapped') && <span style={{ color: 'var(--today)', fontWeight: 600 }}> · check before printing void / dispatched / scrapped ones</span>}
              </div>
              <div style={{ maxHeight: 220, overflowY: 'auto' as const, border: '1px solid var(--border)', borderRadius: 9 }}>
                {found.map(f => (
                  <div key={f.barcode} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, minWidth: 92 }}>{f.barcode}</span>
                    <span style={{ flex: 1, color: 'var(--text2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{f.line}</span>
                    <span style={{ fontSize: 11, color: ['void', 'dispatched', 'scrapped'].includes(f.status) ? 'var(--today)' : 'var(--text3)', fontWeight: 600 }}>{f.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
