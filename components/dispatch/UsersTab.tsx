'use client'
import { useState, useEffect } from 'react'
import { UserAccess } from '@/types'
import { CheckCircle, Clock, XCircle, RefreshCw, Ban, Monitor } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'

const DISPATCH_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_import',   label: 'Import',   desc: 'Paste & import planning data' },
  { key: 'can_plan',     label: 'Plan',     desc: 'Mark dispatch/hold/unfulfillable' },
  { key: 'can_review',   label: 'Review',   desc: 'Assign target dates, cancel orders' },
  { key: 'can_allorders', label: 'All Orders', desc: 'All orders view (every status + platform)' },
  { key: 'can_calllens', label: 'CallLens', desc: 'Call center: confirm & delay queues (also opens Returns › 1 Calls)' },
  { key: 'can_users',    label: 'Users',    desc: 'Manage user access (admin only)' },
  { key: 'can_owner', label: 'Owner Overview', desc: 'Owner overview dashboard (/overview)' },
]

// Make section — same permission keys as before, grouped under the section they now open.
const MAKE_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_wh_stock',          label: 'Frames received', desc: 'Make: frames received from suppliers (inward register)' },
  { key: 'can_wh_coating_orders', label: 'Coating orders',  desc: 'Make: coating order board (trolley orders & balance)' },
  { key: 'can_wh_coating',        label: 'Coating',         desc: 'Make: powder coating' },
  { key: 'can_wh_picking',        label: 'Pack schedule',   desc: 'Make: pack schedule (frame picking)' },
  { key: 'can_wh_barcodes',       label: 'Frame barcodes',  desc: 'Make: frame barcode registry' },
]

const WAREHOUSE_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_wh_pack_units',    label: 'Pack·Units', desc: 'Packing: unit lookup' },
  { key: 'can_wh_pack_lifecycle',label: 'Pack·Lifecycle', desc: 'Packing: piece lifecycle' },
]

// Dispatch section — same permission keys as before, grouped under the section they now open.
const SHIP_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_picklist',      label: 'Picklist',       desc: 'Dispatch: picklist, mark SKU unfulfillable' },
  { key: 'can_wh_pack_pick',  label: 'Pick from rows', desc: 'Dispatch: pick boxes from rows' },
  { key: 'can_wh_pack_fba',   label: 'FBA',            desc: 'Dispatch: FBA shipments' },
  { key: 'can_dispatched',    label: 'Dispatched',     desc: 'Dispatch: dispatched orders, sync tracking (also opens Orders › Private)' },
  { key: 'can_eod',           label: 'End of day',     desc: 'Dispatch: upload Shypassist, confirm dispatch' },
  { key: 'can_eod_reconcile', label: 'EOD·Reconcile',  desc: 'Dispatch: return leftover picked pieces to stock' },
]

// Money & reports section — same permission keys as before.
const MONEY_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_recon',    label: 'Recon',         desc: 'Money: settlement reconciliation & payments' },
  { key: 'can_otdr',     label: 'OTDR',          desc: 'Money: delivery performance / OTDR forecast' },
  { key: 'can_handling', label: 'Handling time', desc: 'Money: handling-time tracker' },
  { key: 'can_delays',   label: 'Delays',        desc: 'Money: delayed-order escalation tracker' },
  { key: 'can_reports',  label: 'Reports',       desc: 'Money: export reports / approvals' },
]

// Returns section — same permission keys as before, grouped under the section they now open.
const RETURNS_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_returns',           label: 'Pickup·Refund', desc: 'Returns: 2 Pickup and 5 Refund steps (+ All returns table in Track returns)' },
  { key: 'can_returns_test',      label: 'Track returns', desc: 'Returns: overview, work by step & track a return' },
  { key: 'can_wh_pack_rto',       label: 'Receive',      desc: 'Returns: 3 Receive at warehouse (was RTO)' },
  { key: 'can_wh_pack_treatment', label: 'Inspect·Repair', desc: 'Returns: 4 Inspect & repair (was RTO Treatment)' },
]

// Pack section — same permission keys as before (Batches stays admin-only via Users).
const PACK_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_wh_pack_generate', label: 'Box labels', desc: 'Pack: generate and print box (SW) labels' },
  { key: 'can_wh_pack_map',      label: 'Pack & Map', desc: 'Pack: link a frame to its box' },
]

