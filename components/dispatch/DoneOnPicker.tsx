'use client'
// "Done on" date for work entered after the fact (Frames received, Coating).
// Quick chips for the common cases + a small month grid for the rest. No browser date input, no wheel.
// Range: today back to MAX_BACK days; future dates can't be picked.
import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, CalendarDays } from 'lucide-react'

export const MAX_BACK = 15

const pad = (n: number) => String(n).padStart(2, '0')
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const todayYmd = () => ymd(new Date())
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const fromYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }

/** Timestamp to save as the record's date: now if today, else midday (IST) of the chosen day. */
export function doneOnTimestamp(day: string): string {
  return day === todayYmd() ? new Date().toISOString() : new Date(`${day}T12:00:00+05:30`).toISOString()
}

/** True when an entry was keyed in on a different day than the work it records. */
export function enteredLate(createdAt: string, enteredAt: string | null | undefined): boolean {
  if (!enteredAt) return false
  return ymd(new Date(enteredAt)) !== ymd(new Date(createdAt)) && new Date(enteredAt) > new Date(createdAt)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const label = (s: string) => { const d = fromYmd(s); return `${d.getDate()} ${MONTHS[d.getMonth()]}` }

export default function DoneOnPicker({ value, onChange }: { value: string; onChange: (day: string) => void }) {
  const today = useMemo(() => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()), [])
  const minDay = useMemo(() => addDays(today, -MAX_BACK), [today])
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => { const d = fromYmd(value); return new Date(d.getFullYear(), d.getMonth(), 1) })

  const chips = [0, 1, 2].map(n => ({ n, day: ymd(addDays(today, -n)), text: n === 0 ? 'Today' : n === 1 ? 'Yesterday' : '2 days ago' }))
  const isChip = chips.some(c => c.day === value)

  // Month grid, weeks start Monday.
  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1)
    const lead = (first.getDay() + 6) % 7
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    const out: (Date | null)[] = Array(lead).fill(null)
    for (let d = 1; d <= days; d++) out.push(new Date(month.getFullYear(), month.getMonth(), d))
    return out
  }, [month])
  const canPrev = new Date(month.getFullYear(), month.getMonth(), 0) >= minDay
  const canNext = new Date(month.getFullYear(), month.getMonth() + 1, 1) <= today

  const chip = (active: boolean) => ({
    padding: '8px 14px', borderRadius: 999, fontSize: 13, fontWeight: 600, cursor: 'pointer',
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'var(--accent-bg, #fdeee6)' : 'var(--surface)', color: active ? 'var(--accent)' : 'var(--text2)',
  })

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const }}>
        {chips.map(c => <button key={c.n} type="button" onClick={() => { onChange(c.day); setOpen(false) }} style={chip(value === c.day)}>{c.text}</button>)}
        <button type="button" onClick={() => setOpen(o => !o)} style={{ ...chip(!isChip), display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <CalendarDays size={14} /> {isChip ? 'Other date' : label(value)}
        </button>
      </div>
      {value !== todayYmd() && (
        <div style={{ fontSize: 12, color: 'var(--today)', fontWeight: 600, marginTop: 6 }}>Saving as done on {label(value)} · today&apos;s date is kept as the entry time</div>
      )}
      {open && (
        <div style={{ marginTop: 10, padding: 12, border: '1px solid var(--border)', borderRadius: 12, background: 'var(--surface)', maxWidth: 320 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <button type="button" disabled={!canPrev} onClick={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
              style={{ border: 'none', background: 'none', cursor: canPrev ? 'pointer' : 'default', opacity: canPrev ? 1 : 0.3, padding: 4 }}><ChevronLeft size={18} /></button>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{MONTHS[month.getMonth()]} {month.getFullYear()}</span>
            <button type="button" disabled={!canNext} onClick={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
              style={{ border: 'none', background: 'none', cursor: canNext ? 'pointer' : 'default', opacity: canNext ? 1 : 0.3, padding: 4 }}><ChevronRight size={18} /></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, textAlign: 'center' as const }}>
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <div key={i} style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 600, paddingBottom: 2 }}>{d}</div>)}
            {cells.map((d, i) => {
              if (!d) return <div key={i} />
              const ok = d >= minDay && d <= today
              const sel = ymd(d) === value
              return (
                <button key={i} type="button" disabled={!ok} onClick={() => { onChange(ymd(d)); setOpen(false) }}
                  style={{ height: 36, borderRadius: 9, border: 'none', fontSize: 13.5, fontWeight: sel ? 800 : 500, cursor: ok ? 'pointer' : 'default',
                    background: sel ? 'var(--accent)' : 'transparent', color: sel ? '#fff' : ok ? 'var(--text)' : 'var(--text3)', opacity: ok ? 1 : 0.35 }}>
                  {d.getDate()}
                </button>
              )
            })}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 8 }}>Last {MAX_BACK} days only</div>
        </div>
      )}
    </div>
  )
}
