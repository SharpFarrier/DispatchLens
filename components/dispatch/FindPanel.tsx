'use client'
// Find › the journey panel. Opens from the top search for a frame (HT-), a box (SW-) or a SKU.
// Side panel on desktop, full screen on phone. Read-only for everyone; Void / Dispatched-in-error
// stay owner-only (moved here from the old Lifecycle tab), as do Unlink frame / Undo stock-in
// (17 Dec 2026: fixes for a wrong Pack & Map link or a wrong stock-in; DB functions, reason required).
import { useEffect, useMemo, useState, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { fetchAllRows } from './fetchAll'
import { X, ChevronLeft, Copy, MoreHorizontal } from 'lucide-react'
import { buildJourney, statusOf, type JPiece, type JBox, type JRet, type JEvent, type JOrder, type Journey, type Tone } from './findJourney'
import { voidBox, unVoidBox, markDispatchedInError } from './boxAdmin'

export type FindTarget = { kind: 'frame' | 'box' | 'sku'; key: string }

const PIECE_COLS = 'id,barcode,shape,size,colour,mattress,status,created_at,picked_at,packed_at,error_at,error_reason,cycle,returned_at,scrapped_at'
const BOX_COLS = 'id,barcode,sku,status,piece_id,prev_status,created_at,packed_at,stocked_at,picked_at,picked_courier,dispatched_at,returned_at,rto_at,error_at,error_reason,voided_at,void_reason,column_code'
const RET_COLS = 'id,order_id,barcode,return_type,source,damage_type,warehouse_received_at,inspected_at,repaired_at,recoated_at,repacked_at,repacked_barcode,closed_untracked_at,created_at,refunded_at,refund_status,received_sku'

const TONE: Record<Tone, { c: string; bg: string; dot: string }> = {
  green: { c: 'var(--dispatched)', bg: 'var(--dispatched-bg)', dot: 'var(--green)' },
  accent: { c: 'var(--accent)', bg: 'var(--accent-bg)', dot: 'var(--accent)' },
  amber: { c: 'var(--today)', bg: 'var(--today-bg)', dot: 'var(--amber)' },
  red: { c: 'var(--critical)', bg: 'var(--critical-bg)', dot: 'var(--red)' },
  grey: { c: 'var(--text2)', bg: 'var(--bg2)', dot: 'var(--text3)' },
}
const fmt = (t: string) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

interface SkuView { sku: string; descr: string | null; live: { barcode: string; status: string; column_code: string | null }[]; dispatched: number }

export default function FindPanel({ target, isOwner, userId, isMobile, onClose, onOpenOrder, onFind }: {
  target: FindTarget; isOwner: boolean; userId: string; isMobile: boolean
  onClose: () => void; onOpenOrder: (orderId: string) => void; onFind: (t: FindTarget) => void
}) {
  const supabase = useMemo(() => createClient(), [])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [piece, setPiece] = useState<JPiece | null>(null)
  const [journey, setJourney] = useState<Journey | null>(null)
  const [boxes, setBoxes] = useState<JBox[]>([])
  const [skuView, setSkuView] = useState<SkuView | null>(null)
  const [adminOpen, setAdminOpen] = useState(false)
  const [adminKind, setAdminKind] = useState<'void' | 'error' | 'unpack' | 'unstock' | null>(null)
  const [boxEvents, setBoxEvents] = useState<{ id: string; barcode: string; reason: string | null; created_at: string }[]>([])
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true); setNotFound(false); setJourney(null); setSkuView(null); setPiece(null); setBoxes([]); setBoxEvents([])
    const key = target.key.trim()
    if (target.kind === 'sku') {
      const [{ data: meta }, live, { count }] = await Promise.all([
        supabase.from('packed_skus').select('sku, descr').eq('sku', key).maybeSingle(),
        fetchAllRows<{ barcode: string; status: string; column_code: string | null }>((f, t) => supabase.from('packed_units').select('barcode,status,column_code').eq('sku', key).in('status', ['packed', 'stocked', 'picked', 'fba']).order('barcode').range(f, t)),
        supabase.from('packed_units').select('id', { count: 'exact', head: true }).eq('sku', key).eq('status', 'dispatched'),
      ])
      setSkuView({ sku: key, descr: (meta as { descr: string | null } | null)?.descr ?? null, live, dispatched: count || 0 })
      setLoading(false); return
    }
    let p: JPiece | null = null
    let first: JBox | null = null
    if (target.kind === 'frame') {
      const { data } = await supabase.from('pieces').select(PIECE_COLS).eq('barcode', key).maybeSingle()
      p = (data as JPiece) || null
    } else {
      const { data } = await supabase.from('packed_units').select(BOX_COLS).eq('barcode', key).maybeSingle()
      first = (data as JBox) || null
      if (first?.piece_id) { const { data: pd } = await supabase.from('pieces').select(PIECE_COLS).eq('id', first.piece_id).maybeSingle(); p = (pd as JPiece) || null }
    }
    if (!p && !first) { setNotFound(true); setLoading(false); return }
    const bx: JBox[] = p ? (((await supabase.from('packed_units').select(BOX_COLS).eq('piece_id', p.id)).data as JBox[]) || []) : []
    if (first && !bx.some(b => b.id === first!.id)) bx.push(first)
    const codes = bx.map(b => b.barcode)
    const [byPiece, byBox, ev, ord, bev] = await Promise.all([
      p ? supabase.from('returns').select(RET_COLS).eq('piece_id', p.id) : Promise.resolve({ data: [] }),
      codes.length ? supabase.from('returns').select(RET_COLS).in('barcode', codes) : Promise.resolve({ data: [] }),
      p ? supabase.from('piece_events').select('id,cycle,event,note,actor,created_at').eq('piece_id', p.id) : Promise.resolve({ data: [] }),
      codes.length ? supabase.from('dispatch_orders').select('order_id,customer_name,tracking_number,scanned_barcode,dispatched_at').in('scanned_barcode', codes) : Promise.resolve({ data: [] }),
      bx.length ? supabase.from('packed_unit_events').select('id,barcode,reason,created_at').in('packed_unit_id', bx.map(b => b.id)).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    ])
    setBoxEvents(((bev.data as { id: string; barcode: string; reason: string | null; created_at: string }[]) || []))
    const seen = new Set<string>()
    const rets = [...((byPiece.data as JRet[]) || []), ...((byBox.data as JRet[]) || [])].filter(r => !seen.has(r.id) && !!seen.add(r.id))
    setPiece(p); setBoxes(bx)
    setJourney(buildJourney({ piece: p, boxes: bx, returns: rets, events: (ev.data as JEvent[]) || [], orders: (ord.data as JOrder[]) || [] }))
    setLoading(false)
  }, [supabase, target])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const box = journey?.boxNow || null
  // The packed frame this panel is about (searched directly, or linked to the searched box).
  const packedFrame = piece?.status === 'packed' ? piece : null
  const canUnpack = !!packedFrame && (!box || box.status === 'packed' || box.status === 'stocked')
  const canUnstock = box?.status === 'stocked'
  const runRpc = async (fn: 'unpack_frame' | 'undo_stock_in', args: Record<string, string>) => {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) throw new Error(error.message)
    const r = (data || {}) as { ok: boolean; error?: string; frame?: string; box?: string | null; row?: string | null }
    if (!r.ok) throw new Error(r.error || 'Not done')
    return fn === 'unpack_frame'
      ? `${r.frame} unlinked${r.box ? ` from ${r.box}` : ''} · frame is back to coated, map it to the right box in Pack & Map`
      : `${r.box} back to packed${r.row ? ` (was in row ${r.row})` : ''} · it can be linked or stocked in again`
  }
  const runAdmin = async () => {
    if (!adminKind) return
    if (adminKind !== 'unpack' && !box) return
    setBusy(true); setMsg(null)
    try {
      const m = adminKind === 'unpack' ? await runRpc('unpack_frame', { p_frame_id: packedFrame!.id, p_reason: reason })
        : adminKind === 'unstock' ? await runRpc('undo_stock_in', { p_box_id: box!.id, p_reason: reason })
        : adminKind === 'void' ? await voidBox(supabase, box!, reason, userId) : await markDispatchedInError(supabase, box!, reason, userId)
      setMsg(m); setAdminKind(null); setReason(''); await load()
    } catch (e) { setMsg((e as Error).message) }
    setBusy(false)
  }
  const restore = async () => {
    if (!box) return
    setBusy(true); setMsg(null)
    try { setMsg(await unVoidBox(supabase, box, userId)); await load() } catch (e) { setMsg((e as Error).message) }
    setBusy(false)
  }

  const title = target.kind === 'sku' ? target.key : piece?.barcode || box?.barcode || target.key
  const status = journey?.status || (box ? statusOf(null, box) : null)
  const shell: React.CSSProperties = isMobile
    ? { position: 'fixed', inset: 0, zIndex: 320, background: 'var(--bg)', display: 'flex', flexDirection: 'column' }
    : { position: 'fixed', top: 0, right: 0, bottom: 0, width: 460, zIndex: 320, background: 'var(--surface)', borderLeft: '1px solid var(--border)', boxShadow: '-12px 0 32px rgba(0,0,0,.10)', display: 'flex', flexDirection: 'column' }
  const fact = (label: string, value: React.ReactNode) => (
    <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: '7px 10px', minWidth: 0 }}>
      <div style={{ fontSize: 11, color: 'var(--text3)' }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
    </div>
  )

  return (
    <>
      {!isMobile && <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 319, background: 'rgba(0,0,0,.08)' }} />}
      <div role="dialog" aria-label={`Find ${title}`} style={shell}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: isMobile ? 'calc(env(safe-area-inset-top, 0px) + 10px) 12px 10px' : '14px 16px 10px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
          {isMobile && <button onClick={onClose} aria-label="Back" style={{ background: 'none', border: 'none', padding: 4, cursor: 'pointer', color: 'var(--text2)' }}><ChevronLeft size={22} /></button>}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', letterSpacing: '.06em' }}>{target.kind === 'sku' ? 'SKU' : piece ? 'FRAME' : 'BOX'}</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</div>
          </div>
          {status && <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 10px', borderRadius: 12, color: TONE[status.tone].c, background: TONE[status.tone].bg, whiteSpace: 'nowrap' }}>{status.label}</span>}
          <button onClick={() => { void navigator.clipboard?.writeText(title) }} title="Copy" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><Copy size={15} /></button>
          {!isMobile && <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><X size={18} /></button>}
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 16px 24px' }}>
          {loading && <div style={{ color: 'var(--text3)', padding: 30, textAlign: 'center' }}>Loading…</div>}
          {!loading && notFound && <div style={{ color: 'var(--text3)', padding: 30, textAlign: 'center' }}>Nothing found for {target.key}</div>}
          {msg && <div style={{ fontSize: 13, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 9, padding: '8px 11px', marginBottom: 10 }}>{msg}</div>}

          {/* SKU view (was Units) */}
          {!loading && skuView && (() => {
            const by = (s: string) => skuView.live.filter(u => u.status === s)
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {skuView.descr && <div style={{ fontSize: 14, fontWeight: 600 }}>{skuView.descr}</div>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                  {fact('In stock', <span style={{ color: 'var(--dispatched)' }}>{by('stocked').length}</span>)}
                  {fact('Packed', <span style={{ color: 'var(--accent)' }}>{by('packed').length}</span>)}
                  {fact('Picked', by('picked').length)}
                  {fact('Dispatched', skuView.dispatched.toLocaleString('en-IN'))}
                </div>
                {(['stocked', 'packed', 'picked', 'fba'] as const).filter(s => by(s).length).map(s => (
                  <div key={s}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>{{ stocked: 'In stock', packed: 'Packed', picked: 'Picked', fba: 'At FBA' }[s]} · {by(s).length}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {by(s).map(u => (
                        <button key={u.barcode} onClick={() => onFind({ kind: 'box', key: u.barcode })} style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 6, padding: '3px 7px', cursor: 'pointer', color: 'var(--text)' }}>
                          {u.barcode}{u.column_code ? <span style={{ color: 'var(--text3)' }}> · {u.column_code}</span> : null}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          })()}

          {/* Frame / box journey (was Lifecycle) */}
          {!loading && journey && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {piece && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[piece.shape, piece.size, piece.colour, piece.mattress].filter(Boolean).map(x => <span key={x as string} style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 12, padding: '2px 9px' }}>{x}</span>)}
              </div>}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {fact('Box now', box ? <button onClick={() => box.barcode !== title && onFind({ kind: 'box', key: box.barcode })} style={{ all: 'unset', cursor: 'pointer', fontFamily: 'var(--font-mono)' }}>{box.barcode}</button> : '—')}
                {fact('Cycle', journey.cycleNow > 1 ? `${journey.cycleNow} (came back ${journey.cycleNow - 1}×)` : '1')}
                {fact('Last order', journey.lastOrder ? <button onClick={() => onOpenOrder(journey.lastOrder!.order_id)} style={{ all: 'unset', cursor: 'pointer', fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>{journey.lastOrder.order_id}</button> : '—')}
                {fact('Where', box?.status === 'stocked' ? (box.column_code ? `Row ${box.column_code}` : 'In stock, no row') : box?.sku || '—')}
              </div>
              {!piece && box && <div style={{ fontSize: 12, color: 'var(--text3)' }}>No frame linked to this box{boxes.length ? '' : ''}.</div>}

              {journey.cycles.map(c => (
                <div key={c.n}>
                  {journey.cycles.length > 1 && <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 8 }}>Cycle {c.n}</div>}
                  <div style={{ position: 'relative', paddingLeft: 22 }}>
                    <div style={{ position: 'absolute', left: 7, top: 6, bottom: 6, width: 2, background: 'var(--border)' }} />
                    {c.steps.map((s, i) => (
                      <div key={i} style={{ position: 'relative', paddingBottom: 11 }}>
                        <span style={{ position: 'absolute', left: -19, top: 4, width: 10, height: 10, borderRadius: '50%', background: TONE[s.tone].dot, border: '2px solid var(--surface)', boxShadow: '0 0 0 1px var(--border)' }} />
                        <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                          {s.orderId ? <button onClick={() => onOpenOrder(s.orderId!)} style={{ all: 'unset', cursor: 'pointer' }}>{s.title} <span style={{ color: 'var(--accent)', fontSize: 12 }}>›</span></button> : s.title}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text2)' }}>{fmt(s.at)}{s.sub ? ` · ${s.sub}` : ''}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              {boxEvents.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Box history · {boxEvents.length}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {boxEvents.map(e => (
                      <div key={e.id} style={{ fontSize: 12.5, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px' }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{e.barcode}</span> · {e.reason || '—'}
                        <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>{fmt(e.created_at)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Owner-only admin actions on the current box / packed frame */}
              {isOwner && (box || packedFrame) && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  {!adminOpen ? (
                    <button onClick={() => setAdminOpen(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 11px', fontSize: 12.5, fontWeight: 600, color: 'var(--text2)', cursor: 'pointer' }}><MoreHorizontal size={14} /> Admin ({box?.barcode || packedFrame?.barcode})</button>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {canUnpack && <button onClick={() => setAdminKind('unpack')} style={adminBtn(adminKind === 'unpack')}>Unlink frame</button>}
                        {canUnstock && <button onClick={() => setAdminKind('unstock')} style={adminBtn(adminKind === 'unstock')}>Undo stock-in</button>}
                        {!box ? null : box.status === 'void'
                          ? <button disabled={busy} onClick={() => void restore()} style={adminBtn(false)}>Restore (un-void)</button>
                          : <>
                              {box.status !== 'dispatched' && box.status !== 'dispatched_in_error' && <button onClick={() => setAdminKind('void')} style={adminBtn(adminKind === 'void')}>Void box</button>}
                              {box.status !== 'dispatched_in_error' && <button onClick={() => setAdminKind('error')} style={adminBtn(adminKind === 'error')}>Dispatched in error</button>}
                            </>}
                        <button onClick={() => { setAdminOpen(false); setAdminKind(null); setReason('') }} style={adminBtn(false)}>Close</button>
                      </div>
                      {adminKind && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input value={reason} onChange={e => setReason(e.target.value)} placeholder={adminKind === 'unpack' ? 'What went wrong? (e.g. linked to the wrong box)' : adminKind === 'unstock' ? 'Why undo the stock-in?' : adminKind === 'void' ? 'Why void this box?' : 'Why was it dispatched in error? (order goes back to Plan)'}
                            style={{ flex: 1, minWidth: 0, border: '1px solid var(--border)', borderRadius: 8, padding: '7px 10px', fontSize: 13 }} />
                          <button disabled={busy || !reason.trim()} onClick={() => void runAdmin()} style={{ ...adminBtn(true), background: 'var(--red)', color: '#fff', borderColor: 'var(--red)' }}>Confirm</button>
                        </div>
                      )}
                      {adminKind === 'unpack' && packedFrame && <div style={{ fontSize: 12, color: 'var(--text2)' }}>{packedFrame.barcode} goes back to coated{box ? ` and ${box.barcode} loses its frame (it stays ${box.status})` : ''}. Saved in both histories with your name.</div>}
                      {adminKind === 'unstock' && box && <div style={{ fontSize: 12, color: 'var(--text2)' }}>{box.barcode} goes back to packed{box.column_code ? ` and leaves row ${box.column_code}` : ''}. Then it can be linked in Pack & Map or stocked in again.</div>}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function adminBtn(on: boolean): React.CSSProperties {
  return { border: `1px solid ${on ? 'var(--text)' : 'var(--border)'}`, background: on ? 'var(--text)' : 'var(--surface)', color: on ? '#fff' : 'var(--text2)', borderRadius: 8, padding: '6px 11px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }
}