// Store section — the same permission keys as before the move (no data change), just grouped
// under the section they now open. A person sees the Store section if any of these is on.
const STORE_TOGGLES: { key: keyof UserAccess; label: string; desc: string }[] = [
  { key: 'can_wh_pack_scan',      label: 'Scan to stock', desc: 'Store: scan packed boxes into stock' },
  { key: 'can_wh_pack_stockin',   label: 'Put in a row',  desc: 'Store: put boxes into a row (K-01 …)' },
  { key: 'can_wh_pack_columns',   label: 'Rows',          desc: 'Store: see rows and print row labels' },
  { key: 'can_wh_manage_columns', label: 'Rows·Edit',     desc: 'Store: add/remove rows, set max, change SKU, audit' },
  { key: 'can_wh_pack_inventory', label: 'Stock·Boxes',   desc: 'Store › Stock: boxes by SKU (packed, in stock, FBA)' },
  { key: 'can_wh_inventory',      label: 'Stock·Frames',  desc: 'Store › Stock: frames by size (raw, coated). Also opens Settings › Products' },
]

// All access keys, for save payloads.
const ALL_ACCESS_KEYS: (keyof UserAccess)[] = [...DISPATCH_TOGGLES, ...SHIP_TOGGLES, ...RETURNS_TOGGLES, ...MONEY_TOGGLES, ...MAKE_TOGGLES, ...PACK_TOGGLES, ...WAREHOUSE_TOGGLES, ...STORE_TOGGLES].map(t => t.key)

// Role presets — one-click sets of permissions. Applying one flips the listed keys
// ON and everything else OFF; the admin can still fine-tune afterward before saving.
const ROLE_PRESETS: { label: string; desc: string; keys: (keyof UserAccess)[] }[] = [
  { label: 'Dispatch Manager', desc: 'Full dispatch pipeline + dispatched view',
    keys: ['can_import', 'can_plan', 'can_review', 'can_picklist', 'can_eod', 'can_dispatched'] },
  { label: 'Returns Manager', desc: 'Returns tracker + dispatched view',
    keys: ['can_returns', 'can_dispatched'] },
  { label: 'Caller', desc: 'CallLens queues + all-orders view',
    keys: ['can_calllens', 'can_allorders'] },
  { label: 'Warehouse Operator', desc: 'Make section (frames received, coating, pack schedule, barcodes) + stock frames view',
    keys: ['can_wh_stock', 'can_wh_coating', 'can_wh_picking', 'can_wh_inventory', 'can_wh_barcodes'] },
  { label: 'Packing Operator', desc: 'All packing sub-tabs',
    keys: ['can_wh_pack_generate', 'can_wh_pack_scan', 'can_wh_pack_stockin', 'can_wh_pack_pick', 'can_wh_pack_columns', 'can_wh_pack_fba', 'can_wh_pack_inventory', 'can_wh_pack_rto', 'can_wh_pack_treatment', 'can_wh_pack_units', 'can_wh_pack_lifecycle', 'can_wh_pack_map'] },
  { label: 'Store Operator', desc: 'Scan to stock, put in a row, rows, stock (boxes)',
    keys: ['can_wh_pack_scan', 'can_wh_pack_stockin', 'can_wh_pack_columns', 'can_wh_pack_inventory'] },
  { label: 'Full Warehouse', desc: 'Every warehouse + packing permission',
    keys: ['can_wh_stock', 'can_wh_coating', 'can_wh_picking', 'can_wh_inventory', 'can_wh_barcodes', 'can_wh_pack_generate', 'can_wh_pack_scan', 'can_wh_pack_stockin', 'can_wh_pack_pick', 'can_wh_pack_columns', 'can_wh_pack_fba', 'can_wh_pack_inventory', 'can_wh_pack_rto', 'can_wh_pack_treatment', 'can_wh_pack_units', 'can_wh_pack_lifecycle', 'can_wh_pack_map'] },
]

interface DeviceRow { device_id: string; code: string | null; label: string | null; status: string; requested_by: string | null; user_agent: string | null; approved_at: string | null; requested_at: string; last_seen_at: string | null }

