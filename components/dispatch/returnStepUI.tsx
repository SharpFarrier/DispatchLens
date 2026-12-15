'use client'
// Small shared pieces for the Returns step screens (Pickup, Refund).
import { CheckCircle2 } from 'lucide-react'
import { LATE_DAYS } from './returnSteps'

export const stepCard: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '11px 13px' }
export const stepInput: React.CSSProperties = { minWidth: 0, border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 13, color: 'var(--text)', background: '#fff', outline: 'none', boxSizing: 'border-box' }

export function stepBtn(kind: 'accent' | 'green' | 'red' | 'ghost' | 'dark' | 'off'): React.CSSProperties {
  const base: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 8, padding: '7px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'var(--font-sans)', border: 'none' }
  if (kind === 'accent') return { ...base, background: 'var(--accent)', color: '#fff' }
  if (kind === 'green') return { ...base, background: 'var(--green)', color: '#fff' }
  if (kind === 'red') return { ...base, background: 'var(--red)', color: '#fff' }
  if (kind === 'dark') return { ...base, background: 'var(--text)', color: '#fff' }
  if (kind === 'off') return { ...base, background: 'var(--border2)', color: '#fff', cursor: 'not-allowed' }
  return { ...base, background: 'var(--surface)', color: 'var(--text2)', border: '1px solid var(--border)', fontWeight: 600 }
}

/** Big red (or green when empty) banner: how many are waiting and how many are late. */
export function StepAlert({ n, late, oldest, title, doneText }: { n: number; late: number; oldest: string | null; title: (n: number) => string; doneText: string }) {
  if (n === 0) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--green)', color: '#fff', borderRadius: 12, padding: '13px 15px' }}>
        <CheckCircle2 size={22} /><div style={{ fontSize: 15, fontWeight: 700 }}>{doneText}</div>
      </div>
    )
  }
  const bg = late > 0 ? 'var(--red)' : 'var(--amber)'
  return (
    <div style={{ background: bg, color: '#fff', borderRadius: 12, padding: '12px 15px' }}>
      <div style={{ fontSize: 21, fontWeight: 800, lineHeight: 1.2 }}>{title(n)}</div>
      <div style={{ fontSize: 13, opacity: 0.95, marginTop: 2 }}>
        {late > 0 ? `${late} waiting more than ${LATE_DAYS} days` : `None older than ${LATE_DAYS} days`}
        {oldest ? ` · oldest ${new Date(oldest).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}
      </div>
    </div>
  )
}

export function StepChips({ value, onChange, chips }: { value: string; onChange: (k: string) => void; chips: [string, string][] }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {chips.map(([k, l]) => (
        <button key={k} onClick={() => onChange(k)} style={{ border: `1px solid ${value === k ? 'var(--text)' : 'var(--border)'}`, background: value === k ? 'var(--text)' : 'var(--surface)', color: value === k ? '#fff' : 'var(--text2)', borderRadius: 18, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'var(--font-sans)' }}>{l}</button>
      ))}
    </div>
  )
}

export function AgePill({ days, late }: { days: number; late: boolean }) {
  const label = days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`
  const c = late ? { bg: 'var(--critical-bg)', fg: 'var(--critical)' } : days >= 1 ? { bg: 'var(--today-bg)', fg: 'var(--today)' } : { bg: 'var(--bg2)', fg: 'var(--text2)' }
  return <span style={{ fontSize: 12, fontWeight: 800, padding: '2px 8px', borderRadius: 10, background: c.bg, color: c.fg, whiteSpace: 'nowrap', flex: 'none' }}>{label}</span>
}
