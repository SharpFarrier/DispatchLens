'use client'
// Returns test — owner-only tab to manage and track every return from request to its end.
import { useState } from 'react'
import ReturnsJourney from './ReturnsJourney'

export default function ReturnsTestTab({ onNavigate, reloadSignal }: { onNavigate?: (key: string) => void; reloadSignal?: number }) {
  const [view, setView] = useState<'work' | 'track'>('work')
  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' as const }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0 }}>Returns <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)', background: 'var(--accent-bg)', padding: '2px 8px', borderRadius: 10, verticalAlign: 'middle' }}>TEST · only you</span></h1>
          <div style={{ color: 'var(--text2)', fontSize: 14, marginTop: 4 }}>Every return, from the customer&apos;s request until it&apos;s back in stock or closed.</div>
        </div>
        <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', padding: 4, borderRadius: 10 }}>
          {([['work', 'Work by step'], ['track', 'Track a return']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setView(k)} style={{ padding: '8px 16px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 500, background: view === k ? 'var(--surface)' : 'transparent', color: view === k ? 'var(--text)' : 'var(--text2)', boxShadow: view === k ? '0 1px 2px rgba(0,0,0,.06)' : 'none' }}>{l}</button>
          ))}
        </div>
      </div>
      <ReturnsJourney view={view} onView={setView} onNavigate={onNavigate} reloadSignal={reloadSignal} />
    </div>
  )
}
