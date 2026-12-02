'use client'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { createClient } from '@/lib/supabase/client'
import { detectPlatform } from '@/lib/skuResolver'
import { RefreshCw, Download, X } from 'lucide-react'

// OTDR = on-time / tracked, over a 30-day window bucketed by promised delivery date (EDD),
// ending 10 days before each date. Amazon orders, all courier partners.
//   Tracked (denominator)  = dispatched, non-cancelled orders with an EDD in the window
//                            (delivered + in-transit) — by order, RTO excluded, matches Amazon's total.
//   On-time (numerator)    = delivered on/before the EDD.
//   In-transit             = tracked-but-not-yet-delivered (outcome not final).

interface Tracked { orderId: string; awb: string; courier: string; promise: string; deliveredAt: string | null; onTime: boolean; delivered: boolean }
type Pick = 'late' | 'transit' | 'ontime' | 'all'
const TARGET = 97

const IST = 5.5 * 3600 * 1000
const istDateStr = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10)
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const fmtDay = (iso: string) => { const d = new Date(iso + 'T00:00:00Z'); return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }

export default function OtdrTab() {
  const supabase = createClient()
  const [orders, setOrders] = useState<Tracked[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState<string>('')
  const [openDay, setOpenDay] = useState<number | null>(null)
  const [pick, setPick] = useState<Pick>('late')

  const load = useCallback(async () => {
    setLoading(true); setErr(null)
    try {
      // Collapse multi-piece orders (same order_id spans several rows) into ONE per order,
      // so counts are by order, not by piece.
      //   delivered  = ALL pieces delivered (a partly-delivered order isn't on-time yet)
      //   promise    = latest piece's EDD  ·  delivered_at = latest delivery
      //   RTO if ANY piece is RTO -> the whole order is dropped.
      const byOrder = new Map<string, { promise: string; anyRto: boolean; allDelivered: boolean; latestDeliv: string | null; awbs: Set<string>; courier: string }>()
      const pageSize = 1000
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase.from('dispatch_orders')
          .select('order_id, promise_date, delivered_at, tracking_status, delivery_source, tracking_number, courier')
          .eq('is_dispatched', true)
          .eq('is_cancelled', false)
          .not('promise_date', 'is', null)
          .neq('tracking_status', 'rto')
          .range(from, from + pageSize - 1)
        if (error) throw error
        const rows = (data || []) as { order_id: string; promise_date: string; delivered_at: string | null; tracking_status: string | null; delivery_source: string | null; tracking_number: string | null; courier: string | null }[]
        // Exclude manual deliveries — courier tracking is the source of truth for OTDR.
        const cleanRows = rows.filter(r => r.delivery_source !== 'manual')
        for (const r of cleanRows) {
          if (detectPlatform(r.order_id) !== 'Amazon') continue
          const promise = String(r.promise_date).slice(0, 10)
          if (!/^\d{4}-\d{2}-\d{2}$/.test(promise)) continue
          const pieceDelivered = r.tracking_status === 'delivered'   // trust status; delivered_at may be missing
          const prev = byOrder.get(r.order_id)
          if (!prev) {
            byOrder.set(r.order_id, {
              promise, anyRto: r.tracking_status === 'rto',
              allDelivered: pieceDelivered,
              latestDeliv: pieceDelivered ? (r.delivered_at as string) : null,
              awbs: new Set(r.tracking_number ? [r.tracking_number] : []), courier: r.courier || '',
            })
          } else {
            prev.anyRto = prev.anyRto || r.tracking_status === 'rto'
            if (r.tracking_number) prev.awbs.add(r.tracking_number)
            prev.allDelivered = prev.allDelivered && pieceDelivered
            if (promise > prev.promise) prev.promise = promise                    // latest EDD
            if (pieceDelivered && (!prev.latestDeliv || (r.delivered_at as string) > prev.latestDeliv)) prev.latestDeliv = r.delivered_at as string
          }
        }
        if (rows.length < pageSize) break
      }
      const acc: Tracked[] = []
      for (const [orderId, o] of byOrder.entries()) {
        if (o.anyRto) continue                                                    // drop RTO orders
        const delivered = o.allDelivered
        // On-time: if we have a delivery date, compare it to the EDD. If the order is
        // delivered but the timestamp is missing (stale-sync artifact), treat it as on-time
        // (option a) — a confirmed delivery shouldn't be punished for a missing field.
        const onTime = delivered && (o.latestDeliv ? istDateStr(new Date(o.latestDeliv)) <= o.promise : true)
        acc.push({ orderId, awb: Array.from(o.awbs).join(', '), courier: o.courier, promise: o.promise, deliveredAt: delivered ? o.latestDeliv : null, onTime, delivered })
      }
      setOrders(acc)
      setLoadedAt(new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }))
    } catch (e) { setErr((e as Error).message) }
    setLoading(false)
  }, [supabase])
  useEffect(() => { void load() }, [load])

  const projection = useMemo(() => {
    const today = istDateStr(new Date())
    const out: { d: number; date: string; start: string; end: string; tracked: number; onTime: number; inTransit: number; otdr: number | null }[] = []
    for (let d = 0; d <= 10; d++) {
      const target = addDays(today, d)
      const end = addDays(target, -10)
      const start = addDays(end, -29)
      let tracked = 0, onTime = 0, inTransit = 0
      for (const o of orders) if (o.promise >= start && o.promise <= end) { tracked++; if (o.onTime) onTime++; if (!o.delivered) inTransit++ }
      out.push({ d, date: target, start, end, tracked, onTime, inTransit, otdr: tracked ? +(onTime / tracked * 100).toFixed(2) : null })
    }
    return out
  }, [orders])

  const todayRow = projection[0]

  // Drill-down: the orders behind one day's window.
  const dayOrders = useMemo(() => {
    if (openDay == null) return null
    const p = projection[openDay]; if (!p) return null
    const inWin = orders.filter(o => o.promise >= p.start && o.promise <= p.end)
    const late = inWin.filter(o => o.delivered && !o.onTime)
    const transit = inWin.filter(o => !o.delivered)
    const ontime = inWin.filter(o => o.onTime)
    const list = (pick === 'late' ? late : pick === 'transit' ? transit : pick === 'ontime' ? ontime : inWin)
      .slice().sort((a, b) => a.promise.localeCompare(b.promise))
    return { p, list, n: { late: late.length, transit: transit.length, ontime: ontime.length, all: inWin.length } }
  }, [openDay, pick, projection, orders])
  const exportDay = () => {
    if (!dayOrders) return
    const esc = (v: string) => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
    const lines = [['Order ID', 'AWB', 'Courier', 'Promised (EDD)', 'Delivered', 'Result'].join(',')]
    for (const o of dayOrders.list) lines.push([o.orderId, o.awb, o.courier, o.promise, o.deliveredAt ? istDateStr(new Date(o.deliveredAt)) : '', o.onTime ? 'On-time' : o.delivered ? 'Late' : 'In transit'].map(esc).join(','))
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `otdr-${dayOrders.p.date}-${pick}.csv`; a.click()
  }
  const vals = projection.map(p => p.otdr).filter((v): v is number => v != null)
  const minV = Math.min(TARGET - 1, ...(vals.length ? vals : [TARGET]))
  const maxV = Math.max(TARGET + 1, ...(vals.length ? vals : [TARGET]))
  const colorFor = (v: number | null) => v == null ? 'var(--text3)' : v >= TARGET ? 'var(--dispatched)' : 'var(--critical)'

  const W = 640, H = 180, padL = 40, padR = 16, padT = 16, padB = 28
  const x = (i: number) => padL + (i / 10) * (W - padL - padR)
  const y = (v: number) => padT + (1 - (v - minV) / (maxV - minV || 1)) * (H - padT - padB)
  const linePts = projection.map((p, i) => p.otdr == null ? null : `${x(i)},${y(p.otdr)}`).filter(Boolean).join(' ')

  const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10 }

  return (
    <div style={{ maxWidth: 980, display: 'flex', flexDirection: 'column' as const, gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 20, fontWeight: 800, margin: '0 0 4px' }}>Delivery Performance — OTDR forecast</h2>
          <p style={{ fontSize: 12.5, color: 'var(--text3)', margin: 0, lineHeight: 1.5, maxWidth: 720 }}>
            Projected On-Time Delivery Rate for each of the next 10 days, as the 30-day window (by promised delivery date, ending 10 days before each date) rolls forward. Amazon orders, all courier partners, counted by order (RTO excluded). OTDR = on-time ÷ tracked; tracked = dispatched orders in the window, including in-transit.
          </p>
        </div>
        <button onClick={() => void load()} disabled={loading} style={{ marginLeft: 'auto', padding: '7px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', cursor: loading ? 'default' : 'pointer', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' as const }}>
          <RefreshCw size={13} style={loading ? { animation: 'spin 1s linear infinite' } : undefined} /> {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {err && <div style={{ borderRadius: 8, padding: '10px 14px', fontSize: 13, fontWeight: 600, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)' }}>Load failed: {err}</div>}

      {loading && !orders.length ? (
        <div style={{ ...card, padding: 40, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading tracked orders…</div>
      ) : (<>
        {/* Today hero */}
        <div style={{ ...card, padding: 18, maxWidth: 300 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: 0.5, color: 'var(--text3)' }}>Today&apos;s OTDR</div>
          <div style={{ fontSize: 40, fontWeight: 800, fontFamily: 'var(--font-mono)', color: colorFor(todayRow?.otdr ?? null), lineHeight: 1.1, marginTop: 4 }}>{todayRow?.otdr != null ? todayRow.otdr + '%' : '—'}</div>
          <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 4 }}>{todayRow ? `${todayRow.onTime.toLocaleString('en-IN')} on-time / ${todayRow.tracked.toLocaleString('en-IN')} tracked` : ''}</div>
          <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>Window {todayRow ? `${fmtDay(todayRow.start)} – ${fmtDay(todayRow.end)}` : ''} · target {TARGET}%+</div>
        </div>

        {/* Trend chart */}
        <div style={{ ...card, padding: '16px 12px' }}>
          <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
            <line x1={padL} x2={W - padR} y1={y(TARGET)} y2={y(TARGET)} stroke="var(--critical)" strokeWidth="1" strokeDasharray="4 3" opacity="0.7" />
            <text x={W - padR} y={y(TARGET) - 4} textAnchor="end" fontSize="10" fill="var(--critical)">Target {TARGET}%</text>
            {[minV, (minV + maxV) / 2, maxV].map((v, i) => (
              <text key={i} x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill="var(--text3)">{v.toFixed(1)}</text>
            ))}
            {linePts && <polyline points={linePts} fill="none" stroke="var(--accent)" strokeWidth="2" />}
            {projection.map((p, i) => p.otdr == null ? null : (
              <g key={i}>
                <circle cx={x(i)} cy={y(p.otdr)} r="3.5" fill={colorFor(p.otdr)} />
                <text x={x(i)} y={H - padB + 16} textAnchor="middle" fontSize="9" fill="var(--text3)">{p.d === 0 ? 'Today' : `+${p.d}`}</text>
              </g>
            ))}
          </svg>
        </div>

        {/* Per-day table */}
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ overflowX: 'auto' as const }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12.5, minWidth: 620 }}>
              <thead><tr>
                {['Day', 'EDD window', 'On-time', 'In-transit', 'Tracked', 'OTDR', 'vs today'].map((h, i) => (
                  <th key={h} style={{ padding: '9px 12px', textAlign: i >= 2 ? 'right' as const : 'left' as const, fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', background: 'var(--bg2)', whiteSpace: 'nowrap' as const }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {projection.map(p => {
                  const delta = p.otdr != null && todayRow?.otdr != null ? +(p.otdr - todayRow.otdr).toFixed(2) : null
                  return (
                    <tr key={p.d} onClick={() => setOpenDay(openDay === p.d ? null : p.d)} title="Show the orders behind this day" style={{ borderTop: '1px solid var(--border)', background: openDay === p.d ? 'var(--accent-bg)' : p.d === 0 ? 'var(--bg2)' : undefined, cursor: 'pointer' }}>
                      <td style={{ padding: '9px 12px', fontWeight: p.d === 0 ? 700 : 400 }}>{p.d === 0 ? 'Today' : `+${p.d}d`} <span style={{ color: 'var(--text3)', fontWeight: 400 }}>· {fmtDay(p.date)}</span></td>
                      <td style={{ padding: '9px 12px', color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>{fmtDay(p.start)} – {fmtDay(p.end)}</td>
                      <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)' }}>{p.onTime.toLocaleString('en-IN')}</td>
                      <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', color: p.inTransit ? 'var(--today)' : 'var(--text3)' }}>{p.inTransit.toLocaleString('en-IN')}</td>
                      <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', color: 'var(--text2)' }}>{p.tracked.toLocaleString('en-IN')}</td>
                      <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, color: colorFor(p.otdr) }}>{p.otdr != null ? p.otdr + '%' : '—'}</td>
                      <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontSize: 11, color: delta == null ? 'var(--text3)' : delta > 0 ? 'var(--dispatched)' : delta < 0 ? 'var(--critical)' : 'var(--text3)' }}>{delta == null ? '—' : delta === 0 ? '±0' : (delta > 0 ? '+' : '') + delta}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--text3)' }}>
            {orders.length.toLocaleString('en-IN')} tracked Amazon orders loaded{loadedAt ? ` · ${loadedAt}` : ''}. On-time = delivered on/before EDD. In-transit orders are in the tracked denominator; their day&apos;s number firms up as they deliver. Tap a day to see its orders.
          </div>
        </div>

        {dayOrders && (
          <div style={{ ...card, overflow: 'hidden' }}>
            <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{dayOrders.p.d === 0 ? 'Today' : `+${dayOrders.p.d}d`} · {fmtDay(dayOrders.p.date)} <span style={{ fontWeight: 400, color: 'var(--text3)', fontSize: 12 }}>· EDD {fmtDay(dayOrders.p.start)} – {fmtDay(dayOrders.p.end)}</span></div>
              <div style={{ display: 'flex', gap: 3, background: 'var(--bg2)', padding: 3, borderRadius: 7 }}>
                {([['late', 'Late', 'var(--critical)'], ['transit', 'In transit', 'var(--today)'], ['ontime', 'On-time', 'var(--dispatched)'], ['all', 'All', 'var(--text2)']] as [Pick, string, string][]).map(([k, l, c]) => (
                  <button key={k} onClick={() => setPick(k)} style={{ padding: '5px 10px', borderRadius: 5, border: 'none', cursor: 'pointer', background: pick === k ? 'var(--surface)' : 'transparent', color: pick === k ? 'var(--text)' : 'var(--text2)', fontSize: 12, fontWeight: 600, boxShadow: pick === k ? '0 1px 2px rgba(0,0,0,0.08)' : 'none', display: 'inline-flex', gap: 5 }}>{l}<span style={{ fontFamily: 'var(--font-mono)', color: c }}>{dayOrders.n[k]}</span></button>
                ))}
              </div>
              <button onClick={exportDay} disabled={!dayOrders.list.length} style={{ marginLeft: 'auto', padding: '6px 11px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Download size={12} /> Export</button>
              <button onClick={() => setOpenDay(null)} title="Close" style={{ border: 'none', background: 'none', color: 'var(--text3)', cursor: 'pointer', display: 'flex' }}><X size={15} /></button>
            </div>
            <div style={{ overflowX: 'auto' as const, maxHeight: 480, overflowY: 'auto' as const }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12.5, minWidth: 620 }}>
                <thead><tr>
                  {['Order ID', 'AWB', 'Courier', 'Promised (EDD)', 'Delivered', 'Result'].map(h => (
                    <th key={h} style={{ position: 'sticky' as const, top: 0, padding: '8px 12px', textAlign: 'left' as const, fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', background: 'var(--bg2)', whiteSpace: 'nowrap' as const }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {dayOrders.list.length === 0 ? (
                    <tr><td colSpan={6} style={{ padding: 24, textAlign: 'center' as const, color: 'var(--text3)' }}>No orders here.</td></tr>
                  ) : dayOrders.list.map(o => {
                    const res = o.onTime ? ['On-time', 'var(--dispatched)'] : o.delivered ? ['Late', 'var(--critical)'] : ['In transit', 'var(--today)']
                    return (
                      <tr key={o.orderId} style={{ borderTop: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{o.orderId}</td>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{o.awb || '—'}</td>
                        <td style={{ padding: '8px 12px', color: 'var(--text2)' }}>{o.courier || '—'}</td>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{fmtDay(o.promise)}</td>
                        <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{o.deliveredAt ? fmtDay(istDateStr(new Date(o.deliveredAt))) : '—'}</td>
                        <td style={{ padding: '8px 12px', fontWeight: 600, color: res[1] }}>{res[0]}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>)}
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}
