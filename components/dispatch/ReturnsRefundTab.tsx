'use client'
// Returns › 5 · Refund — everything received back (customer returns AND RTOs) that is not
// refunded yet. A return leaves this list only when it's marked refunded, or "No refund"
// is chosen with a reason. The old Returns tab's Daily and Cancelled views live here as chips.
import { useEffect, useMemo, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { logOrderEvent } from '@/lib/orderEvents'
import { RefreshCw, Link2 } from 'lucide-react'
import type { DBOrder } from '@/types'
import ReturnsTab from './ReturnsTab'
import { STEP_COLS, type StepRow, refundList, refundSince, ageDays, isLate, platformOf, reasonOf, isRtoRow, LATE_DAYS } from './returnSteps'
import { StepAlert, StepChips, AgePill, stepCard, stepInput, stepBtn } from './returnStepUI'

const NO_REFUND_REASONS = ['Platform refunded the customer', 'COD — nothing was paid', 'Replacement sent instead', 'Customer kept the product', 'Other']
type Chip = 'customer' | 'rto' | 'cancelled' | 'daily' | 'unlinked'

export default function ReturnsRefundTab({ userEmail, canSeeAmount, onOpenOrder, reloadSignal, onChanged }: {
  userEmail: string; canSeeAmount: boolean; onOpenOrder: (o: DBOrder) => void; reloadSignal: number; onChanged?: () => void
}) {
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<StepRow[] | null>(null)
  const [unlinked, setUnlinked] = useState(0)
  const [unlinkedLate, setUnlinkedLate] = useState(0)
  const [unlinkedOldest, setUnlinkedOldest] = useState<string | null>(null)
  const [chip, setChip] = useState<Chip>('customer')
  const [amount, setAmount] = useState<Record<string, string>>({})
  const [noRef, setNoRef] = useState<string | null>(null)
  const [noRefReason, setNoRefReason] = useState(NO_REFUND_REASONS[0])
  const [noRefNote, setNoRefNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    setNow(Date.now())
    const data = await fetchAllRows<StepRow>((f, t) => supabase.from('returns').select(STEP_COLS).order('created_at').order('id').range(f, t))
    const waiting = refundList(data)
    // Received with no order linked can't be refunded until the order is linked (done in All returns).
    const un = waiting.filter(r => !r.order_id)
    setUnlinked(un.length)
    setUnlinkedLate(un.filter(r => isLate(refundSince(r))).length)
    setUnlinkedOldest(un.length ? refundSince(un[0]) : null)
    setRows(waiting.filter(r => !!r.order_id))
  }, [supabase])
  useEffect(() => { void load() }, [load, reloadSignal])

  const all = rows || []
  const customer = all.filter(r => !isRtoRow(r)), rto = all.filter(r => isRtoRow(r))
  const list = chip === 'rto' ? rto : customer
  const lateAll = all.filter(r => isLate(refundSince(r), now))

  const drop = (id: string) => setRows(p => (p || []).filter(x => x.id !== id))

  const markRefunded = async (r: StepRow) => {
    if (r.sku_mismatch) { setMsg('This return has a SKU mismatch — clear it in All returns before refunding.'); return }
    const typed = amount[r.id]
    const amt = typed != null && typed.trim() !== '' ? Number(typed) : r.refund_amount
    if (typed != null && typed.trim() !== '' && !(amt! >= 0)) { setMsg('Amount must be a number'); return }
    const inv = r.invoice_amount
    const type = amt != null && inv != null ? (amt >= inv ? 'full' : 'partial') : 'full'
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({
      refund_status: 'refunded', refund_type: type, refunded_at: at, ...(amt != null ? { refund_amount: amt } : {}), updated_at: at,
    }).eq('id', r.id).neq('refund_status', 'refunded')
    setBusy(null)
    if (error) { setMsg('Could not save: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', `Refund issued · ${type}`, amt != null ? `₹${amt}` : null)
    drop(r.id); setMsg(`Refunded — ${r.order_id}`); onChanged?.()
  }

  const markNoRefund = async (r: StepRow) => {
    const reason = noRefReason === 'Other' ? noRefNote.trim() : (noRefNote.trim() ? `${noRefReason} — ${noRefNote.trim()}` : noRefReason)
    if (!reason) return
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({
      refund_status: 'not_needed', no_refund_reason: reason, no_refund_by: userEmail || null, no_refund_at: at, updated_at: at,
    }).eq('id', r.id).neq('refund_status', 'refunded')
    setBusy(null)
    if (error) { setMsg('Could not save: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'No refund needed', reason)
    drop(r.id); setNoRef(null); setNoRefNote(''); setNoRefReason(NO_REFUND_REASONS[0])
    setMsg(`Marked no refund — ${r.order_id}`); onChanged?.()
  }

  // Wrong item received (set at inspection): refund is held. Either a claim is raised (no refund),
  // or the hold is lifted so it can be refunded normally.
  const claimRaised = async (r: StepRow) => {
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString(), reason = `Wrong item received — claim raised${r.received_sku ? ` (${r.received_sku.replace(/^Wrong item:\s*/, '')})` : ''}`
    const { error } = await supabase.from('returns').update({ refund_status: 'not_needed', no_refund_reason: reason, no_refund_by: userEmail || null, no_refund_at: at, updated_at: at })
      .eq('id', r.id).neq('refund_status', 'refunded')
    setBusy(null)
    if (error) { setMsg('Could not save: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Wrong item — claim raised, no refund', r.received_sku)
    drop(r.id); setMsg(`Claim raised, no refund — ${r.order_id}`); onChanged?.()
  }
  const refundAnyway = async (r: StepRow) => {
    setBusy(r.id); setMsg(null)
    const at = new Date().toISOString()
    const { error } = await supabase.from('returns').update({ sku_mismatch: false, updated_at: at }).eq('id', r.id)
    setBusy(null)
    if (error) { setMsg('Could not save: ' + error.message); return }
    void logOrderEvent(r.order_id ?? '', 'return', 'Wrong item — refund allowed anyway', `${r.received_sku || ''} · by ${userEmail || 'unknown'}`)
    setRows(p => (p || []).map(x => x.id === r.id ? { ...x, sku_mismatch: false } : x))
    setMsg(`Hold lifted — you can now mark ${r.order_id} refunded`)
  }

  const isList = chip === 'customer' || chip === 'rto'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, maxWidth: 760 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text3)', fontWeight: 600 }}>Returns · step 5</div>
          <div style={{ fontSize: 19, fontWeight: 700 }}>Refund</div>
        </div>
        <button onClick={() => { setRows(null); void load() }} style={stepBtn('ghost')}><RefreshCw size={13} /> Refresh</button>
      </div>

      {rows === null ? <div style={{ ...stepCard, padding: 40, textAlign: 'center', color: 'var(--text3)', maxWidth: 760 }}>Loading…</div> : (<>
        <div style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <StepAlert n={all.length + unlinked} late={lateAll.length + unlinkedLate} oldest={[...all.map(refundSince), ...(unlinkedOldest ? [unlinkedOldest] : [])].sort()[0] ?? null}
            title={n => `${n} received, not refunded`} doneText="Everything received has been refunded" />

          {unlinked > 0 && (
            <button onClick={() => setChip('unlinked')} style={{ display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', background: 'var(--today-bg)', border: '1px solid #fed7aa', color: 'var(--today)', borderRadius: 10, padding: '9px 12px', fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font-sans)' }}>
              <Link2 size={15} /><span><b>{unlinked} received with no order linked</b> — link the order before refunding ›</span>
            </button>
          )}

          {msg && <div style={{ fontSize: 13, color: 'var(--text2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 12px' }}>{msg}</div>}

          <StepChips value={chip} onChange={k => setChip(k as Chip)} chips={[
            ['customer', `Customer returns ${customer.length}`], ['rto', `RTO ${rto.length}`],
            ['cancelled', 'Cancelled orders'], ['daily', 'By day'],
            ...(unlinked > 0 ? [['unlinked', `No order linked ${unlinked}`] as [string, string]] : []),
          ]} />
        </div>

        {isList && (
          <div style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {list.map(r => {
              const since = refundSince(r), lateRow = isLate(since, now)
              return (
                <div key={r.id} style={{ ...stepCard, borderLeft: lateRow ? '4px solid var(--red)' : stepCard.border as string }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13.5, wordBreak: 'break-all' }}>{r.order_id}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 2 }}>{platformOf(r.order_id)} · {r.barcode || 'no box'} · {reasonOf(r)}</div>
                      <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 1 }}>
                        Received {r.warehouse_received_at ? new Date(r.warehouse_received_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}
                        {' · '}{r.inspected_at ? `inspected${r.damage_type ? ` (${r.damage_type})` : ''}` : 'not inspected yet'}
                      </div>
                      {r.sku_mismatch && (
                        <div style={{ marginTop: 5, fontSize: 12, fontWeight: 700, color: 'var(--critical)', background: 'var(--critical-bg)', borderRadius: 6, padding: '3px 8px', display: 'inline-block' }}>
                          {r.received_sku?.startsWith('Wrong item:') ? `${r.received_sku} — raise a claim` : `SKU mismatch${r.received_sku ? ` · received ${r.received_sku}` : ''} — raise a claim`}
                        </div>
                      )}
                    </div>
                    <AgePill days={ageDays(since, now)} late={lateRow} />
                  </div>

                  {r.sku_mismatch ? (
                    <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                      <button disabled={busy === r.id} onClick={() => void claimRaised(r)} style={stepBtn('red')}>Claim raised, no refund</button>
                      <button disabled={busy === r.id} onClick={() => void refundAnyway(r)} style={stepBtn('ghost')}>Refund anyway</button>
                    </div>
                  ) : noRef === r.id ? (
                    <div style={{ marginTop: 10, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700 }}>No refund — why?</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {NO_REFUND_REASONS.map(x => (
                          <button key={x} onClick={() => setNoRefReason(x)} style={{ ...stepBtn(noRefReason === x ? 'dark' : 'ghost'), padding: '5px 10px' }}>{x}</button>
                        ))}
                      </div>
                      <input value={noRefNote} onChange={e => setNoRefNote(e.target.value)} placeholder={noRefReason === 'Other' ? 'Write the reason (required)' : 'Note (optional)'} style={stepInput} />
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button onClick={() => { setNoRef(null); setNoRefNote('') }} style={stepBtn('ghost')}>Cancel</button>
                        <button disabled={busy === r.id || (noRefReason === 'Other' && !noRefNote.trim())} onClick={() => void markNoRefund(r)} style={stepBtn('dark')}>Save — no refund</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                      {canSeeAmount && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: '0 1 170px' }}>
                          <span style={{ color: 'var(--text3)', fontSize: 13 }}>₹</span>
                          <input inputMode="decimal" value={amount[r.id] ?? (r.refund_amount != null ? String(r.refund_amount) : '')}
                            onChange={e => setAmount(p => ({ ...p, [r.id]: e.target.value }))}
                            placeholder={r.invoice_amount != null ? `invoice ${r.invoice_amount}` : 'amount'} style={{ ...stepInput, width: '100%', fontFamily: 'var(--font-mono)' }} />
                        </div>
                      )}
                      <button disabled={busy === r.id} onClick={() => void markRefunded(r)} style={stepBtn('green')}>Mark refunded</button>
                      <button onClick={() => { setNoRef(r.id); setNoRefReason(NO_REFUND_REASONS[0]); setNoRefNote('') }} style={stepBtn('ghost')}>No refund</button>
                    </div>
                  )}
                </div>
              )
            })}
            {!list.length && <div style={{ ...stepCard, textAlign: 'center', color: 'var(--text3)' }}>Nothing waiting here.</div>}
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>Oldest first · red edge = waiting more than {LATE_DAYS} days</div>
          </div>
        )}

        {chip === 'cancelled' && <ReturnsTab view="cancelled" canSeeAmount={canSeeAmount} onOpenOrder={onOpenOrder} reloadSignal={reloadSignal} />}
        {chip === 'daily' && <ReturnsTab view="daily" canSeeAmount={canSeeAmount} onOpenOrder={onOpenOrder} reloadSignal={reloadSignal} />}
        {chip === 'unlinked' && <ReturnsTab view="returns" canSeeAmount={canSeeAmount} onOpenOrder={onOpenOrder} reloadSignal={reloadSignal} />}
      </>)}
    </div>
  )
}
