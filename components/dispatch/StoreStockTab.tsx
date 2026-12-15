'use client'
// Store › Stock — one screen in place of Warehouse › Inventory (frames) and
// Packing › Inventory (boxes). A stage strip on top shows where every bed is;
// tapping a stage opens its list. Each half is shown only to people who had
// access to it before (can_wh_inventory → frames, can_wh_pack_inventory → boxes).
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import InventoryTab, { type BoxTotals } from './InventoryTab'
import InventoryProdTab, { type FrameTotals } from './InventoryProdTab'

type View = 'boxes' | 'frames'
interface Stage { key: string; label: string; sub: string; val: number | null; color: string; view: View; card?: string }

export default function StoreStockTab({ canBoxes, canFrames }: { canBoxes: boolean; canFrames: boolean }) {
  const [view, setView] = useState<View>(canBoxes ? 'boxes' : 'frames')
  const [boxTotals, setBoxTotals] = useState<BoxTotals | null>(null)
  const [frameTotals, setFrameTotals] = useState<FrameTotals | null>(null)
  const [frameCard, setFrameCard] = useState<string | null>(null)
  const [active, setActive] = useState<string>(canBoxes ? 'stocked' : 'coated')
  const [reloadKey, setReloadKey] = useState(0)

  if (!canBoxes && !canFrames) {
    return <div style={{ padding: 48, textAlign: 'center', color: 'var(--text3)' }}>You don&apos;t have access to Stock.</div>
  }

  const stages: Stage[] = [
    ...(canFrames ? [
      { key: 'raw', label: 'Raw frames', sub: 'received, not coated', val: frameTotals?.raw ?? null, color: '#7c3aed', view: 'frames' as View, card: 'raw' },
      { key: 'coated', label: 'Coated frames', sub: 'ready to pack', val: frameTotals?.coated ?? null, color: 'var(--accent)', view: 'frames' as View, card: 'coated' },
    ] : []),
    ...(canBoxes ? [
      { key: 'packed', label: 'Packed', sub: 'boxed, not stocked yet', val: boxTotals?.packed ?? null, color: '#1d4ed8', view: 'boxes' as View },
      { key: 'stocked', label: 'In stock', sub: 'ready to dispatch', val: boxTotals?.stocked ?? null, color: 'var(--dispatched)', view: 'boxes' as View },
      { key: 'fba', label: 'At FBA', sub: 'sent to Amazon', val: boxTotals?.fba ?? null, color: 'var(--text)', view: 'boxes' as View },
    ] : []),
  ]

  const pick = (s: Stage) => {
    setActive(s.key); setView(s.view)
    if (s.view === 'frames') setFrameCard(s.card ?? null)
  }
  const reload = () => { setBoxTotals(null); setFrameTotals(null); setReloadKey(k => k + 1) }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ fontSize: 17, fontWeight: 700 }}>Stock</div>
        <button onClick={reload} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', borderRadius: 8, padding: '6px 11px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {/* Stage strip — where every bed is right now */}
      <div>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Where every bed is right now · tap a stage</div>
        <style>{`.dl-stages{display:grid;grid-template-columns:repeat(${stages.length},minmax(0,1fr));gap:8px}@media (max-width:640px){.dl-stages{grid-template-columns:repeat(2,minmax(0,1fr))}}`}</style>
        <div className="dl-stages">
          {stages.map(s => {
            const on = active === s.key
            return (
              <button key={s.key} onClick={() => pick(s)}
                style={{ textAlign: 'left', cursor: 'pointer', borderRadius: 11, padding: '11px 12px', background: on ? 'var(--accent-bg)' : 'var(--surface)', border: `${on ? 2 : 1}px solid ${on ? 'var(--accent)' : 'var(--border)'}`, fontFamily: 'var(--font-sans)' }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: s.color, fontFamily: 'var(--font-mono)', lineHeight: 1.15 }}>{s.val == null ? '…' : s.val.toLocaleString('en-IN')}</div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)', marginTop: 3 }}>{s.label}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>{s.sub}</div>
              </button>
            )
          })}
        </div>
      </div>

      {/* View switch — only when the person can see both */}
      {canBoxes && canFrames && (
        <div style={{ display: 'inline-flex', alignSelf: 'flex-start', border: '1px solid var(--border)', borderRadius: 9, overflow: 'hidden' }}>
          {([['boxes', 'Boxes by SKU'], ['frames', 'Frames by size']] as [View, string][]).map(([k, l]) => (
            <button key={k} onClick={() => { setView(k); setActive(k === 'boxes' ? 'stocked' : (frameCard || 'coated')) }}
              style={{ padding: '7px 14px', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-sans)', background: view === k ? 'var(--text)' : 'var(--surface)', color: view === k ? '#fff' : 'var(--text2)' }}>{l}</button>
          ))}
        </div>
      )}

      {/* Both stay mounted so the strip has every number; only one is visible. */}
      {canBoxes && <div style={{ display: view === 'boxes' ? 'block' : 'none' }}><InventoryTab key={`b${reloadKey}`} onTotals={setBoxTotals} /></div>}
      {canFrames && <div style={{ display: view === 'frames' ? 'block' : 'none' }}><InventoryProdTab key={`f${reloadKey}`} onTotals={setFrameTotals} activeCard={frameCard} onActiveCard={k => { setFrameCard(k); if (k) setActive(k) }} /></div>}
    </div>
  )
}
