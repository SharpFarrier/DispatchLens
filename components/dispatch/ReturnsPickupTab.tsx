'use client'
// Returns › 2 · Pickup — every approved customer return that has no reverse AWB yet.
// A return leaves this list only when its AWB is saved, or it's closed with a reason.
import { useEffect, useMemo, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { logOrderEvent } from '@/lib/orderEvents'
import { RefreshCw, X } from 'lucide-react'
import { STEP_COLS, type StepRow, pickupList, pickupSince, ageDays, isLate, platformOf, reasonOf, LATE_DAYS } from './returnSteps'
import { StepAlert, StepChips, AgePill, stepCard, stepInput, stepBtn } from './returnStepUI'

const CLOSE_REASONS = ['Customer cancelled the return', 'Customer kept the product', 'Replacement sent instead', 'Duplicate entry', 'Other']

export default function ReturnsPickupTab({ userEmail, onChanged }: { userEmail: string; onChanged?: () => void }) {
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<StepRow[] | null>(null)
  const [filter, setFilter] = useState('all')
  const [draft, setDraft] = useState<Record<string, { awb: string; courier: string }>>({})
  const [closing, setClosing] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState(CLOSE_REASONS[0])
  const [closeNote, setCloseNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    setNow(Date.now())
    const data = await fetchAllRows<StepRow>((f, t) => supabase.from('returns').select(STEP_COLS).order('created_at').order('id').range(f, t))
    setRows(pickupList(data))
  }, [supabase])
  useEffect(() => { void load() }, [load])

  const list = rows || []
  const late = list.filter(r => isLate(pickupSince(r), now))
  const shown = list.filter(r =>
    filter === 'all' ? true : filter === 'late' ? isLate(pickupSince(r), now) : platformOf(r.order_id) === filter)

  const save = async (r: StepRow) => {
    const d = draft[r.id]
    if (!d?.awb.trim() || !d.courier) return
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({
      reverse_tracking_id: d.awb.trim(), reverse_courier: d.courier, reverse_tracking_status: null, reverse_tracking_label: null,
      pickup_booked_at: at, pickup_booked_by: userEmail || null,
      ...(r.coord_state === 'approved' ? { coord_state: 'picked_up' } : {}), updated_at: at,
    }).eq('id', r.id).is('reverse_tracking_id', null)
    setBusy(null)
    if (error) { setMsg('Could not save: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Return pickup booked', `${d.courier} · ${d.awb.trim()}`)
    setRows(p => (p || []).filter(x => x.id !== r.id))
    setDraft(p => { const n = { ...p }; delete n[r.id]; return n })
    setMsg(`Saved — ${r.order_id || r.barcode} moved to Receive`)
    onChanged?.()
  }

  const close = async (r: StepRow) => {
    const reason = closeReason === 'Other' ? closeNote.trim() : (closeNote.trim() ? `${closeReason} — ${closeNote.trim()}` : closeReason)
    if (!reason) return
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ closed_untracked_at: at, closed_reason: reason, closed_by: userEmail || null, updated_at: at })
      .eq('id', r.id).is('closed_untracked_at', null)
    setBusy(null)
    if (error) { setMsg('Could not close: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Return closed at pickup', reason)
    setRows(p => (p || []).filter(x => x.id !== r.id))
    setClosing(null); setCloseNote(''); setCloseReason(CLOSE_REASONS[0])
    setMsg(`Closed — ${r.order_id || r.barcode}`)
    onChanged?.()
  }

  const plat = (p: string) => list.filter(r => platformOf(r.order_id) === p).length

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>Returns · step 2</div>
          <div style={{ fontSize: 19, fontWeight: 700 }}>Pickup</div>
        </div>
        <button onClick={() => { setRows(null); void load() }} style={stepBtn('ghost')}><RefreshCw size={13} /> Refresh</button>
      </div>

      {rows === null ? <div style={{ ...stepCard, padding: 40, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div> : (<>
        <StepAlert n={list.length} late={late.length} oldest={list[0] ? pickupSince(list[0]) : null}
          title={n => `${n} approved, not picked up`} doneText="Every approved return has a pickup booked" />

        {msg && <div style={{ fontSize: 13, color: 'var(--text2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 12px' }}>{msg}</div>}

        {list.length > 0 && <StepChips value={filter} onChange={setFilter} chips={[
          ['all', `All ${list.length}`], ['late', `Over ${LATE_DAYS} days ${late.length}`],
          ['Flipkart', `Flipkart ${plat('Flipkart')}`], ['Amazon', `Amazon ${plat('Amazon')}`], ['Website', `Website ${plat('Website')}`],
        ]} />}

        {shown.map(r => {
          const since = pickupSince(r), d = draft[r.id] || { awb: '', courier: '' }
          const lateRow = isLate(since, now)
          return (
            <div key={r.id} style={{ ...stepCard, borderLeft: lateRow ? '4px solid var(--red)' : stepCard.border as string }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13.5, wordBreak: 'break-all' }}>{r.order_id || 'No order linked'}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 2 }}>
                    {platformOf(r.order_id)} · {r.barcode || 'no box'} · {reasonOf(r)}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
                    {r.approved_at ? `Approved ${new Date(r.approved_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}${r.approved_by ? ` by ${r.approved_by.split('@')[0]}` : ''}` : `Raised ${new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · no approval date`}
                  </div>
                </div>
                <AgePill days={ageDays(since, now)} late={lateRow} />
              </div>

              {closing === r.id ? (
                <div style={{ marginTop: 10, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700 }}>Close this return — why?</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {CLOSE_REASONS.map(x => (
                      <button key={x} onClick={() => setCloseReason(x)} style={{ ...stepBtn(closeReason === x ? 'dark' : 'ghost'), padding: '5px 10px' }}>{x}</button>
                    ))}
                  </div>
                  <input value={closeNote} onChange={e => setCloseNote(e.target.value)} placeholder={closeReason === 'Other' ? 'Write the reason (required)' : 'Note (optional)'} style={stepInput} />
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    <button onClick={() => { setClosing(null); setCloseNote('') }} style={stepBtn('ghost')}>Cancel</button>
                    <button disabled={busy === r.id || (closeReason === 'Other' && !closeNote.trim())} onClick={() => void close(r)} style={stepBtn('red')}>Close return</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                  <input value={d.awb} onChange={e => setDraft(p => ({ ...p, [r.id]: { ...d, awb: e.target.value } }))} placeholder="Pickup ID / reverse AWB"
                    style={{ ...stepInput, flex: '1 1 160px', fontFamily: 'var(--font-mono)' }} />
                  <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                    {['Bluedart', 'Delhivery'].map(c => (
                      <button key={c} onClick={() => setDraft(p => ({ ...p, [r.id]: { ...d, courier: c } }))}
                        style={{ border: 'none', padding: '7px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer', background: d.courier === c ? 'var(--text)' : 'var(--surface)', color: d.courier === c ? '#fff' : 'var(--text2)' }}>{c}</button>
                    ))}
                  </div>
                  <button disabled={busy === r.id || !d.awb.trim() || !d.courier} onClick={() => void save(r)} style={stepBtn(d.awb.trim() && d.courier ? 'accent' : 'off')}>Save</button>
                  <button onClick={() => { setClosing(r.id); setCloseReason(CLOSE_REASONS[0]); setCloseNote('') }} title="Can't be picked up" style={stepBtn('ghost')}><X size={13} /> Close</button>
                </div>
              )}
            </div>
          )
        })}
        {list.length > 0 && !shown.length && <div style={{ ...stepCard, textAlign: 'center', color: 'var(--text3)' }}>Nothing in this filter.</div>}
      </>)}
    </div>
  )
}
