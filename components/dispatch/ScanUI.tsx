'use client'
// Shared building blocks for every scan screen (Pack & Map look): numbered steps,
// a big input with the camera button inside it, a big coloured result, and a
// "this session" list with Undo. Logic stays in each screen; this is only layout.
import { Camera, Check, X, AlertTriangle, Lock, Undo2 } from 'lucide-react'

export type ScanResultType = 'success' | 'warn' | 'error'

export const scanStep: React.CSSProperties = { display: 'flex', gap: 11, alignItems: 'flex-start', padding: 12, borderRadius: 11, border: '1px solid var(--border)', background: 'var(--surface2)' }
export const scanStepActive: React.CSSProperties = { background: 'var(--accent-bg)', borderColor: 'var(--accent)', boxShadow: '0 0 0 3px rgba(194,65,12,.10)' }
export const scanStepDone: React.CSSProperties = { background: 'var(--green-soft)', borderColor: '#bfe6cc' }
const num: React.CSSProperties = { width: 22, height: 22, borderRadius: '50%', flex: 'none', display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700, fontFamily: 'var(--font-mono)', background: 'var(--text3)', color: '#fff' }
const cap: React.CSSProperties = { fontSize: 13, fontWeight: 700, marginBottom: 3 }
const hint: React.CSSProperties = { fontSize: 12, color: 'var(--text3)' }

/** Screen title row: name on the left, a session counter on the right. */
export function ScanHeader({ title, count, countLabel }: { title: string; count: number; countLabel: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>{title}</div>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: '4px 10px', fontFamily: 'var(--font-mono)' }}>{count} {countLabel}</span>
    </div>
  )
}

/** One numbered step. state: active (orange), done (green tick), locked (greyed). */
export function ScanStep({ n, state, title, hint: hintText, children }: {
  n: number; state: 'active' | 'done' | 'locked'; title: string; hint?: React.ReactNode; children?: React.ReactNode
}) {
  const box = state === 'active' ? { ...scanStep, ...scanStepActive } : state === 'done' ? { ...scanStep, ...scanStepDone } : { ...scanStep, opacity: 0.55 }
  const dot = state === 'active' ? 'var(--accent)' : state === 'done' ? 'var(--green)' : 'var(--text3)'
  return (
    <div style={box}>
      <div style={{ ...num, background: dot }}>{state === 'done' ? <Check size={13} strokeWidth={3} /> : n}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={cap}>{title}</div>
        {hintText && <div style={{ ...hint, display: 'flex', alignItems: 'center', gap: 5 }}>{state === 'locked' && <Lock size={11} />}{hintText}</div>}
        {children}
      </div>
    </div>
  )
}

/** Big scan input with the camera button inside it. Enter submits and clears. */
export function ScanInput({ inputRef, onScan, placeholder, onCamera, cameraOn = false, disabled = false }: {
  inputRef?: React.RefObject<HTMLInputElement | null>; onScan: (v: string) => void; placeholder: string
  /** Leave out for screens with no camera scanner: the button is then hidden. */
  onCamera?: () => void; cameraOn?: boolean; disabled?: boolean
}) {
  return (
    <div style={{ position: 'relative', marginTop: 8 }}>
      <input ref={inputRef} autoFocus disabled={cameraOn || disabled} placeholder={cameraOn ? 'Camera is on — point it at the barcode' : placeholder}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const v = e.currentTarget.value; e.currentTarget.value = ''; onScan(v) } }}
        style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 600, color: 'var(--text)', background: cameraOn ? 'var(--bg2)' : '#fff', border: '1.5px solid var(--accent)', borderRadius: 10, padding: onCamera ? '13px 52px 13px 13px' : '13px', outline: 'none' }} />
      {onCamera && <button type="button" onClick={onCamera} title={cameraOn ? 'Camera on' : 'Use camera'} aria-label="Use camera"
        style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', width: 40, height: 36, borderRadius: 8, border: '1px solid var(--border)', background: cameraOn ? 'var(--accent)' : 'var(--surface)', color: cameraOn ? '#fff' : 'var(--text2)', display: 'grid', placeItems: 'center', cursor: 'pointer' }}>
        <Camera size={17} />
      </button>}
    </div>
  )
}

/** Big coloured result for the last scan. Stays until the next scan. */
export function ScanResult({ result }: { result: { type: ScanResultType; msg: string } | null }) {
  if (!result) return null
  const bg = result.type === 'success' ? 'var(--green)' : result.type === 'warn' ? 'var(--amber)' : 'var(--red)'
  const Icon = result.type === 'success' ? Check : result.type === 'warn' ? AlertTriangle : X
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, background: bg, color: '#fff', borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'rgba(255,255,255,.22)', display: 'grid', placeItems: 'center', flex: 'none' }}><Icon size={22} strokeWidth={3} /></div>
      <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.35, wordBreak: 'break-word' }}>{result.msg}</div>
    </div>
  )
}

/** "Done this session" list with an Undo per row. */
export function ScanSessionList({ title, items, onUndo, emptyText }: {
  title: string; emptyText: string
  items: { key: string; main: string; tag?: string }[]
  onUndo: (key: string) => void
}) {
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text2)', marginBottom: 8 }}>{title} · {items.length}</div>
      {!items.length ? (
        <div style={{ background: 'var(--surface)', border: '1px dashed var(--border)', borderRadius: 10, padding: 18, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>{emptyText}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
          {items.map(it => (
            <div key={it.key} style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 12px', fontSize: 13 }}>
              <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>{it.main}</span>
              {it.tag && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text2)', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 5, padding: '1px 6px' }}>{it.tag}</span>}
              <span style={{ flex: 1 }} />
              <button onClick={() => onUndo(it.key)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--surface2)', border: '1px solid var(--border)', color: 'var(--text2)', borderRadius: 7, padding: '5px 9px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                <Undo2 size={13} /> Undo
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