function DevicesPanel({ ownerEmail }: { ownerEmail: string }) {
  const supabase = createClient()
  const [devices, setDevices] = useState<DeviceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [labelEdits, setLabelEdits] = useState<Record<string, string>>({})

  const load = async () => {
    setLoading(true)
    const { data } = await supabase.from('approved_devices').select('*').order('requested_at', { ascending: false })
    setDevices((data || []) as DeviceRow[]); setLoading(false)
  }
  useEffect(() => { void load() }, [])

  const setStatus = async (device_id: string, status: string) => {
    const label = labelEdits[device_id]
    await supabase.from('approved_devices').update({
      status,
      ...(status === 'approved' ? { approved_by: ownerEmail, approved_at: new Date().toISOString(), ...(label ? { label } : {}) } : {}),
    }).eq('device_id', device_id)
    await load()
  }

  const fmt = (d: string | null) => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
  const shortUA = (ua: string | null) => {
    if (!ua) return 'unknown'
    const b = /Edg/.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /Firefox/.test(ua) ? 'Firefox' : 'browser'
    const o = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : ''
    return o ? `${b}/${o}` : b
  }

  const pending = devices.filter(d => d.status === 'pending')
  const approved = devices.filter(d => d.status === 'approved')

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}><Monitor size={16} /> Devices</h2>
        <button onClick={load} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text2)', cursor: 'pointer', padding: '4px 9px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}><RefreshCw size={12} /> Refresh</button>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)' }}>Only approved devices can use the app (owner always allowed).</span>
      </div>

      {loading ? (
        <div style={{ padding: 20, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading devices…</div>
      ) : (
        <>
          {pending.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' as const }}>
              <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'var(--today-bg)', display: 'flex', alignItems: 'center', gap: 7 }}>
                <Clock size={14} style={{ color: 'var(--today)' }} /><span style={{ fontSize: 13, fontWeight: 700, color: 'var(--today)' }}>Pending approval ({pending.length})</span>
              </div>
              {pending.map((d, i) => (
                <div key={d.device_id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', borderBottom: i < pending.length - 1 ? '1px solid var(--border)' : 'none', flexWrap: 'wrap' as const }}>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <input value={labelEdits[d.device_id] ?? d.label ?? ''} onChange={e => setLabelEdits(p => ({ ...p, [d.device_id]: e.target.value }))} placeholder="Name this device (e.g. Warehouse PC 3)"
                      style={{ width: '100%', maxWidth: 220, padding: '6px 9px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13 }} />
                    <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4, fontFamily: 'var(--font-mono)' }}>{d.code || '—'} · {shortUA(d.user_agent)} · {d.requested_by || ''} · {fmt(d.requested_at)}</div>
                  </div>
                  <button onClick={() => setStatus(d.device_id, 'approved')} style={{ padding: '6px 12px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' as const }}><CheckCircle size={13} /> Approve</button>
                  <button onClick={() => setStatus(d.device_id, 'denied')} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--critical)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' as const }}>Deny</button>
                </div>
              ))}
            </div>
          )}

          <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' as const }}>
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}><CheckCircle size={14} style={{ color: 'var(--dispatched)' }} /> Approved devices</span>
              <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{approved.length}</span>
            </div>
            {approved.length === 0 ? (
              <div style={{ padding: 18, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>No approved devices yet.</div>
            ) : approved.map((d, i) => (
              <div key={d.device_id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 14px', borderBottom: i < approved.length - 1 ? '1px solid var(--border)' : 'none' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{d.label || 'Unnamed device'}</div>
                  <div style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{shortUA(d.user_agent)} · approved {fmt(d.approved_at)} · last seen {fmt(d.last_seen_at)}</div>
                </div>
                <button onClick={() => setStatus(d.device_id, 'revoked')} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--critical)', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' as const }}><Ban size={13} /> Revoke</button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export default function UsersTab({ ownerEmail }: { ownerEmail: string }) {
  const [users, setUsers] = useState<UserAccess[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  // local edits before save
  const [edits, setEdits] = useState<Record<string, Partial<UserAccess>>>({})

  const load = async () => {
    setLoading(true)
    const res = await fetch('/api/access/all')
    const data = await res.json()
    setUsers(data)
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  const getEdit = (user: UserAccess) => ({ ...user, ...(edits[user.email] || {}) })

  const toggleField = (email: string, field: keyof UserAccess) => {
    setEdits(prev => {
      const current = { ...(prev[email] || {}) }
      const user = users.find(u => u.email === email)!
      const currentVal = field in current ? current[field] : user[field]
      return { ...prev, [email]: { ...current, [field]: !currentVal } }
    })
  }

  // Apply a role preset: set the preset's keys ON, all other access keys OFF, as a local edit.
  const applyPreset = (email: string, keys: (keyof UserAccess)[]) => {
    setEdits(prev => {
      const next: Partial<UserAccess> = {}
      for (const k of ALL_ACCESS_KEYS) (next as Record<string, boolean>)[k] = keys.includes(k)
      return { ...prev, [email]: { ...(prev[email] || {}), ...next } }
    })
  }

  const saveUser = async (user: UserAccess) => {
    const edit = edits[user.email] || {}
    const merged = { ...user, ...edit }
    setSaving(user.email)
    const payload: Record<string, unknown> = { email: user.email, status: 'approved' }
    for (const key of ALL_ACCESS_KEYS) payload[key] = merged[key] ?? false
    const res = await fetch('/api/access', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res.ok) {
      const updated = await res.json()
      setUsers(prev => prev.map(u => u.email === user.email ? updated : u))
      setEdits(prev => { const n = { ...prev }; delete n[user.email]; return n })
    }
    setSaving(null)
  }

  const rejectUser = async (email: string) => {
    setSaving(email)
    const payload: Record<string, unknown> = { email, status: 'rejected' }
    for (const key of ALL_ACCESS_KEYS) payload[key] = false
    const res = await fetch('/api/access', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res.ok) {
      const updated = await res.json()
      setUsers(prev => prev.map(u => u.email === email ? updated : u))
    }
    setSaving(null)
  }

  const pending = users.filter(u => u.status === 'pending')
  const approved = users.filter(u => u.status === 'approved' && u.email !== ownerEmail)
  const rejected = users.filter(u => u.status === 'rejected')
  const owner = users.find(u => u.email === ownerEmail)

  const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }

  const UserCard = ({ user, showSave = true }: { user: UserAccess; showSave?: boolean }) => {
    const e = getEdit(user)
    const hasEdits = !!edits[user.email]
    const isOwnerRow = user.email === ownerEmail
    const isSaving = saving === user.email

    return (
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column' as const, gap: 16 }}>
        {/* User info */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>{user.email}</div>
            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
              Requested {new Date(user.requested_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {user.status === 'pending' && <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#d97706', background: '#fef3c7', padding: '3px 10px', borderRadius: 20, border: '1px solid #fde68a' }}><Clock size={11} /> Pending</span>}
            {user.status === 'approved' && <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', padding: '3px 10px', borderRadius: 20, border: '1px solid #bbf7d0' }}><CheckCircle size={11} /> Approved</span>}
            {user.status === 'rejected' && <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--critical)', background: 'var(--critical-bg)', padding: '3px 10px', borderRadius: 20, border: '1px solid #fecaca' }}><XCircle size={11} /> Rejected</span>}
          </div>
        </div>

        {/* Toggles — grouped: Dispatch then Warehouse */}
        {(() => {
          const renderToggle = ({ key, label, desc }: { key: keyof UserAccess; label: string; desc: string }) => {
            const isOn = e[key] as boolean
            const isDisabled = isOwnerRow
            return (
              <div key={key} title={desc} style={{ display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 6 }}>
                <button
                  onClick={() => !isDisabled && toggleField(user.email, key)}
                  disabled={isDisabled}
                  style={{
                    width: 44, height: 24, borderRadius: 12, border: 'none',
                    background: isOn ? 'var(--dispatched)' : 'var(--border2)',
                    cursor: isDisabled ? 'default' : 'pointer',
                    position: 'relative' as const, transition: 'background 0.2s',
                    flexShrink: 0,
                  }}
                >
                  <div style={{
                    width: 18, height: 18, borderRadius: '50%', background: '#fff',
                    position: 'absolute' as const, top: 3,
                    left: isOn ? 23 : 3,
                    transition: 'left 0.2s',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }} />
                </button>
                <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: isOn ? 'var(--text)' : 'var(--text3)', fontWeight: isOn ? 500 : 400, textAlign: 'center' as const }}>{label}</span>
              </div>
            )
          }
          return (
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
              {/* Role presets — one click sets a sensible toggle set, still editable before save */}
              {!isOwnerRow && (
                <div>
                  <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>QUICK ROLE</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const }}>
                    {ROLE_PRESETS.map(p => (
                      <button key={p.label} title={p.desc} onClick={() => applyPreset(user.email, p.keys)}
                        style={{ fontSize: 11, fontWeight: 600, fontFamily: 'var(--font-sans)', color: 'var(--accent)', background: 'var(--accent-bg)', border: '1px solid var(--accent)', borderRadius: 20, padding: '4px 12px', cursor: 'pointer', whiteSpace: 'nowrap' as const }}>
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>ORDERS</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 8 }}>
                  {DISPATCH_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>MAKE</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8 }}>
                  {MAKE_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>PACK</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8 }}>
                  {PACK_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>WAREHOUSE · PACKING</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8 }}>
                  {WAREHOUSE_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>DISPATCH</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
                  {SHIP_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>RETURNS</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
                  {RETURNS_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>MONEY &amp; REPORTS</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
                  {MONEY_TOGGLES.map(renderToggle)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--text3)', letterSpacing: '0.05em', marginBottom: 8 }}>STORE</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8 }}>
                  {STORE_TOGGLES.map(renderToggle)}
                </div>
              </div>
            </div>
          )
        })()}

        {/* Actions */}
        {showSave && !isOwnerRow && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={() => saveUser(user)}
              disabled={isSaving}
              style={{
                padding: '7px 18px', borderRadius: 7, border: 'none',
                background: hasEdits ? 'var(--accent)' : 'var(--dispatched)',
                color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                opacity: isSaving ? 0.7 : 1,
              }}
            >
              {isSaving ? 'Saving…' : user.status === 'pending' ? 'Approve & Save' : 'Save Changes'}
            </button>
            {user.status !== 'rejected' && (
              <button
                onClick={() => rejectUser(user.email)}
                disabled={isSaving}
                style={{ padding: '7px 14px', borderRadius: 7, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 13, cursor: 'pointer', fontWeight: 500 }}
              >
                Reject
              </button>
            )}
            {user.status === 'rejected' && (
              <button onClick={() => saveUser(user)} disabled={isSaving} style={{ padding: '7px 14px', borderRadius: 7, border: '1px solid #bbf7d0', background: 'var(--dispatched-bg)', color: 'var(--dispatched)', fontSize: 13, cursor: 'pointer', fontWeight: 500 }}>
                Re-approve
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 28 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <h1 style={{ fontSize: 18, fontWeight: 600 }}>Users</h1>
        <button onClick={load} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text2)', cursor: 'pointer', padding: '5px 10px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      <DevicesPanel ownerEmail={ownerEmail} />

      {loading ? (
        <div style={{ color: 'var(--text3)', padding: 40, textAlign: 'center' as const }}>Loading users…</div>
      ) : (
        <>
          {/* Pending */}
          {pending.length > 0 && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <h2 style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: '#d97706' }}>PENDING APPROVAL</h2>
                <span style={{ fontSize: 12, background: '#fef3c7', color: '#d97706', border: '1px solid #fde68a', borderRadius: 20, padding: '1px 8px' }}>{pending.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
                {pending.map(u => <UserCard key={u.email} user={u} />)}
              </div>
            </section>
          )}

          {/* Approved */}
          {approved.length > 0 && (
            <section>
              <h2 style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--dispatched)', marginBottom: 12 }}>APPROVED</h2>
              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
                {approved.map(u => <UserCard key={u.email} user={u} />)}
              </div>
            </section>
          )}

          {/* Owner */}
          {owner && (
            <section>
              <h2 style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text3)', marginBottom: 12 }}>OWNER</h2>
              <UserCard user={owner} showSave={false} />
            </section>
          )}

          {/* Rejected */}
          {rejected.length > 0 && (
            <section>
              <h2 style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--critical)', marginBottom: 12 }}>REJECTED</h2>
              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
                {rejected.map(u => <UserCard key={u.email} user={u} />)}
              </div>
            </section>
          )}

          {users.length <= 1 && (
            <div style={{ ...card, padding: 48, textAlign: 'center' as const, color: 'var(--text2)' }}>
              No other users have requested access yet.
            </div>
          )}
        </>
      )}
    </div>
  )
}
