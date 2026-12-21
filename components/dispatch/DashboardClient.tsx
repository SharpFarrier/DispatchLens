'use client'
import { usePathname } from 'next/navigation'
import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import dynamic from 'next/dynamic'
import { createClient } from '@/lib/supabase/client'
import Badge, { tierVariant } from './Badge'
import DrumDatePicker from './DrumDatePicker'
import Sidebar, { type NavItem } from './Sidebar'
import type { TopTab as WhTopTab } from './WarehouseSection'
import MobileShell, { MoreSheet, type TabItem, type SheetGroup } from '@/components/mobile/MobileShell'
import PlanMobileCards from './PlanMobileCards'
import { useIsMobile } from '@/hooks/useIsMobile'
import DelaysTab from './DelaysTab'
import PrivateTab from './PrivateTab'
import OverviewClient from './OverviewClient'
import RequestButton from './RequestButton'
import RequestsTab from './RequestsTab'
import { useExportGate } from './exportGate'
import DeviceGate from './DeviceGate'
import { fetchAllRows } from './fetchAll'
import { STEP_COLS, stepBadges, type StepRow } from './returnSteps'
import type { FindTarget } from './FindPanel'
import { parseOrders } from '@/lib/parser'
import { fetchLabelBytes, stripAdPage, invoicePdfBytes, mergePdfs, downloadBytes, isBluedart, fetchBluedartLabels, stampLabelStrip, type InvoiceLine } from '@/lib/dispatchDocs'
import { fetchTracking, type TrackResult } from '@/lib/tracking'
import { DBOrder, DispatchSession, PlanDecision, UrgencyTier, Courier, UnfulfillableReason, SkuMap, UserAccess } from '@/types'
import { buildSkuLookup, resolveBarcodeSku } from '@/lib/skuResolver'
import { User } from '@supabase/supabase-js'
import {
  Star, Printer, CheckCircle, ChevronDown, ChevronUp,
  Upload, LogOut, Package, Truck, AlertTriangle, Clock,
  RefreshCw, Plus, ArrowRight, X, AlertCircle, Calendar,
  Ban, History, Search, Pencil, Filter, ExternalLink, ScanLine, Download, Flag, Undo2, Warehouse, Archive, Factory, PackageCheck, BarChart3, Settings as SettingsIcon } from 'lucide-react'

// Non-Plan tabs are code-split so they are NOT in the initial bundle (which lands on
// Plan). Each loads its own chunk the first time it's opened — this also keeps jsPDF and
// jsbarcode (pulled in by the Warehouse packing tabs) out of the first load.
const TabLoading = () => <div style={{ padding: 48, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
const AllOrdersTab = dynamic(() => import('./AllOrdersTab'), { loading: TabLoading })
const CallLensTab = dynamic(() => import('./CallLensTab'), { loading: TabLoading })
const FindPanel = dynamic(() => import('./FindPanel'), { loading: () => null })
const ReturnsPickupTab = dynamic(() => import('./ReturnsPickupTab'), { loading: TabLoading })
const ReturnsRefundTab = dynamic(() => import('./ReturnsRefundTab'), { loading: TabLoading })
const UsersTab = dynamic(() => import('./UsersTab'), { loading: TabLoading })
const SkuMapTab = dynamic(() => import('./SkuMapTab'), { loading: TabLoading })
const HandlingTimeTab = dynamic(() => import('./HandlingTimeTab'), { loading: TabLoading })
const ReturnsTab = dynamic(() => import('./ReturnsTab'), { loading: TabLoading })
const ReturnsTestTab = dynamic(() => import('./ReturnsTestTab'), { loading: TabLoading })
const CargoTokenPanel = dynamic(() => import('./CargoTokenPanel'))
const WarehouseSection = dynamic(() => import('./WarehouseSection'), { loading: TabLoading })
const ReconSection = dynamic(() => import('./ReconSection'), { loading: TabLoading })
const OtdrTab = dynamic(() => import('./OtdrTab'), { loading: TabLoading })
const ReportsTab = dynamic(() => import('./ReportsTab'), { loading: TabLoading })
const OrderHistoryPanel = dynamic(() => import('./OrderHistoryPanel'))

const UPD_TONE: Record<string, { c: string; b: string }> = {
  success: { c: 'var(--dispatched)', b: 'var(--dispatched-bg)' },
  warning: { c: 'var(--today)', b: 'var(--today-bg)' },
  accent: { c: 'var(--accent)', b: 'var(--accent-bg)' },
  muted: { c: 'var(--text3)', b: 'var(--bg2)' },
}
function prettyTrackStatus(st: string): string {
  const m: Record<string, string> = { delivered: 'Delivered', in_transit: 'In transit', ofd: 'Out for delivery', out_for_delivery: 'Out for delivery', picked_up: 'Picked up', booked: 'Booked', rto: 'RTO', ndr: 'NDR', lost: 'Lost', pickup_scheduled: 'Pickup scheduled', undelivered: 'Undelivered' }
  return m[st] || st.replace(/_/g, ' ').replace(/^\w/, (c: string) => c.toUpperCase())
}
// The most recent state for an order — tracking update if shipped, else plan/dispatch state.
function orderLatestUpdate(o: DBOrder): { label: string; tone: 'success' | 'warning' | 'accent' | 'muted'; detail: string } {
  const fmtDT = (v?: string | null) => v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  const fmtD = (v?: string | null) => v ? new Date(v.length <= 10 ? v + 'T00:00:00' : v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''
  if (o.tracking_status) {
    const st = o.tracking_status
    const tone: 'success' | 'warning' | 'accent' = st === 'delivered' ? 'success' : (st === 'rto' || st === 'ndr' || st === 'lost' || st === 'undelivered') ? 'warning' : 'accent'
    return { label: prettyTrackStatus(st), tone, detail: [o.tracking_label, fmtDT(o.tracking_last_update)].filter(Boolean).join(' \u00b7 ') }
  }
  if (o.is_cancelled) return { label: 'Cancelled', tone: 'muted', detail: fmtDT(o.manual_cancelled_at) }
  if (o.is_dispatched) return { label: 'Dispatched', tone: 'accent', detail: fmtDT(o.dispatched_at) }
  if (o.plan_decision === 'scheduled') return { label: 'Scheduled', tone: 'warning', detail: fmtD(o.scheduled_date) }
  return { label: o.plan_decision ? o.plan_decision.replace(/^\w/, (c: string) => c.toUpperCase()) : 'Pending', tone: 'muted', detail: '' }
}

type Tab = 'overview' | 'import' | 'plan' | 'review' | 'picklist' | 'eod' | 'dispatched' | 'allorders' | 'calllens' | 'returns' | 'returnstest' | 'returncalls' | 'returnspickup' | 'returnsrefund' | 'skumap' | 'handling' | 'warehouse' | 'recon' | 'otdr' | 'reports' | 'users' | 'delays' | 'requests' | 'private'

// ── URL <-> tab sync (Option B: real bookmarkable URLs over the tab-state model) ──
const SECTION_OF: Record<string, 'orders' | 'make' | 'pack' | 'warehouse' | 'store' | 'dispatch' | 'returns' | 'money' | 'settings'> = {
  overview: 'orders',
  import: 'orders', plan: 'orders', review: 'orders', eod: 'dispatch', dispatched: 'dispatch',
  picklist: 'dispatch', returns: 'returns', returnstest: 'returns', returncalls: 'returns', returnspickup: 'returns', returnsrefund: 'returns', allorders: 'orders', calllens: 'orders', recon: 'money',
  otdr: 'money', handling: 'money', reports: 'money', delays: 'money', skumap: 'settings', users: 'settings', requests: 'settings',
  private: 'orders',
}
const WH_SUBS = ['stock', 'coating', 'coating-orders', 'picking', 'barcodes', 'products', 'packing']
// Store section lives at /store/<name> and maps onto the warehouse tab 'store-<name>'.
const STORE_SUBS = ['scan', 'putaway', 'rows', 'stock']
// Pack section lives at /pack/<name> → warehouse tab 'pack-<name>'.
const PACK_SUBS = ['labels', 'map', 'batches']
// Dispatch's warehouse screens live at /dispatch/pick and /dispatch/fba → 'dispatch-<name>'.
// (Picklist, Dispatched and EOD are ordinary tabs and resolve by name: /dispatch/picklist etc.)
const DISPATCH_WH_SUBS = ['pick', 'fba']
// Returns' warehouse screens: /returns/rto and /returns/repair → 'returns-<name>'.
const RETURNS_WH_SUBS = ['rto', 'repair']
// Make section lives at /make/<slug>; slugs map onto the existing warehouse tab keys.
const MAKE_SLUG_TO_WT: Record<string, string> = { received: 'stock', 'coating-orders': 'coating-orders', coating: 'coating', schedule: 'picking', barcodes: 'barcodes' }
const MAKE_WT_TO_SLUG: Record<string, string> = Object.fromEntries(Object.entries(MAKE_SLUG_TO_WT).map(([k, v]) => [v, k]))
const TAB_KEYS = Object.keys(SECTION_OF)
function pathToState(pathname: string): { tab: string; wt?: string } {
  const segs = pathname.split('/').filter(Boolean)
  if (segs.length === 0) return { tab: 'plan' }              // '/' -> default landing
  const last = segs[segs.length - 1].toLowerCase()
  if (segs[0].toLowerCase() === 'store' && STORE_SUBS.includes(last)) return { tab: 'warehouse', wt: `store-${last}` }
  if (segs[0].toLowerCase() === 'settings' && last === 'products') return { tab: 'warehouse', wt: 'products' }
  if (last === 'returns') return { tab: 'returnspickup' }   // old Returns tab → Returns › Pickup
  if (segs[0].toLowerCase() === 'returns' && RETURNS_WH_SUBS.includes(last)) return { tab: 'warehouse', wt: `returns-${last}` }
  if (segs[0].toLowerCase() === 'dispatch' && DISPATCH_WH_SUBS.includes(last)) return { tab: 'warehouse', wt: `dispatch-${last}` }
  if (segs[0].toLowerCase() === 'pack' && PACK_SUBS.includes(last)) return { tab: 'warehouse', wt: `pack-${last}` }
  if (segs[0].toLowerCase() === 'make' && MAKE_SLUG_TO_WT[last]) return { tab: 'warehouse', wt: MAKE_SLUG_TO_WT[last] }
  if (last === 'inventory') return { tab: 'warehouse', wt: 'store-stock' }
  if (last === 'packing') return { tab: 'warehouse', wt: 'store-stock' }   // old Packing (Units/Lifecycle → Find)   // old /warehouse/inventory → Store › Stock
  if (WH_SUBS.includes(last)) return { tab: 'warehouse', wt: last }
  if (TAB_KEYS.includes(last)) return { tab: last }
  return { tab: 'plan' }                                     // unknown -> default
}
function stateToPath(tab: string, wt: string): string {
  if (tab === 'warehouse' && wt === 'products') return '/settings/products'
  if (tab === 'warehouse') return wt.startsWith('store-') ? `/store/${wt.slice(6)}` : wt.startsWith('pack-') ? `/pack/${wt.slice(5)}` : wt.startsWith('dispatch-') ? `/dispatch/${wt.slice(9)}` : wt.startsWith('returns-') ? `/returns/${wt.slice(8)}` : MAKE_WT_TO_SLUG[wt] ? `/make/${MAKE_WT_TO_SLUG[wt]}` : `/warehouse/${wt}`
  return `/${SECTION_OF[tab] || 'orders'}/${tab}`
}
type ActiveFilter = 'ALL' | UrgencyTier | 'scheduled' | 'scheduled_today' | 'slipped' | 'hold' | 'unfulfillable' | 'undecided' | 'unmapped'

interface Props {
  user: User
  access: import('@/types').UserAccess
  initialOrders: DBOrder[]
}

const URGENCY_ORDER: UrgencyTier[] = ['CRITICAL', 'TODAY', 'PLAN', 'HOLD']
const UNFULFILLABLE_REASONS: UnfulfillableReason[] = ['Not ready', 'No stock available', 'Other']

// ── Reusable Modal ──
function Modal({ title, children, onClose, width = 480 }: { title: string; children: React.ReactNode; onClose: () => void; width?: number }) {
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={onClose}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 28, width, maxWidth: '90vw', maxHeight: '85vh', overflow: 'auto', boxShadow: '0 20px 40px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
          <span style={{ fontWeight: 700, fontSize: 15 }}>{title}</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 4 }}><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

// ── Modal action buttons ──
function ModalActions({ onCancel, onConfirm, confirmLabel, confirmColor = 'var(--accent)', disabled = false }: {
  onCancel: () => void; onConfirm: () => void; confirmLabel: string; confirmColor?: string; disabled?: boolean
}) {
  return (
    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
      <button onClick={onCancel} style={{ padding: '8px 18px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', cursor: 'pointer', fontSize: 13 }}>Cancel</button>
      <button onClick={onConfirm} disabled={disabled} style={{ padding: '8px 18px', borderRadius: 7, border: 'none', background: disabled ? 'var(--bg2)' : confirmColor, color: disabled ? 'var(--text3)' : '#fff', cursor: disabled ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 600 }}>{confirmLabel}</button>
    </div>
  )
}

const pagerBtn = (disabled: boolean) => ({
  padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border)',
  background: disabled ? 'var(--bg2)' : 'var(--surface)', color: disabled ? 'var(--text3)' : 'var(--text)',
  fontSize: 12, fontWeight: 600, cursor: disabled ? 'default' : 'pointer',
} as const)

export default function DashboardClient({ user, access, initialOrders }: Props) {
  const supabase = createClient()
  const [tab, setTab] = useState<Tab>('import')
  const [orders, setOrders] = useState<DBOrder[]>(initialOrders)
  const [loadingOrders, setLoadingOrders] = useState(false)
  const [dispatchedCount, setDispatchedCount] = useState<number | null>(null)
  // Orders dispatched locally very recently (id -> epoch ms). A background full-refetch can race
  // the just-committed write and come back WITHOUT the new dispatch, which would momentarily
  // un-dispatch it (the count flickers up→down→up). We preserve these through any refetch for a
  // short window so the optimistic state is never clobbered by a stale read.
  const recentlyDispatchedRef = useRef<Record<string, number>>({})
  const [fullLoaded, setFullLoaded] = useState(false)
  const [skuMaps, setSkuMaps] = useState<SkuMap[]>([])
  const [flaggedSkus, setFlaggedSkus] = useState<Record<string, { reason: string; note: string | null; set_by: string | null; set_at: string }>>({})
  const [fulfillableConfirm, setFulfillableConfirm] = useState<{ sku: string; count: number } | null>(null)
  // Bumped after a return is created in the history overlay, so the Returns tab reloads.
  const [returnsReload, setReturnsReload] = useState(0)
  // Returns › Pickup / Refund badges (count + late flag), refreshed every 5 min and after changes.
  const [stepBadge, setStepBadge] = useState<ReturnType<typeof stepBadges> | null>(null)
  const [badgeBump, setBadgeBump] = useState(0)

  // Scan-out verification (EOD)
  const [scanAwb, setScanAwb] = useState('')
  const [scanItem, setScanItem] = useState('')
  const [scanOrder, setScanOrder] = useState<DBOrder | null>(null)
  const [scanResult, setScanResult] = useState<{ ok: boolean; expected: string; scanned: string } | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanCourier, setScanCourier] = useState<Courier | null>(null)
  const awbInputRef = useRef<HTMLInputElement>(null)
  const itemInputRef = useRef<HTMLInputElement>(null)
  const isOwner = user.email === 'adityaramnani91581@gmail.com'
  const isMobile = useIsMobile()
  const [moreOpen, setMoreOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  // Copy-block (deterrence): stop BULK copy (whole tables / many rows) while allowing single
  // values (an order ID, AWB, SKU, name). Owner exempt. Heuristic: block if the selection spans
  // more than one table row, or the copied text is long. Bypassable via devtools by design.
  useEffect(() => {
    if (isOwner) return
    const onCopy = (e: ClipboardEvent) => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) return
      const text = sel.toString()
      // count how many distinct table rows the selection touches
      let rowsTouched = 0
      try {
        const range = sel.getRangeAt(0)
        const frag = range.cloneContents()
        rowsTouched = frag.querySelectorAll('tr').length
        // a selection within a single row clones 0 <tr>; across rows clones >=1
      } catch { rowsTouched = 0 }
      const bulk = rowsTouched > 1 || text.length > 80 || (text.match(/\n/g) || []).length >= 1
      if (bulk) {
        e.preventDefault()
        e.clipboardData?.setData('text/plain', '')
      }
    }
    document.addEventListener('copy', onCopy)
    return () => document.removeEventListener('copy', onCopy)
  }, [isOwner])
  const [warehouseTab, setWarehouseTab] = useState<WhTopTab>('stock')
  const pathname = usePathname()
  const stateNavReady = useRef(false)
  // URL -> state: on mount, back/forward, and deep links.
  useEffect(() => {
    const st = pathToState(pathname)
    if (st.tab !== tab) setTab(st.tab as Tab)
    if (st.wt && st.wt !== warehouseTab) setWarehouseTab(st.wt as typeof warehouseTab)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])
  // state -> URL: in-app navigation. Skips the initial mount run so it doesn't fight URL->state.
  useEffect(() => {
    if (!stateNavReady.current) { stateNavReady.current = true; return }
    const p = stateToPath(tab, warehouseTab)
    // Update the URL via the History API — NOT router.push (which re-runs the route's server
    // component and refetches initialOrders, causing a visible double-load). pushState only
    // changes the URL bar; back/forward (popstate) still drive usePathname -> the URL->state
    // effect, so bookmarks and history keep working, with no reload.
    if (p !== pathname && typeof window !== 'undefined') {
      if (pathname === '/') window.history.replaceState(window.history.state, '', p)
      else window.history.pushState(window.history.state, '', p)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, warehouseTab])
  const xgDispatched = useExportGate('dispatched', 'Dispatched export')
  const xgDemand = useExportGate('demand', 'Upcoming-demand export')
  const xgPlan = useExportGate('plan', 'Dispatch-plan export')
  const [pendingReports, setPendingReports] = useState(0)
  // Feature-request tracker: open-count badge for the sidebar (role-scoped by the API).
  const [requestOpenCount, setRequestOpenCount] = useState(0)
  const [reqBump, setReqBump] = useState(0)
  // Owner is implicitly full-access — sees every tab regardless of stored toggles,
  // so they can never lock themselves out. Everyone else uses their real permissions.
  const effectiveAccess: UserAccess = isOwner
    ? { ...access, can_owner: true, can_import: true, can_plan: true, can_review: true, can_picklist: true, can_eod: true, can_eod_reconcile: true, can_dispatched: true, can_returns: true, can_allorders: true, can_calllens: true, can_users: true, can_handling: true, can_reports: true, can_delays: true, can_recon: true, can_otdr: true, can_returns_test: true, can_warehouse: true, can_wh_stock: true, can_wh_coating: true, can_wh_coating_orders: true, can_wh_picking: true, can_wh_inventory: true, can_wh_barcodes: true, can_wh_pack_generate: true, can_wh_pack_scan: true, can_wh_pack_inventory: true, can_wh_pack_rto: true, can_wh_pack_units: true, can_wh_pack_stockin: true, can_wh_pack_pick: true, can_wh_pack_columns: true, can_wh_pack_fba: true, can_wh_pack_treatment: true, can_wh_pack_lifecycle: true, can_wh_pack_map: true, can_wh_manage_columns: true }
    : access
  // Returns › Pickup / Refund badges.
  useEffect(() => {
    if (!effectiveAccess.can_returns) return
    let alive = true
    const run = () => fetchAllRows<StepRow>((f, t) => supabase.from('returns').select(STEP_COLS).order('created_at').order('id').range(f, t))
      .then(rows => { if (alive) setStepBadge(stepBadges(rows)) }).catch(() => {})
    void run()
    const iv = setInterval(run, 5 * 60 * 1000)
    return () => { alive = false; clearInterval(iv) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveAccess.can_returns, badgeBump, returnsReload])
  // Keep the Requests badge fresh when the tab changes or something is submitted.
  useEffect(() => {
    let alive = true
    fetch('/api/requests?scope=count').then(r => (r.ok ? r.json() : null)).then(d => { if (alive && d) setRequestOpenCount(d.open || 0) }).catch(() => {})
    return () => { alive = false }
  }, [tab, reqBump])
  // Stock gate: when ON, EOD scan-out requires the piece to be a 'stocked' packed_unit.
  // Default OFF so dispatch works before opening stock is imported. Persisted in app_config.
  const [stockGateOn, setStockGateOn] = useState(false)
  const [stockGateSaving, setStockGateSaving] = useState(false)
  // Pick gate: when ON, an in-stock piece must be PICKED before EOD dispatch (else 'pick first' + bypass).
  // Default OFF so dispatch works during the pick-flow rollout. Persisted in app_config.
  const [pickGateOn, setPickGateOn] = useState(false)
  const [pickGateSaving, setPickGateSaving] = useState(false)
  // Stocked finished-frame count per barcode-SKU (for the Plan tab availability badge).
  const [stockBySku, setStockBySku] = useState<Record<string, number>>({})
  // Delivery-column filter (timeliness buckets) + sort toggle.
  const [deliveryFilter, setDeliveryFilter] = useState<Set<string>>(new Set())
  const [deliverySortDir, setDeliverySortDir] = useState<'none' | 'asc' | 'desc'>('none')
  const [showDeliveryPopover, setShowDeliveryPopover] = useState(false)
  useEffect(() => {
    if (!showDeliveryPopover) return
    const close = () => setShowDeliveryPopover(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [showDeliveryPopover])
  // When a scanned piece isn't in stock, owner can force-dispatch from this prompt.
  const [forcePrompt, setForcePrompt] = useState<{ scanned: string; seq: string | null; reason: string } | null>(null)
  // Gate-ON: piece is real but not in stock — offer move-to-stock or force (any scanning user).
  const [stockPrompt, setStockPrompt] = useState<{ scanned: string; seq: string | null; reason: string; pickBypassId?: string; pickBypassSku?: string | null } | null>(null)
  // Visible confirmation that stock was deducted live (so it's never ambiguous again).
  const [scanSuccess, setScanSuccess] = useState<{ scanned: string; sku: string; remaining: number } | null>(null)

  // Import
  const [delhiveryText, setDelhiveryText] = useState('')
  const [bluedartText, setBluedartText] = useState('')
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<{ added: number; updated: number; skipped: number; unmapped: number; unmappedSkus: { sku: string; count: number }[] } | null>(null)
  const [importPreview, setImportPreview] = useState<{ bdCount: number; dlCount: number; oldest: string; newest: string; staleCount: number; dupCount: number; total: number; blocks: string[]; warnings: string[] } | null>(null)
  const [importAck, setImportAck] = useState(false)
  const [preparingImport, setPreparingImport] = useState(false)

  // Plan
  const [activeFilter, setActiveFilter] = useState<ActiveFilter>('ALL')
  const [sortCol, setSortCol] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [dispatchedSortCol, setDispatchedSortCol] = useState<string | null>('dispatched_at')
  const [dispatchedSortDir, setDispatchedSortDir] = useState<'asc' | 'desc'>('desc')
  const [dispatchedSearch, setDispatchedSearch] = useState('')
  const [dispatchedDateFilter, setDispatchedDateFilter] = useState<Set<string>>(new Set())
  const [showDispatchedDatePopover, setShowDispatchedDatePopover] = useState(false)
  const [dispatchedDatePopoverPos, setDispatchedDatePopoverPos] = useState({ top: 0, left: 0 })
  const [dispatchedStatusFilter, setDispatchedStatusFilter] = useState<Set<string>>(new Set())
  const [showDispatchedStatusPopover, setShowDispatchedStatusPopover] = useState(false)
  const [dispatchedStatusPopoverPos, setDispatchedStatusPopoverPos] = useState({ top: 0, left: 0 })
  const [dispatchedCourierFilter, setDispatchedCourierFilter] = useState<Set<string>>(new Set())
  const [showDispatchedCourierPopover, setShowDispatchedCourierPopover] = useState(false)
  const [dispatchedCourierPopoverPos, setDispatchedCourierPopoverPos] = useState({ top: 0, left: 0 })
  // ── Scalable Dispatched view: load only a date window from the DB, paged 100/row ──
  // Default last 7 days; switch to 30d / this month / custom. Keeps the tab light at any history size.
  const [dispWindow, setDispWindow] = useState<'7d' | '30d' | 'month' | 'custom'>('7d')
  const [dispCustomFrom, setDispCustomFrom] = useState('')
  const [dispCustomTo, setDispCustomTo] = useState('')
  const [dispWindowOrders, setDispWindowOrders] = useState<DBOrder[]>([])
  const [dispWindowLoading, setDispWindowLoading] = useState(false)
  const [dispPage, setDispPage] = useState(0)
  const DISP_PAGE_SIZE = 100
  const [genDocs, setGenDocs] = useState(false)
  const [genProgress, setGenProgress] = useState('')
  // Session-only dispatch checklist — populated after Generate Docs, ticks reset on refresh.
  const [checklist, setChecklist] = useState<{ seq: number; courier: string; order_id: string; sku: string; awb: string; daysLeft: number | null }[]>([])
  const [checklistTicks, setChecklistTicks] = useState<Record<string, boolean>>({})
  const [genOverlayOpen, setGenOverlayOpen] = useState(false)
  const [genRows, setGenRows] = useState<{ orderId: string; sku: string; courier: string; status: 'pending' | 'working' | 'ok' | 'failed'; error: string | null }[]>([])
  const [genError, setGenError] = useState<string | null>(null)
  const [genSummary, setGenSummary] = useState<{ labels: number; invoices: number; failed: number } | null>(null)
  // Tracking source — decoupled from the view window: everything not delivered/RTO, any age.
  const [trackOrders, setTrackOrders] = useState<DBOrder[]>([])
  // Tracking
  const [trackingData, setTrackingData] = useState<Record<string, TrackResult>>({})
  const [trackingLoading, setTrackingLoading] = useState(false)
  const [trackingProgress, setTrackingProgress] = useState<{ done: number; total: number } | null>(null)
  const [trackingLastSync, setTrackingLastSync] = useState<Date | null>(() => {
    try { const v = typeof window !== 'undefined' ? localStorage.getItem('dl_track_sync') : null; return v ? new Date(v) : null } catch { return null }
  })
  const autoSyncedRef = useRef(false)
  const [daysFilter, setDaysFilter] = useState<Set<number>>(new Set())
  const [showDaysPopover, setShowDaysPopover] = useState(false)
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0 })
  const [courierFilter, setCourierFilter] = useState<Set<string>>(new Set())
  const [showCourierPopover, setShowCourierPopover] = useState(false)
  const [courierPopoverPos, setCourierPopoverPos] = useState({ top: 0, left: 0 })
  const [skuFilter, setSkuFilter] = useState<Set<string>>(new Set())
  const [showSkuPopover, setShowSkuPopover] = useState(false)
  const [dispatchByFilter, setDispatchByFilter] = useState<Set<string>>(new Set())
  const [showDispatchByPopover, setShowDispatchByPopover] = useState(false)
  const [dispatchByPopoverPos, setDispatchByPopoverPos] = useState({ top: 0, left: 0 })
  const [skuPopoverPos, setSkuPopoverPos] = useState({ top: 0, left: 0 })
  const [skuSearch, setSkuSearch] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDecision, setBulkDecision] = useState<PlanDecision | ''>('')
  const [showBulkConfirm, setShowBulkConfirm] = useState(false)
  const [updatingIds, setUpdatingIds] = useState<Set<string>>(new Set())
  const [showCancelled, setShowCancelled] = useState(false)
  const [showDispatched, setShowDispatched] = useState(false)

  // Manual cancel modal
  const [cancelOrderId, setCancelOrderId] = useState<string | null>(null)
  // History panel
  const [historyOrder, setHistoryOrder] = useState<DBOrder | null>(null)
  // Manual dispatch
  const [manualDispatchOrder, setManualDispatchOrder] = useState<DBOrder | null>(null)
  // AWB editing
  const [editingAwbId, setEditingAwbId] = useState<string | null>(null)
  const [editingAwbValue, setEditingAwbValue] = useState('')
  const [editingLrId, setEditingLrId] = useState<string | null>(null)
  const [editingLrValue, setEditingLrValue] = useState('')
  const [manualDispatchSku, setManualDispatchSku] = useState('')
  const [manualDispatching, setManualDispatching] = useState(false)
  // ⌘K focuses the global omnisearch.
  const searchInputRef = useRef<HTMLInputElement>(null)
  const navRef = useRef<HTMLElement>(null)
  // On mobile, keep the active pipeline tab scrolled into view.
  useEffect(() => {
    const el = navRef.current?.querySelector('[data-active="true"]') as HTMLElement | null
    el?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
  }, [tab])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); searchInputRef.current?.focus(); setShowSearch(true)
      }
      if (e.key === 'Escape') searchInputRef.current?.blur()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Lightweight toast notifications (replaces alert()); auto-dismiss after 4s.
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'error' | 'success' | 'info' }[]>([])
  const showToast = (msg: string, kind: 'error' | 'success' | 'info' = 'info') => {
    const id = Date.now() + Math.random()
    setToasts(prev => [...prev, { id, msg, kind }])
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4000)
  }
  // Global search
  const [searchQuery, setSearchQuery] = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [multiSearchOpen, setMultiSearchOpen] = useState(false)
  // Picklist print selection
  // Upcoming demand expanded weeks
  const [expandedWeeks, setExpandedWeeks] = useState<Set<string>>(new Set())
  // Dispatch date filter (Plan tab)
  const [dispatchDateFilter, setDispatchDateFilter] = useState<Set<string>>(new Set())
  const [genFilter, setGenFilter] = useState<'ALL' | 'generated' | 'not'>('ALL')
  const [showDispatchDatePopover, setShowDispatchDatePopover] = useState(false)
  const [dispatchDatePopoverPos, setDispatchDatePopoverPos] = useState({ top: 0, left: 0 })

  // Unfulfillable from picklist
  const [unfulfillableSku, setUnfulfillableSku] = useState<string | null>(null)
  const [unfulfillableReason, setUnfulfillableReason] = useState<UnfulfillableReason>('Not ready')
  const [unfulfillableNote, setUnfulfillableNote] = useState('')
  const [availableQty, setAvailableQty] = useState<number | ''>('')
  const [allocationPreview, setAllocationPreview] = useState<{
    dispatch: DBOrder[]
    unfulfillable: DBOrder[]
  } | null>(null)

  // Review tab
  const [targetDates, setTargetDates] = useState<Record<string, string>>({})
  const [savingReview, setSavingReview] = useState<string | null>(null)

  // EOD
  const [shypassistText, setShypassistText] = useState('')
  const [eodMatchResult, setEodMatchResult] = useState<{
    matched: Array<{ orderId: string; platformOrderId: string; sku: string; awb: string; customerName: string }>
    unmatched: Array<{ orderId: string; sku: string; customerName: string; storedAwb?: string | null }>
  } | null>(null)
  const [showEodConfirm, setShowEodConfirm] = useState(false)
  const [eodDone, setEodDone] = useState(false)
  // EOD reconcile leftover picks (picked but not dispatched -> back to stock)
  const [leftoverPicks, setLeftoverPicks] = useState<Record<string, number>>({})
  const [reconcileQty, setReconcileQty] = useState<Record<string, number>>({})
  const [reconcileOpen, setReconcileOpen] = useState(false)
  const [reconciling, setReconciling] = useState(false)

  const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }

  // ── Data ──
  // ── Log event ──
  const logEvent = async (orderId: string, eventType: string, title: string, note?: string) => {
    await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: orderId, event_type: eventType, title, note }),
    })
  }

  const loadOrders = useCallback(async () => {
    setLoadingOrders(true)
    const data = await fetchAllRows<DBOrder>((from, to) => supabase.from('dispatch_orders').select('*').order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    setOrders(data)
    setFullLoaded(true)
    setLoadingOrders(false)
    setSelectedIds(new Set())
  }, [supabase])

  // Fast first paint: load only the active pool (the Plan tab lands here) so the app is
  // usable almost immediately, instead of waiting on all ~thousands of dispatched rows.
  // The full set then loads in the background (see the mount effect) to keep search,
  // All Orders, import de-dup and the dispatched count correct.
  const loadActive = useCallback(async () => {
    setLoadingOrders(true)
    const data = await fetchAllRows<DBOrder>((from, to) => supabase.from('dispatch_orders').select('*').eq('is_dispatched', false).eq('is_cancelled', false).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    setOrders(data)
    setLoadingOrders(false)
  }, [supabase])

  // Dispatched badge count without pulling every row — shown until the full set lands.
  const loadDispatchedCount = useCallback(async () => {
    const { count } = await supabase.from('dispatch_orders').select('id', { count: 'exact', head: true }).eq('is_dispatched', true).eq('is_cancelled', false)
    if (typeof count === 'number') setDispatchedCount(count)
  }, [supabase])

  // Silent refresh — re-pull orders without a loading flash or clearing selections.
  // Used to keep the End-of-Day batch/courier counts live while another device dispatches.
  // Scoped live-refresh for the EOD/Dispatched tabs: fetch only TODAY's relevant orders (scheduled
  // for today or dispatched today) — a few hundred rows, not all ~13k — and merge their current
  // state into the orders array. This keeps the courier counters live (other devices' dispatches
  // show up) WITHOUT the full-table refetch that was ~83% of the DB load.
  const refreshTodayDispatch = useCallback(async () => {
    const today = new Date().toISOString().slice(0, 10)
    const { data } = await supabase.from('dispatch_orders').select('*')
      .or(`scheduled_date.eq.${today},and(is_dispatched.eq.true,dispatched_at.gte.${today})`)
    const fresh = (data || []) as DBOrder[]
    if (!fresh.length) return
    const byId = new Map(fresh.map(o => [o.id, o]))
    setOrders(prev => prev.map(o => byId.get(o.id) ?? o))
  }, [supabase])

  const silentRefreshOrders = useCallback(async () => {
    const data = await fetchAllRows<DBOrder>((from, to) => supabase.from('dispatch_orders').select('*').order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    if (!data.length) return
    // Drop expired entries (older than 90s — well past write propagation), then force any still-recent
    // locally-dispatched order to stay dispatched even if this (possibly stale) refetch missed it.
    const now = Date.now()
    const recent = recentlyDispatchedRef.current
    for (const id of Object.keys(recent)) { if (now - recent[id] > 90000) delete recent[id] }
    const ids = new Set(Object.keys(recent))
    const merged = ids.size === 0 ? data : data.map(o => (ids.has(o.id) && !o.is_dispatched) ? { ...o, is_dispatched: true } : o)
    setOrders(merged); setFullLoaded(true)
  }, [supabase])

  // Auto-load on mount if initialOrders is empty

  useEffect(() => {
    // Fast first paint: load the active pool first (Plan lands here), then fetch the
    // Dispatched badge count and the full set in the background so nothing that reads
    // the complete order pool (search, All Orders, import de-dup) goes stale.
    void (async () => {
      await loadActive()
      void loadDispatchedCount()
      void silentRefreshOrders()
    })()
    // Load SKU map for import-time barcode resolution + scan-out verification
    supabase.from('sku_unfulfillable').select('*').eq('active', true).then(({ data }) => {
      const m: Record<string, { reason: string; note: string | null; set_by: string | null; set_at: string }> = {}
      for (const r of (data || [])) m[r.sku] = { reason: r.reason, note: r.note, set_by: r.set_by, set_at: r.set_at }
      setFlaggedSkus(m)
    })
    supabase.from('dispatch_sku_map').select('*').then(({ data }) => {
      if (data) setSkuMaps(data as SkuMap[])
    })
    // Load the stock-gate flag (EOD scan-out). Default OFF until opening stock is live.
    supabase.from('app_config').select('value').eq('key', 'stock_gate_enabled').maybeSingle().then(({ data }) => {
      setStockGateOn((data?.value as string) === 'true')
    })
    supabase.from('app_config').select('value').eq('key', 'pick_gate_enabled').maybeSingle().then(({ data }) => {
      setPickGateOn((data?.value as string) === 'true')
    })
    // Stocked packed_units grouped by SKU → availability shown while planning.
    void (async () => {
      const rows = await fetchAllRows<{ sku: string | null }>((from, to) =>
        supabase.from('packed_units').select('sku').eq('status', 'stocked').range(from, to))
      const map: Record<string, number> = {}
      for (const r of rows) { const k = (r.sku || '').trim(); if (k) map[k] = (map[k] || 0) + 1 }
      setStockBySku(map)
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])



  // ── Import ──
  // Pre-import checks: hard-block a wrong-section paste, warn on stale dates / duplicates,
  // and always show a summary. Confirm calls handleImport (the actual write) unchanged.
  const BD_SIG = /^[56]\d{9,}$/
  const prepareImport = async () => {
    if (!delhiveryText.trim() && !bluedartText.trim()) return
    setPreparingImport(true)
    try {
      const bd = [...parseOrders(bluedartText, 'Bluedart')]
      const dl = [...parseOrders(delhiveryText, 'Delhivery')]
      const all = [...bd, ...dl]
      if (all.length === 0) { setPreparingImport(false); return }

      const blocks: string[] = []
      // HARD BLOCK: a box whose tracking IDs mostly belong to the other courier = wrong section.
      const bdTracked = bd.filter(o => o.tracking_number)
      const bdMatch = bdTracked.filter(o => BD_SIG.test(String(o.tracking_number)))
      if (bdTracked.length >= 3 && bdMatch.length / bdTracked.length < 0.5) {
        blocks.push(`Bluedart section: ${bdTracked.length - bdMatch.length} of ${bdTracked.length} tracking IDs aren't Bluedart format (509…/685…). This looks like the wrong file or the wrong section.`)
      }
      const dlTracked = dl.filter(o => o.tracking_number)
      const dlAsBd = dlTracked.filter(o => BD_SIG.test(String(o.tracking_number)))
      if (dlTracked.length >= 3 && dlAsBd.length / dlTracked.length > 0.5) {
        blocks.push(`Delhivery section: ${dlAsBd.length} of ${dlTracked.length} tracking IDs look like Bluedart (509…/685…). Paste this in the Bluedart section instead.`)
      }

      // WARN: order dates more than 7 days old.
      const warnings: string[] = []
      const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)
      const dated = all.map(o => o.order_date).filter((d): d is string => !!d)
      const oldest = dated.length ? dated.reduce((a, b) => (a < b ? a : b)) : ''
      const newest = dated.length ? dated.reduce((a, b) => (a > b ? a : b)) : ''
      const staleCount = dated.filter(d => d < weekAgo).length
      if (staleCount > 0) {
        const days = oldest ? Math.round((Date.now() - new Date(oldest + 'T00:00:00Z').getTime()) / 864e5) : 0
        const od = oldest ? new Date(oldest + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''
        warnings.push(`${staleCount} order${staleCount !== 1 ? 's' : ''} dated more than 7 days ago (oldest ${od}, ${days} days old). Is this the right file?`)
      }

      // INFO: how many already exist (DB check, chunked).
      const ids = all.map(o => o.order_id)
      const existing = new Set<string>()
      for (let i = 0; i < ids.length; i += 300) {
        const { data } = await supabase.from('dispatch_orders').select('order_id').in('order_id', ids.slice(i, i + 300))
        for (const r of (data || [])) existing.add(r.order_id)
      }
      const dupCount = ids.filter(id => existing.has(id)).length

      setImportAck(false)
      setImportPreview({ bdCount: bd.length, dlCount: dl.length, oldest, newest, staleCount, dupCount, total: all.length, blocks, warnings })
    } catch (e) {
      console.error('[prepareImport]', e)
    }
    setPreparingImport(false)
  }

  const handleImport = async () => {
    if (!delhiveryText.trim() && !bluedartText.trim()) return
    setImporting(true)
    setImportResult(null)
    const allParsed = [...parseOrders(delhiveryText, 'Delhivery'), ...parseOrders(bluedartText, 'Bluedart')]
    if (allParsed.length === 0) { setImporting(false); return }
    // Check for duplicates across all orders in the pool
    // Separate into: truly new orders, and updates to existing orders (tracking number changed)
    const existingMap = new Map(orders.map(o => [o.order_id, o]))
    const newOrders = allParsed.filter(o => !existingMap.has(o.order_id))
    const updatedOrders = allParsed.filter(o => {
      const existing = existingMap.get(o.order_id)
      if (!existing) return false
      // Update if tracking number changed, OR if the import now carries invoice/contact
      // data the stored row is missing (lets a re-import backfill the new columns).
      const trackingChanged = !!o.tracking_number && o.tracking_number !== existing.tracking_number
      const invoiceAppeared =
        (o.contact_number && !existing.contact_number) ||
        (o.taxable_value != null && existing.taxable_value == null) ||
        (o.ship_address && !existing.ship_address) ||
        (o.assigned_caller && !existing.assigned_caller)
      return trackingChanged || invoiceAppeared || (o.is_replacement && !existing.is_replacement)
    })

    // Apply tracking number updates to existing orders
    if (updatedOrders.length > 0) {
      await Promise.all(updatedOrders.map(async o => {
        const existing = existingMap.get(o.order_id)!
        await supabase.from('dispatch_orders').update({
          tracking_number: o.tracking_number,
          lr_number: o.lr_number ?? existing.lr_number ?? null,
          // Refresh invoice/contact tail on re-import (only overwrite when present).
          contact_number: o.contact_number ?? existing.contact_number ?? null,
          unit_price: o.unit_price ?? existing.unit_price ?? null,
          taxable_value: o.taxable_value ?? existing.taxable_value ?? null,
          tax_amount: o.tax_amount ?? existing.tax_amount ?? null,
          shipping_charge: o.shipping_charge ?? existing.shipping_charge ?? null,
          shipping_taxable: o.shipping_taxable ?? existing.shipping_taxable ?? null,
          shipping_tax: o.shipping_tax ?? existing.shipping_tax ?? null,
          igst: o.igst ?? existing.igst ?? null,
          sgst: o.sgst ?? existing.sgst ?? null,
          cgst: o.cgst ?? existing.cgst ?? null,
          ship_address: o.ship_address ?? existing.ship_address ?? null,
          assigned_caller: o.assigned_caller ?? existing.assigned_caller ?? null,
          // Replacement: same order_id, new AWB, Status=Replacement -> re-enter the dispatch
          // flow (un-dispatch, back to undecided) so it's picked/scanned/dispatched again
          // (stock consumed at dispatch, like any order) and shows a Replacement marker.
          // Replacement: reset the dispatch window to a FRESH one so it isn't shown as overdue
          // (the original dates would make Days Left hugely negative). order_date/dispatch_by = today,
          // promise = today + transit + 3-day buffer.
          ...(o.is_replacement ? (() => {
            const todayISO = new Date().toISOString().slice(0, 10)
            const transit = existing.transit_days ?? o.transit_days ?? 3
            const promiseISO = new Date(Date.now() + (transit + 3) * 86400000).toISOString().slice(0, 10)
            return { is_replacement: true, is_dispatched: false, plan_decision: 'undecided' as const, scanned_barcode: null, dispatched_at: null,
              order_date: todayISO, dispatch_by_date: todayISO, promise_date: promiseISO }
          })() : {}),
          updated_at: new Date().toISOString(),
        }).eq('id', existing.id)
        if (o.is_replacement) logEvent(o.order_id, 'note', `Replacement received · new AWB ${o.tracking_number}`)
        else logEvent(o.order_id, 'note', `Tracking number updated via re-import: ${o.tracking_number}`)
      }))
      setOrders(prev => prev.map(o => {
        const updated = updatedOrders.find(u => u.order_id === o.order_id)
        if (!updated) return o
        return { ...o, tracking_number: updated.tracking_number, ...(updated.is_replacement ? { is_replacement: true, is_dispatched: false, plan_decision: 'undecided' } : {}) }
      }))
    }

    let insertedOrders: typeof newOrders = []
    if (newOrders.length > 0) {
      // GUARD: the in-memory `orders` array is windowed, so an already-existing
      // (esp. dispatched) order can look "new". Before inserting, check the DB
      // for every order_id in this batch. Any order_id that already exists in the
      // database — in ANY state — is NOT new. Critically, a dispatched order must
      // NEVER be re-inserted (that would resurrect it as a ghost in the Plan tab).
      const candidateIds = newOrders.map(o => o.order_id)
      const existingInDb = new Set<string>()
      const dispatchedInDb = new Set<string>()
      for (let i = 0; i < candidateIds.length; i += 300) {
        const chunk = candidateIds.slice(i, i + 300)
        const { data: dbRows } = await supabase
          .from('dispatch_orders')
          .select('order_id, is_dispatched')
          .in('order_id', chunk)
        for (const r of (dbRows || [])) {
          existingInDb.add(r.order_id)
          if (r.is_dispatched) dispatchedInDb.add(r.order_id)
        }
      }
      // Only truly-absent order_ids proceed. (Dispatched-in-DB are a subset of
      // existingInDb, so they're excluded too — belt and suspenders.)
      const trulyNew = newOrders.filter(o => !existingInDb.has(o.order_id) && !dispatchedInDb.has(o.order_id))
      insertedOrders = trulyNew
      const skippedExisting = newOrders.length - trulyNew.length
      if (skippedExisting > 0) {
        console.warn(`[import] skipped ${skippedExisting} order(s) already present in DB (not re-inserted)`) 
      }
      if (trulyNew.length === 0) {
        // Nothing genuinely new to insert; updates (above) may still have applied.
        setImporting(false)
        setImportResult({ added: 0, updated: updatedOrders.length, skipped: skippedExisting, unmapped: 0, unmappedSkus: [] })
        await loadOrders()
        return
      }
      // Use a placeholder session_id (create a batch record for tracking)
      const batchLabel = `Import ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
      const { data: session } = await supabase.from('dispatch_sessions')
        .insert({ created_by: user.id, session_date: new Date().toISOString().split('T')[0], label: batchLabel, total_orders: trulyNew.length })
        .select().single()
      if (session) {
        // Resolve each order's platform SKU to the canonical barcode (Master) SKU
        const lookup = buildSkuLookup(skuMaps)
        const rows = trulyNew.map(o => {
          const barcode = resolveBarcodeSku(o.order_id, o.sku, lookup)
          const flag = flaggedSkus[barcode || ''] || flaggedSkus[o.sku || '']
          const autoUnf = !o.is_dispatched && !!flag
          return {
            session_id: session.id, ...o,
            barcode_sku: barcode,
            sku_mapped: !!barcode,
            plan_decision: o.is_dispatched ? 'scheduled' : (autoUnf ? 'unfulfillable' : 'undecided'),
            ...(autoUnf ? { unfulfillable_reason: flag.reason, unfulfillable_note: 'Auto: SKU flagged unfulfillable' + (flag.note ? ` · ${flag.note}` : '') } : {}),
            // assigned_caller comes straight from the sheet's "Assigned" column (via ...o).
          }
        })
        await supabase.from('dispatch_orders').insert(rows)
        await loadOrders()
        // Log import events (only for orders actually inserted)
        for (const o of trulyNew) {
          logEvent(o.order_id, 'import', `Imported · ${o.courier} · ${o.sku}`)
          const bsku = resolveBarcodeSku(o.order_id, o.sku, lookup)
          if (!o.is_dispatched && (flaggedSkus[bsku || ''] || flaggedSkus[o.sku || ''])) {
            logEvent(o.order_id, 'unfulfillable', 'Auto-unfulfillable on import · SKU flagged')
          }
        }
      }
    }
    const lookupForCount = buildSkuLookup(skuMaps)
    const unmappedOrders = insertedOrders.filter(o => !resolveBarcodeSku(o.order_id, o.sku, lookupForCount))
    const unmappedBySku = new Map<string, number>()
    unmappedOrders.forEach(o => unmappedBySku.set(o.sku || '(blank)', (unmappedBySku.get(o.sku || '(blank)') || 0) + 1))
    const unmappedSkuList = Array.from(unmappedBySku.entries()).map(([sku, count]) => ({ sku, count })).sort((a, b) => b.count - a.count)
    setImportResult({ added: insertedOrders.length, updated: updatedOrders.length, skipped: allParsed.length - insertedOrders.length - updatedOrders.length, unmapped: unmappedOrders.length, unmappedSkus: unmappedSkuList })
    setImporting(false)
    setDelhiveryText('')
    setBluedartText('')
    if (insertedOrders.length > 0) setTab('plan')
  }

  // ── Single decision ──
  const updateDecision = async (orderId: string, decision: PlanDecision, scheduledDate?: string) => {
    setUpdatingIds(prev => new Set(prev).add(orderId))
    const order = orders.find(o => o.id === orderId)
    const update: Record<string, string | boolean | null> = {
      plan_decision: decision,
      updated_at: new Date().toISOString(),
    }
    if (decision === 'scheduled') update.scheduled_date = scheduledDate || null
    if (decision === 'hold' || decision === 'undecided' || decision === 'unfulfillable') update.scheduled_date = null
    // Rescheduling a HELD order (individual action) clears the hold and flags it as
    // rescheduled-from-hold, so the factory knows it was on hold but is now cleared to ship.
    const wasHeld = order && (order.confirmation_status === 'hold' || order.plan_decision === 'hold')
    if (decision === 'scheduled' && wasHeld) {
      update.confirmation_status = null
      update.rescheduled_from_hold = true
    }
    await supabase.from('dispatch_orders').update(update).eq('id', orderId)
    if (order) {
      if (decision === 'hold') logEvent(order.order_id, 'hold', 'Marked On Hold')
      if (decision === 'unfulfillable') logEvent(order.order_id, 'unfulfillable', 'Marked Unfulfillable')
      if (decision === 'undecided') logEvent(order.order_id, 'hold', 'Decision cleared')
      if (decision === 'scheduled' && wasHeld) logEvent(order.order_id, 'rescheduled', 'Rescheduled out of hold — cleared to dispatch')
    }
    setOrders(prev => prev.map(o => o.id === orderId ? {
      ...o, plan_decision: decision,
      scheduled_date: update.scheduled_date !== undefined ? (update.scheduled_date as string | null) : o.scheduled_date,
      confirmation_status: update.confirmation_status !== undefined ? (update.confirmation_status as string | null) : o.confirmation_status,
      rescheduled_from_hold: update.rescheduled_from_hold !== undefined ? (update.rescheduled_from_hold as boolean) : o.rescheduled_from_hold,
    } : o))
    setUpdatingIds(prev => { const n = new Set(prev); n.delete(orderId); return n })
  }

  // ── Schedule with date (called from row date picker) ──
  const scheduleOrder = async (orderId: string, date: string) => {
    const order = orders.find(o => o.id === orderId)
    if (!date) {
      await updateDecision(orderId, 'undecided')
      return
    }
    const wasScheduled = order?.plan_decision === 'scheduled' && order?.scheduled_date
    const dateLabel = new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    await updateDecision(orderId, 'scheduled', date)
    if (order) {
      const eventType = wasScheduled ? 'rescheduled' : 'scheduled'
      const title = wasScheduled ? `Rescheduled to ${dateLabel}` : `Scheduled for ${dateLabel}`
      logEvent(order.order_id, eventType, title)
    }
  }

  // ── Bulk decision ──
  const [bulkScheduleDate, setBulkScheduleDate] = useState('')

  const handleBulkConfirm = async () => {
    if (!bulkDecision || selectedIds.size === 0) return
    // Bulk SCHEDULE must never touch held orders (customer or supply hold). Held orders
    // are resolved individually. Other bulk decisions apply to all selected.
    const allIds = Array.from(selectedIds)
    const ids = bulkDecision === 'scheduled'
      ? allIds.filter(id => { const o = orders.find(x => x.id === id); return o ? !isHeld(o) : true })
      : allIds
    const skippedHeld = allIds.length - ids.length
    if (ids.length === 0) {
      showToast('All selected orders are on hold — bulk scheduling skips held orders. Reschedule them individually.', 'error')
      setShowBulkConfirm(false); setBulkDecision(''); setBulkScheduleDate('')
      return
    }
    ids.forEach(id => setUpdatingIds(prev => new Set(prev).add(id)))
    const update: Record<string, string | null> = {
      plan_decision: bulkDecision,
      updated_at: new Date().toISOString(),
    }
    if (bulkDecision === 'scheduled') update.scheduled_date = bulkScheduleDate || new Date().toISOString().split('T')[0]
    else update.scheduled_date = null
    await supabase.from('dispatch_orders').update(update).in('id', ids)
    const idSet = new Set(ids)
    setOrders(prev => prev.map(o => idSet.has(o.id) ? {
      ...o, plan_decision: bulkDecision as PlanDecision,
      scheduled_date: update.scheduled_date !== undefined ? update.scheduled_date : o.scheduled_date
    } : o))
    // Log bulk events
    const bulkOrders = orders.filter(o => idSet.has(o.id))
    for (const o of bulkOrders) {
      if (bulkDecision === 'scheduled') {
        const dateLabel = bulkScheduleDate ? new Date(bulkScheduleDate + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''
        logEvent(o.order_id, 'scheduled', `Scheduled for ${dateLabel} (bulk)`)
      } else if (bulkDecision === 'hold') {
        logEvent(o.order_id, 'hold', 'Marked On Hold (bulk)')
      } else if (bulkDecision === 'unfulfillable') {
        logEvent(o.order_id, 'unfulfillable', 'Marked Unfulfillable (bulk)')
      }
    }
    setUpdatingIds(new Set())
    setSelectedIds(new Set())
    setBulkDecision('')
    setBulkScheduleDate('')
    setShowBulkConfirm(false)
    if (skippedHeld > 0) showToast(`Scheduled ${ids.length}. Skipped ${skippedHeld} held order(s) — reschedule those individually.`, 'success')
  }

  // ── Priority ──
  const togglePriority = async (orderId: string, current: boolean) => {
    await supabase.from('dispatch_orders').update({ is_priority: !current }).eq('id', orderId)
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, is_priority: !current } : o))
  }

  // ── Private transport flag (routes the order to the Private dispatch lane; orthogonal to scheduling) ──
  const togglePrivate = async (orderId: string, current: boolean) => {
    const next = current ? 'courier' : 'private'
    await supabase.from('dispatch_orders').update({ dispatch_method: next, updated_at: new Date().toISOString() }).eq('id', orderId)
    const o = orders.find(x => x.id === orderId)
    if (o) logEvent(o.order_id, 'note', next === 'private' ? 'Marked for Private transport' : 'Private transport cleared')
    setOrders(prev => prev.map(x => x.id === orderId ? { ...x, dispatch_method: next } : x))
  }
  const bulkSetPrivate = async (on: boolean) => {
    if (selectedIds.size === 0) return
    const ids = Array.from(selectedIds)
    const next = on ? 'private' : 'courier'
    await supabase.from('dispatch_orders').update({ dispatch_method: next, updated_at: new Date().toISOString() }).in('id', ids)
    const idSet = new Set(ids)
    orders.filter(o => idSet.has(o.id)).forEach(o => logEvent(o.order_id, 'note', on ? 'Marked for Private transport (bulk)' : 'Private transport cleared (bulk)'))
    setOrders(prev => prev.map(x => idSet.has(x.id) ? { ...x, dispatch_method: next } : x))
    setSelectedIds(new Set())
    showToast(`${ids.length} order(s) ${on ? 'marked Private transport' : 'set back to courier'}.`)
  }

  // ── EOD: leftover picks (pieces currently in 'picked' status = picked, not dispatched) ──
  const loadLeftoverPicks = useCallback(async () => {
    const pk = await fetchAllRows<{ sku: string | null }>((from, to) =>
      supabase.from('packed_units').select('sku').eq('status', 'picked').range(from, to))
    const m: Record<string, number> = {}
    for (const r of pk) { const k = (r.sku || '').trim(); if (k) m[k] = (m[k] || 0) + 1 }
    setLeftoverPicks(m)
    setReconcileQty(prev => { const q: Record<string, number> = {}; for (const k of Object.keys(m)) q[k] = prev[k] ?? m[k]; return q })
  }, [supabase])

  const runReconcile = async () => {
    setReconciling(true)
    try {
      const now = new Date().toISOString()
      for (const sku of Object.keys(reconcileQty)) {
        const qty = Math.min(reconcileQty[sku] || 0, leftoverPicks[sku] || 0)
        if (qty <= 0) continue
        const { data: pieces } = await supabase.from('packed_units').select('id, barcode, column_code').eq('sku', sku).eq('status', 'picked').limit(qty)
        for (const p of (pieces || [])) {
          await supabase.from('packed_units').update({ status: 'stocked', picked_at: null, picked_courier: null }).eq('id', p.id).eq('status', 'picked')
          await supabase.from('stock_movements').insert({ barcode: p.barcode, column_code: p.column_code ?? null, direction: 'in', sku, bypassed: false, by_email: user.email || null })
        }
      }
      await loadLeftoverPicks()
      setReconcileOpen(false)
    } finally { setReconciling(false) }
  }

  // ── Manual cancel ──
  const handleManualCancel = async () => {
    if (!cancelOrderId) return
    const now = new Date().toISOString()
    const order = orders.find(o => o.id === cancelOrderId)
    await supabase.from('dispatch_orders').update({
      is_cancelled: true, manual_cancelled: true, manual_cancelled_at: now,
      plan_decision: 'undecided', updated_at: now,
    }).eq('id', cancelOrderId)
    if (order) logEvent(order.order_id, 'cancelled', 'Order cancelled manually')
    setOrders(prev => prev.map(o => o.id === cancelOrderId ? { ...o, is_cancelled: true, manual_cancelled: true } : o))
    setCancelOrderId(null)
  }

  // ── Compute allocation preview ──
  const computeAllocation = (sku: string, available: number) => {
    const tierOrder: Record<string, number> = { CRITICAL: 0, TODAY: 1, PLAN: 2, HOLD: 3 }
    const skuOrders = orders
      .filter(o => o.sku === sku && o.plan_decision === 'scheduled' && !o.is_cancelled && !o.is_dispatched)
      .sort((a, b) => {
        const ta = tierOrder[liveUrgency(a) || 'HOLD'] ?? 3
        const tb = tierOrder[liveUrgency(b) || 'HOLD'] ?? 3
        if (ta !== tb) return ta - tb
        return (displayDaysLeft(a) ?? 99) - (displayDaysLeft(b) ?? 99)
      })
    return {
      dispatch: skuOrders.slice(0, available),
      unfulfillable: skuOrders.slice(available),
    }
  }

  // ── Manual dispatch ──
  const handleManualDispatch = async () => {
    if (!manualDispatchOrder) return
    // Same hard blocks as the scanner — no dispatching held / cancelled / already-dispatched orders.
    if (manualDispatchOrder.is_dispatched) { beepError(); showToast(`${manualDispatchOrder.order_id} is already dispatched — not dispatching again.`, 'error'); setManualDispatchOrder(null); return }
    if (manualDispatchOrder.is_cancelled) { beepError(); showToast(`${manualDispatchOrder.order_id} is cancelled — not dispatching. Un-cancel it in Plan first if this is wrong.`, 'error'); setManualDispatchOrder(null); return }
    if (isHeld(manualDispatchOrder)) { beepError(); showToast(`${manualDispatchOrder.order_id} is On Hold — release it from hold in the Plan tab before dispatching.`, 'error'); setManualDispatchOrder(null); return }
    setManualDispatching(true)
    const now = new Date().toISOString()
    await supabase.from('dispatch_orders').update({
      is_dispatched: true,
      dispatched_at: now,
      updated_at: now,
    }).eq('id', manualDispatchOrder.id)
    logEvent(manualDispatchOrder.order_id, 'dispatched', `Manually dispatched · Barcode SKU: ${manualDispatchSku.trim()}`)
    recentlyDispatchedRef.current[manualDispatchOrder.id] = Date.now()
    setOrders(prev => prev.map(o => o.id === manualDispatchOrder.id ? {
      ...o, is_dispatched: true, dispatched_at: now,
    } : o))
    setManualDispatchOrder(null)
    setManualDispatchSku('')
    setManualDispatching(false)
  }

  // ── Save AWB edit ──
  const saveCourier = async (orderId: string, newCourier: Courier) => {
    await supabase.from('dispatch_orders').update({ courier: newCourier, updated_at: new Date().toISOString() }).eq('id', orderId)
    const order = orders.find(o => o.id === orderId)
    if (order && order.courier !== newCourier) logEvent(order.order_id, 'note', `Courier changed from ${order.courier} to ${newCourier}`)
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, courier: newCourier } : o))
  }

  const saveAwb = async (orderId: string) => {
    const val = editingAwbValue.trim()
    await supabase.from('dispatch_orders').update({ tracking_number: val || null, updated_at: new Date().toISOString() }).eq('id', orderId)
    const order = orders.find(o => o.id === orderId)
    if (order) logEvent(order.order_id, 'note', `Tracking number updated to: ${val || '(cleared)'}`)
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, tracking_number: val || null } : o))
    setEditingAwbId(null)
    setEditingAwbValue('')
  }

  const saveLr = async (orderId: string) => {
    const val = editingLrValue.trim()
    await supabase.from('dispatch_orders').update({ lr_number: val || null, updated_at: new Date().toISOString() }).eq('id', orderId)
    const order = orders.find(o => o.id === orderId)
    if (order) logEvent(order.order_id, 'note', `LR number updated to: ${val || '(cleared)'}`)
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, lr_number: val || null } : o))
    setEditingLrId(null)
    setEditingLrValue('')
  }

  // ── Scan-out verification ──
  // Failure tone (Web Audio, no asset) — low buzz on rejected scans.
  const beepError = () => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new Ctx()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'square'
      osc.frequency.value = 220
      gain.gain.setValueAtTime(0.18, ctx.currentTime)
      osc.connect(gain); gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.28)
      osc.onended = () => ctx.close()
    } catch { /* audio not available */ }
  }

  // Keyboard-only flow: focus item when an order is pulled, AWB when cleared.
  useEffect(() => {
    if (!scanCourier) return
    if (scanOrder) itemInputRef.current?.focus()
    else awbInputRef.current?.focus()
  }, [scanOrder, scanCourier])

  // Keep End-of-Day & Dispatched live: refresh on entry + poll every 15s (so another
  // device's dispatches show up in the counts/rows without a manual reload).
  // Pauses polling mid-scan to avoid disrupting an in-progress AWB lookup.
  useEffect(() => {
    if (tab !== 'eod' && tab !== 'dispatched') return
    void refreshTodayDispatch()
    if (tab === 'eod') void loadLeftoverPicks()
    const iv = setInterval(() => {
      if (!scanOrder) void refreshTodayDispatch()
    }, 20000)
    return () => clearInterval(iv)
  }, [tab, scanOrder, refreshTodayDispatch, loadLeftoverPicks])

  const handleScanAwb = async (awbRaw: string) => {
    const awb = awbRaw.trim().replace(/\.0+$/, '')
    if (!awb) return
    setScanError(null)
    setScanResult(null)

    // Query ONLY this AWB's orders (indexed lookup) instead of scanning all ~13k orders in memory.
    // This is the fix for the DB-load/slowness: the scan no longer needs the full orders set, and
    // the dispatched-check is also more reliable (it sees the live DB, not a possibly-stale array).
    const { data: awbData } = await supabase.from('dispatch_orders').select('*')
      .eq('tracking_number', awb)
    let awbOrders = (awbData || []) as DBOrder[]
    // tracking_number may be stored with a trailing .0 on some imports — try that variant too.
    if (!awbOrders.length) {
      const { data: alt } = await supabase.from('dispatch_orders').select('*').ilike('tracking_number', `${awb}%`)
      awbOrders = ((alt || []) as DBOrder[]).filter(o => o.tracking_number?.trim().replace(/\.0+$/, '') === awb)
    }

    // ── HARD BLOCKS (no override — the decision must be changed in the Plan tab) ──
    // 1) Already dispatched — never ship the same AWB twice.
    if (awbOrders.some(o => o.is_dispatched && !o.is_cancelled)) {
      beepError()
      setScanError(`AWB ${awb} is already dispatched — not dispatching again.`)
      setScanOrder(null)
      return
    }
    // 2) Cancelled — do not dispatch a cancelled order.
    if (awbOrders.length && awbOrders.every(o => o.is_cancelled)) {
      beepError()
      setScanError(`AWB ${awb} is cancelled — not dispatching. Un-cancel it in Plan first if this is wrong.`)
      setScanOrder(null)
      return
    }
    // 3) On hold — must be released from hold in the Plan tab before it can ship.
    const holdMatch = awbOrders.find(o => isHeld(o))
    if (holdMatch) {
      beepError()
      setScanError(`AWB ${awb} is On Hold — release it from hold in the Plan tab before dispatching.`)
      setScanOrder(null)
      return
    }

    const allMatches = awbOrders.filter(o => !o.is_cancelled && !o.is_dispatched)
    if (!allMatches.length) {
      beepError()
      setScanError(`No pending order found for AWB ${awb}`)
      setScanOrder(null)
      return
    }
    // Scope to the courier currently being loaded
    const match = scanCourier ? allMatches.find(o => o.courier === scanCourier) : allMatches[0]
    if (!match) {
      const other = allMatches[0].courier
      beepError()
      setScanError(`AWB ${awb} is a ${other} order, but you're loading ${scanCourier}. Switch courier or set this one aside.`)
      setScanOrder(null)
      return
    }
    setScanOrder(match)
    setScanItem('')
  }

  const handleScanItem = async (itemRaw: string) => {
    if (!scanOrder) return
    const scanned = itemRaw.trim()
    if (!scanned) return
    const expected = (scanOrder.barcode_sku || '').trim()

    if (!expected) {
      beepError()
      setScanError(`Order ${scanOrder.order_id} has no mapped barcode SKU. Map it in the SKU Map tab, or use the paste fallback below.`)
      return
    }

    // Item barcode = Master SKU + "-" + sequence number (e.g. "(4)-D-B-WH-DU-1").
    // Master SKU contains hyphens/parens, so escape it and anchor a trailing -<digits>.
    const esc = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const seqMatch = scanned.match(new RegExp(`^${esc}-(\\d+)$`, 'i'))
    const isExact = scanned.toLowerCase() === expected.toLowerCase()
    let isMatch = !!seqMatch || isExact
    let seq = seqMatch ? seqMatch[1] : null

    // New SW box labels carry a running serial (e.g. "SW-00043") that does NOT
    // contain the SKU, so the string match above can't catch them. Resolve the
    // scanned barcode to its packed_unit and accept it when that unit's SKU is the
    // one this order expects. (Old "<SKU>-<seq>" and bare-SKU labels still match above.)
    if (!isMatch) {
      const { data: u } = await supabase.from('packed_units').select('sku').eq('barcode', scanned).maybeSingle()
      if (u && (u.sku || '').trim().toLowerCase() === expected.toLowerCase()) {
        isMatch = true
        const sw = scanned.match(/(\d+)$/)
        seq = sw ? sw[1] : null
      } else if (u) {
        // A real box, but a different SKU than this order needs — clearer message.
        beepError()
        setScanResult({ ok: false, expected, scanned: `${scanned} · ${u.sku}` })
        return
      }
    }

    if (!isMatch) {
      // Wrong / unknown item — block, beep, keep order loaded for a retry.
      beepError()
      setScanResult({ ok: false, expected, scanned })
      return
    }

    // ── Stock gate: validate the scanned piece against warehouse stock ──
    if (stockGateOn) {
      // Fetch every packed_unit with this barcode (array — robust to duplicates).
      const { data: units } = await supabase.from('packed_units').select('id, status, sku').eq('barcode', scanned)
      const rows = units || []

      // HARD BLOCK: this exact piece was already dispatched before — never ship twice.
      if (rows.some(u => u.status === 'dispatched')) {
        beepError()
        setScanError(`${scanned} was already dispatched — this piece has shipped. Not dispatching again.`)
        return
      }

      // A picked piece always dispatches (whether or not the pick gate is on) — flip it.
      const picked = rows.find(u => u.status === 'picked')
      if (picked) {
        await commitDispatch(scanned, seq, picked.id, picked.sku, false)
        return
      }

      const stocked = rows.find(u => u.status === 'stocked')
      if (stocked) {
        if (pickGateOn) {
          // Pick gate ON: an in-stock piece must be picked first. Prompt with a bypass.
          beepError()
          setStockPrompt({ scanned, seq, reason: `${scanned} is in stock but not picked yet. Pick it from its column first — or bypass.`, pickBypassId: stocked.id, pickBypassSku: stocked.sku })
          return
        }
        // Pick gate OFF: dispatch the stocked piece directly (pre-picking behaviour).
        await commitDispatch(scanned, seq, stocked.id, stocked.sku, false)
        return
      }

      // Not in the system at all, or in another status → move-to-stock / force path (direct dispatch).
      const reason = rows.length === 0
        ? `${scanned} isn't in the system. If it's real stock, move it in & dispatch — or force dispatch.`
        : rows[0].status === 'packed'
          ? `${scanned} is packed but was never stocked in. Going out now? Move it to stock & dispatch — or force dispatch.`
          : `${scanned} is "${rows[0].status}", not stocked. Move it to stock & dispatch, or force dispatch.`
      beepError()
      setStockPrompt({ scanned, seq, reason })
      return
    }

    // Stock gate OFF — dispatch and softly deduct a matching stocked unit (no block).
    await commitDispatch(scanned, seq, null, null, false)
  }

  // Commit the dispatch: guard against double-dispatch, flip the packed_unit to
  // dispatched, show live confirmation, log, update local state, advance.
  // deductId: specific stocked unit id to flip (gate ON). deductSku: its SKU (for remaining count).
  // When deductId is null and not forced, soft-flips any stocked unit matching the scanned barcode.
  const commitDispatch = async (scanned: string, seq: string | null, deductId: string | null, deductSku: string | null, forced: boolean) => {
    if (!scanOrder) return
    const now = new Date().toISOString()
    const { data: updated, error } = await supabase.from('dispatch_orders').update({
      is_dispatched: true,
      dispatched_at: now,
      scan_verified: true,
      scan_verified_at: now,
      scanned_barcode: scanned,
    }).eq('id', scanOrder.id).eq('is_dispatched', false).select()

    if (error || !updated || updated.length === 0) {
      beepError()
      setScanResult(null)
      setForcePrompt(null)
      setScanError(`That order was already dispatched — not counting it again.`)
      return
    }

    // Flip the warehouse unit stocked -> dispatched.
    let deductedSku: string | null = null
    if (deductId) {
      // Gate ON: flip the specific matched unit (picked in the normal path, or stocked when bypassed).
      await supabase.from('packed_units').update({ status: 'dispatched', dispatched_at: now }).eq('id', deductId).in('status', ['picked', 'stocked'])
      deductedSku = deductSku
    } else if (!forced) {
      // Gate OFF soft path: flip any stocked unit with this barcode (mirrors reconcile SQL).
      const { data: flipped } = await supabase.from('packed_units').update({ status: 'dispatched', dispatched_at: now }).eq('barcode', scanned).eq('status', 'stocked').select('sku')
      if (flipped && flipped.length > 0) deductedSku = flipped[0].sku
    }

    // Live confirmation: show remaining stocked count for the SKU we just deducted.
    if (deductedSku) {
      const { count } = await supabase.from('packed_units').select('id', { count: 'exact', head: true }).eq('sku', deductedSku).eq('status', 'stocked')
      setScanSuccess({ scanned, sku: deductedSku, remaining: count ?? 0 })
    } else {
      setScanSuccess(null)
    }

    logEvent(scanOrder.order_id, 'dispatched', `${forced ? 'FORCE-dispatched (not in stock)' : 'Scan-verified dispatch'} · ${scanned}${seq ? ` (piece #${seq})` : ''} · AWB ${scanOrder.tracking_number}`)
    recentlyDispatchedRef.current[scanOrder.id] = Date.now()
    setOrders(prev => prev.map(o => o.id === scanOrder.id ? { ...o, is_dispatched: true, dispatched_at: now, scan_verified: true, scan_verified_at: now, scanned_barcode: scanned } : o))

    // Move past instantly — clear and refocus AWB for the next box (effect handles focus).
    setScanOrder(null)
    setScanAwb('')
    setScanItem('')
    setScanResult(null)
    setScanError(null)
    setForcePrompt(null)
    setStockPrompt(null)
  }

  // Override A — "Move to stock & dispatch": piece is real stock missing from the system.
  // Records it as a recovered unit (tagged source='gate_override' for later audit), then dispatches.
  const moveToStockAndDispatch = async (scanned: string, seq: string | null) => {
    const now = new Date().toISOString()
    const sku = (scanOrder?.barcode_sku || '').trim()
    // The box already exists as 'packed' (packed and taken straight to dispatch, never shelved):
    // move THAT box to stocked + dispatched at the same moment. (Inserting a second row with the same
    // barcode is refused by the database, which used to leave the shipped box showing as 'packed'.)
    const { data: existing } = await supabase.from('packed_units').select('id, sku, status').eq('barcode', scanned).maybeSingle()
    if (existing && existing.status === 'packed') {
      const { data: flipped } = await supabase.from('packed_units')
        .update({ status: 'dispatched', stocked_at: now, dispatched_at: now })
        .eq('id', existing.id).eq('status', 'packed').select('id')
      if (flipped && flipped.length) {
        await supabase.from('packed_unit_events').insert({ packed_unit_id: existing.id, barcode: scanned, from_status: 'packed', to_status: 'dispatched', reason: `Stocked & dispatched at End of day · order ${scanOrder?.order_id || '—'}`, actor: user.id })
      }
      await commitDispatch(scanned, seq, null, null, true)
      if (existing.sku) {
        const { count } = await supabase.from('packed_units').select('id', { count: 'exact', head: true }).eq('sku', existing.sku).eq('status', 'stocked')
        setScanSuccess({ scanned, sku: existing.sku, remaining: count ?? 0 })
      }
      setStockPrompt(null)
      return
    }
    // Not in the system at all: insert one row, stocked + dispatched at the same moment, tagged as an override recovery.
    const { data: inserted } = await supabase.from('packed_units').insert({
      barcode: scanned,
      sku: sku || null,
      seq: seq ? parseInt(seq) : null,
      status: 'dispatched',
      source: 'gate_override',
      stocked_at: now,
      dispatched_at: now,
      created_by: user.id,
    }).select('id').maybeSingle()
    // Mark the order dispatched (deductId null + forced=true so commitDispatch won't double-flip).
    await commitDispatch(scanned, seq, null, null, true)
    if (inserted && sku) {
      const { count } = await supabase.from('packed_units').select('id', { count: 'exact', head: true }).eq('sku', sku).eq('status', 'stocked')
      setScanSuccess({ scanned, sku, remaining: count ?? 0 })
    }
    setStockPrompt(null)
  }

  // Override B — "Force dispatch": ship without touching stock (logged as forced).
  // Bypass the pick step: dispatch a stocked-but-unpicked piece by flipping it directly.
  // Temporary during pick-flow rollout. Flips the actual stocked unit (no inventory leak).
  const dispatchWithoutPick = async (scanned: string, seq: string | null, unitId: string, sku: string | null) => {
    await commitDispatch(scanned, seq, unitId, sku, false)
    setStockPrompt(null)
  }

  const forceDispatchFromPrompt = async (scanned: string, seq: string | null) => {
    await commitDispatch(scanned, seq, null, null, true)
    setStockPrompt(null)
    setForcePrompt(null)
  }

  const resetScan = () => {
    setScanOrder(null)
    setScanAwb('')
    setScanItem('')
    setScanResult(null)
    setScanError(null)
    setForcePrompt(null)
    setStockPrompt(null)
  }

  // Owner toggles the EOD pick gate on/off; persisted in app_config (shared, survives reload).
  const togglePickGate = async () => {
    const next = !pickGateOn
    setPickGateSaving(true)
    const { error } = await supabase.from('app_config').upsert(
      { key: 'pick_gate_enabled', value: next ? 'true' : 'false', updated_at: new Date().toISOString(), updated_by: user.email },
      { onConflict: 'key' }
    )
    if (error) setPickGateOn(!next) // revert on failure
    else setPickGateOn(next)
    setPickGateSaving(false)
  }

  // Owner toggles the EOD stock gate on/off; persisted in app_config (shared, survives reload).
  const toggleStockGate = async () => {
    const next = !stockGateOn
    setStockGateSaving(true)
    setStockGateOn(next) // optimistic
    const { error } = await supabase.from('app_config').upsert(
      { key: 'stock_gate_enabled', value: next ? 'true' : 'false', updated_at: new Date().toISOString(), updated_by: user.email },
      { onConflict: 'key' }
    )
    if (error) setStockGateOn(!next) // revert on failure
    setStockGateSaving(false)
  }

  // ── Courier dispatch-day stats (for scan-out selector) ──
  const courierDayStats = (c: Courier) => {
    const eodToday = new Date().toISOString().split('T')[0]
    const plannedList = orders.filter(o => o.courier === c && o.plan_decision === 'scheduled' && o.scheduled_date === eodToday && !o.is_cancelled)
    const planned = plannedList.length
    const dispatched = plannedList.filter(o => o.is_dispatched && o.dispatched_at && o.dispatched_at.startsWith(eodToday)).length
    return { planned, dispatched }
  }

  // ── Current open batch for a courier (derived from DB-backed orders) ──
  // Batch = scan-verified, dispatched, NOT-yet-manifested pieces for the courier.
  // Survives reload (rebuilt from orders) and courier-switching (per-courier).
  // Start of "today" in IST (Asia/Kolkata, UTC+5:30) as an ISO instant, for date scoping.
  const istTodayStartISO = () => {
    const now = new Date()
    // shift to IST, zero the clock, shift back to UTC instant
    const ist = new Date(now.getTime() + 5.5 * 3600 * 1000)
    ist.setUTCHours(0, 0, 0, 0)
    return new Date(ist.getTime() - 5.5 * 3600 * 1000).toISOString()
  }
  const openPieces = (c: Courier | null) => {
    if (!c) return []
    return orders.filter(o => o.courier === c && o.is_dispatched && o.scan_verified && !o.manifested_at && !o.is_cancelled)
  }
  // Today's batch: dispatched today (IST). Older stragglers handled separately.
  // Compare as Date instants — Supabase returns "...  +00" (space) vs ISO "...T...Z",
  // which breaks raw string comparison at index 10 (space < 'T').
  const currentBatch = (c: Courier | null) => {
    const start = new Date(istTodayStartISO()).getTime()
    return openPieces(c)
      .filter(o => o.dispatched_at != null && new Date(o.dispatched_at).getTime() >= start)
      .sort((a, b) => (b.scan_verified_at || '').localeCompare(a.scan_verified_at || ''))
  }
  // Older un-manifested pieces: dispatched before today (IST), still open.
  const olderBatch = (c: Courier | null) => {
    const start = new Date(istTodayStartISO()).getTime()
    return openPieces(c)
      .filter(o => o.dispatched_at != null && new Date(o.dispatched_at).getTime() < start)
      .sort((a, b) => (a.dispatched_at || '').localeCompare(b.dispatched_at || ''))
  }

  // ── Generate + print dispatch manifest, then stamp manifested_at to close the batch ──
  const generateManifest = async (c: Courier, pieces?: DBOrder[]) => {
    const list = [...(pieces ?? currentBatch(c))].sort((a, b) => (a.tracking_number || '').localeCompare(b.tracking_number || ''))
    if (!list.length) return
    const now = new Date()
    const dateStr = now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    const timeStr = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
    const totalPcs = list.reduce((s, o) => s + (o.qty || 1), 0)
    const pad = (n: number) => String(n).padStart(2, '0')
    const courierCode = c === 'Delhivery' ? 'DL' : c === 'Bluedart' ? 'BD' : c === 'Shiprocket' ? 'SR' : String(c).slice(0, 2).toUpperCase()
    const manifestId = `MF-${courierCode}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const rows = list.map((o, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td class="mono">${esc(o.tracking_number)}</td>
      <td class="mono">${esc(manifestId)}</td>
    </tr>`).join('')

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Dispatch Manifest — ${esc(c)} — ${dateStr}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif; color: #111; margin: 32px; font-size: 12px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 12px; margin-bottom: 4px; }
  .brand { font-size: 18px; font-weight: 700; }
  .brand small { display: block; font-size: 11px; font-weight: 400; color: #555; margin-top: 3px; line-height: 1.4; }
  .meta { text-align: right; font-size: 12px; line-height: 1.6; }
  .meta .courier { font-size: 16px; font-weight: 700; }
  h1 { font-size: 14px; margin: 18px 0 10px; letter-spacing: 0.04em; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f3f3f3; font-size: 11px; text-transform: uppercase; letter-spacing: 0.03em; }
  td.num { text-align: center; width: 34px; color: #666; }
  td.mono, th.mono { font-family: 'SF Mono', Menlo, Consolas, monospace; font-size: 11px; }
  tfoot td { font-weight: 700; background: #fafafa; }
  .sign { display: flex; gap: 40px; margin-top: 48px; }
  .sign .box { flex: 1; }
  .sign .line { border-top: 1px solid #111; margin-top: 44px; padding-top: 6px; font-size: 11px; color: #555; }
  .sign .field { font-size: 11px; color: #555; margin-top: 10px; }
  @media print { body { margin: 12mm; } button { display: none; } }
  .printbtn { position: fixed; top: 12px; right: 12px; padding: 8px 16px; background: #111; color: #fff; border: none; border-radius: 6px; font-size: 13px; cursor: pointer; }
</style></head>
<body>
  <button class="printbtn" onclick="window.print()">Print</button>
  <div class="head">
    <div class="brand">Honey Touch · Sabi Wabi Innovations LLP
      <small>Pickup: Sabi Wabi Ventures, Survey No. 72, Kalyan, 421301 · 8999198256</small>
    </div>
    <div class="meta">
      <div class="courier">${esc(c)}</div>
      <div>${dateStr}</div>
      <div>Generated ${timeStr}</div>
      <div style="margin-top:5px;font-weight:700;font-family:'SF Mono',Menlo,Consolas,monospace;">${esc(manifestId)}</div>
    </div>
  </div>
  <h1>DISPATCH MANIFEST</h1>
  <table>
    <thead><tr><th class="num">#</th><th>AWB / Tracking ID</th><th>Manifest ID</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="3">Total shipments: ${list.length} &nbsp;·&nbsp; Total pieces: ${totalPcs}</td></tr></tfoot>
  </table>
  <div class="sign">
    <div class="box"><div class="line">Handed over by (Warehouse)</div><div class="field">Name &amp; Signature</div></div>
    <div class="box"><div class="line">Received by (${esc(c)} Pickup Executive)</div><div class="field">Name · Signature · Date &amp; Time</div></div>
  </div>
</body></html>`

    const w = window.open('', '_blank')
    if (!w) { alert('Allow pop-ups to print the manifest.'); return }
    w.document.write(html)
    w.document.close()
    w.focus()
    // Close the batch: stamp manifested_at so these pieces leave the open batch.
    const manifestedNow = new Date().toISOString()
    const ids = list.map(o => o.id)
    await supabase.from('dispatch_orders').update({ manifested_at: manifestedNow }).in('id', ids)
    setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, manifested_at: manifestedNow } : o))
  }

  // Auto-sync tracking: when an admin/owner opens the Dispatched tab and the last sync is
  // stale (>1h), run it once automatically. Throttled via localStorage so a reload doesn't
  // re-trigger; reset when leaving the tab so a later revisit can sync again.
  const AUTO_SYNC_STALE_MS = 60 * 60 * 1000
  useEffect(() => {
    if (tab !== 'dispatched') { autoSyncedRef.current = false; return }
    if (autoSyncedRef.current || trackingLoading) return
    if (!(isOwner || effectiveAccess.can_users)) return
    if (!trackOrders.length) return
    const stale = !trackingLastSync || (Date.now() - trackingLastSync.getTime() > AUTO_SYNC_STALE_MS)
    if (!stale) return
    autoSyncedRef.current = true
    void syncTracking()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, trackOrders, trackingLastSync, trackingLoading, isOwner, effectiveAccess.can_users])

  // ── Sync tracking (courier engine lives in @/lib/tracking) ──
  const syncTracking = async () => {
    // Skip orders already delivered (status never changes after delivery)
    const toTrack = trackOrders.filter(o => o.tracking_number && o.tracking_status !== 'delivered' && o.tracking_status !== 'rto')
    if (!toTrack.length) { const _n = new Date(); setTrackingLastSync(_n); try { localStorage.setItem('dl_track_sync', _n.toISOString()) } catch {}; return }
    setTrackingLoading(true)
    setTrackingProgress({ done: 0, total: toTrack.length })
    let results: Record<string, TrackResult> = {}

    try {
      results = await fetchTracking(
        toTrack.map(o => ({ id: o.id, awb: o.tracking_number!, courier: o.courier })),
        (justDone) => setTrackingProgress(p => p ? { ...p, done: Math.min(p.done + justDone, p.total) } : p),
      )
    } catch (e) { console.error('Tracking sync failed:', e) }

    // Persist results to DB so status survives page reloads
    const syncedAt = new Date().toISOString()
    const updates = Object.entries(results)
    if (updates.length) {
      const normAwb = (v: string | null | undefined) => (v || '').trim().replace(/\.0+$/, '')
      await Promise.all(updates.map(async ([awb, t]) => {
        const order = trackOrders.find(o => normAwb(o.tracking_number) === normAwb(awb))
        if (!order) return
        // Suspected lost: still moving/booked (never delivered, not RTO/NDR) but
        // stuck ≥14 days since dispatch. Flags for human review — never auto-marks lost.
        const STUCK_DAYS = 14
        const inFlight = ['in_transit', 'picked_up', 'booked', 'unknown'].includes(t.status)
        let suspectedPatch: Record<string, unknown> = {}
        if (inFlight && order.dispatched_at && !order.suspected_lost && order.tracking_status !== 'lost') {
          const days = (Date.now() - new Date(order.dispatched_at).getTime()) / 86400000
          if (days >= STUCK_DAYS) {
            suspectedPatch = { suspected_lost: true, suspected_lost_at: syncedAt }
            logEvent(order.order_id, 'note', `Suspected lost — no delivery ${Math.floor(days)} days after dispatch`, `${order.courier} · ${t.label}`)
          }
        }
        await supabase.from('dispatch_orders').update({
          tracking_status: t.status,
          tracking_label: t.label,
          tracking_last_update: t.lastUpdate,
          tracking_synced_at: syncedAt,
          ...suspectedPatch,
          ...(t.status === 'delivered' && order.tracking_status !== 'delivered'
            ? { delivered_at: t.lastUpdate ? new Date(t.lastUpdate).toISOString() : syncedAt }
            : {}),
        }).eq('id', order.id)
        // Log a timeline event only when the status genuinely changed (avoids spam on every sync).
        if (order.tracking_status !== t.status) {
          logEvent(order.order_id, 'tracking', t.label, `${order.courier} · ${t.lastUpdate || 'updated'}`)
        }
        // Auto-capture the Bluedart reverse AWB: when a forward AWB is RTO and the
        // response carried a NewWaybillNo, upsert a return row pre-filled with the
        // reverse tracking id so the reverse leg auto-tracks (no manual entry).
        if (t.status === 'rto' && t.reverseAwb) {
          const { data: existing } = await supabase.from('returns')
            .select('id, reverse_tracking_id').eq('order_id', order.order_id).maybeSingle()
          if (!existing) {
            await supabase.from('returns').insert({
              order_id: order.order_id, source: 'rto_auto', return_type: 'rto',
              reason: 'Returned to origin (courier RTO)',
              barcode: order.scanned_barcode || null,
              reverse_tracking_id: t.reverseAwb, reverse_courier: 'Bluedart',
              created_by_email: user?.email ?? null, updated_at: syncedAt,
            })
            logEvent(order.order_id, 'return', `RTO reverse AWB captured · ${t.reverseAwb}`, 'Bluedart')
          } else if (!existing.reverse_tracking_id) {
            // Return exists but has no reverse AWB yet — fill it in (don't overwrite a manual one).
            await supabase.from('returns').update({
              reverse_tracking_id: t.reverseAwb, reverse_courier: 'Bluedart', updated_at: syncedAt,
            }).eq('id', existing.id)
            logEvent(order.order_id, 'return', `RTO reverse AWB captured · ${t.reverseAwb}`, 'Bluedart')
          }
        }
      }))
      setOrders(prev => prev.map(o => {
        // Match the normalized key so rows whose stored AWB has a trailing .0/space still update.
        const key = o.tracking_number ? Object.keys(results).find(k => normAwb(k) === normAwb(o.tracking_number)) : undefined
        const t = key ? results[key] : undefined
        return t ? { ...o, tracking_status: t.status, tracking_label: t.label, tracking_last_update: t.lastUpdate, tracking_synced_at: syncedAt } : o
      }))
      // The Dispatched table renders from dispWindowOrders (and tracking from trackOrders),
      // not from `orders`. Patch those same arrays directly so the Status column updates now.
      const patch = (list: DBOrder[]) => list.map(o => {
        const key = o.tracking_number ? Object.keys(results).find(k => normAwb(k) === normAwb(o.tracking_number)) : undefined
        const t = key ? results[key] : undefined
        return t ? { ...o, tracking_status: t.status, tracking_label: t.label, tracking_last_update: t.lastUpdate, tracking_synced_at: syncedAt } : o
      })
      setDispWindowOrders(prev => patch(prev))
      setTrackOrders(prev => patch(prev))
    }
    setTrackingData(results)
    const _now = new Date(); setTrackingLastSync(_now); try { localStorage.setItem('dl_track_sync', _now.toISOString()) } catch {}
    setTrackingLoading(false)
    setTrackingProgress(null)
  }

  // ── Unfulfillable by SKU (partial or full) ──
  const handleUnfulfillableSku = async () => {
    if (!unfulfillableSku || !allocationPreview) return
    const now = new Date().toISOString()

    // Mark unfulfillable orders
    if (allocationPreview.unfulfillable.length > 0) {
      const unfulfillableIds = allocationPreview.unfulfillable.map(o => o.id)
      await supabase.from('dispatch_orders').update({
        plan_decision: 'unfulfillable',
        unfulfillable_reason: unfulfillableReason,
        unfulfillable_note: unfulfillableNote.trim() || null,
        updated_at: now,
      }).in('id', unfulfillableIds)
      setOrders(prev => prev.map(o => unfulfillableIds.includes(o.id) ? {
        ...o, plan_decision: 'unfulfillable',
        unfulfillable_reason: unfulfillableReason,
        unfulfillable_note: unfulfillableNote.trim() || null,
      } : o))
    }

    // Log events for unfulfillable orders
    if (allocationPreview && allocationPreview.unfulfillable.length > 0) {
      for (const o of allocationPreview.unfulfillable) {
        logEvent(o.order_id, 'unfulfillable', `Marked Unfulfillable · ${unfulfillableReason}`, unfulfillableNote.trim() || undefined)
      }
    }
    // Set the STICKY per-SKU flag so future imports of this SKU auto-go unfulfillable
    // and it drops out of the picklist. Cleared later via "Mark fulfillable" in Plan.
    await supabase.from('sku_unfulfillable').upsert({
      sku: unfulfillableSku, reason: unfulfillableReason, note: unfulfillableNote.trim() || null,
      active: true, set_by: user.email, set_at: now, cleared_by: null, cleared_at: null,
    }, { onConflict: 'sku' })
    setFlaggedSkus(prev => ({ ...prev, [unfulfillableSku]: { reason: unfulfillableReason, note: unfulfillableNote.trim() || null, set_by: user.email ?? null, set_at: now } }))

    setUnfulfillableSku(null)
    setUnfulfillableReason('Not ready')
    setUnfulfillableNote('')
    setAvailableQty('')
    setAllocationPreview(null)
  }

  // Clear the sticky flag: mark a SKU fulfillable again. Returns its auto/marked
  // unfulfillable orders to 'undecided' with a note, and un-flags the SKU.
  const markSkuFulfillable = async (sku: string) => {
    const now = new Date().toISOString()
    await supabase.from('sku_unfulfillable').update({ active: false, cleared_by: user.email, cleared_at: now }).eq('sku', sku)
    const affected = orders.filter(o => (o.barcode_sku === sku || o.sku === sku) && o.plan_decision === 'unfulfillable' && !o.is_cancelled && !o.is_dispatched)
    const ids = affected.map(o => o.id)
    if (ids.length > 0) {
      await supabase.from('dispatch_orders').update({ plan_decision: 'undecided', unfulfillable_reason: null, unfulfillable_note: null, updated_at: now }).in('id', ids)
      setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, plan_decision: 'undecided', unfulfillable_reason: null, unfulfillable_note: null } : o))
      for (const o of affected) logEvent(o.order_id, 'undecided', `SKU marked fulfillable · returned to undecided`)
    }
    setFlaggedSkus(prev => { const n = { ...prev }; delete n[sku]; return n })
  }

  // ── Review: save target date ──
  const saveTargetDate = async (orderId: string) => {
    const date = targetDates[orderId]
    if (!date) return
    setSavingReview(orderId)
    // Only update target_dispatch_date — keep plan_decision as unfulfillable
    // scheduled_date is set separately when manager approves for dispatch
    await supabase.from('dispatch_orders').update({
      target_dispatch_date: date,
      updated_at: new Date().toISOString()
    }).eq('id', orderId)
    const order = orders.find(o => o.id === orderId)
    if (order) {
      const dateLabel = new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
      logEvent(order.order_id, 'target_set', `Target dispatch date set to ${dateLabel}`)
    }
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, target_dispatch_date: date } : o))
    setSavingReview(null)
    await loadOrders()
  }

  // ── Review: approve unfulfillable for dispatch on target date ──
  const approveForDispatch = async (orderId: string) => {
    const order = orders.find(o => o.id === orderId)
    if (!order?.target_dispatch_date) return
    await supabase.from('dispatch_orders').update({
      plan_decision: 'scheduled',
      scheduled_date: order.target_dispatch_date,
      updated_at: new Date().toISOString(),
    }).eq('id', orderId)
    const dateLabel = new Date(order.target_dispatch_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    logEvent(order.order_id, 'scheduled', `Approved for dispatch on ${dateLabel} from Review`)
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, plan_decision: 'scheduled', scheduled_date: order.target_dispatch_date } : o))
  }

  // ── Review: cancel from review ──
  const cancelFromReview = async (orderId: string) => {
    const now = new Date().toISOString()
    const order = orders.find(o => o.id === orderId)
    await supabase.from('dispatch_orders').update({ is_cancelled: true, manual_cancelled: true, manual_cancelled_at: now, updated_at: now }).eq('id', orderId)
    if (order) logEvent(order.order_id, 'cancelled', 'Order cancelled from Review tab')
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, is_cancelled: true, manual_cancelled: true } : o))
  }

  // ── EOD ──
  const parseShypassist = () => {
    const lines = shypassistText.trim().split('\n').filter(l => l.trim())
    if (lines.length < 2) return

    // Build AWB -> SKU map from Shypassist — normalise: strip .0 decimals, trim whitespace
    const shypassistAwbs = new Map<string, string>() // awb -> sku
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split('\t')
      if (cols.length < 3) continue
      const sku = cols[0].trim()
      const awb = cols[2].trim().replace(/\.0+$/, '')
      if (awb) shypassistAwbs.set(awb, sku)
    }

    // Today's scheduled orders
    const eodToday = new Date().toISOString().split('T')[0]
    const toDispatch = orders.filter(o =>
      o.plan_decision === 'scheduled' &&
      o.scheduled_date === eodToday &&
      !o.is_cancelled &&
      !o.is_dispatched
    )

    const matched: Array<{ orderId: string; platformOrderId: string; sku: string; awb: string; customerName: string }> = []
    const unmatched: Array<{ orderId: string; sku: string; customerName: string; storedAwb: string | null }> = []

    toDispatch.forEach(order => {
      // Normalise stored tracking number the same way
      const storedAwb = order.tracking_number?.trim().replace(/\.0+$/, '') || null
      if (storedAwb && shypassistAwbs.has(storedAwb)) {
        const shypassistSku = shypassistAwbs.get(storedAwb) || order.sku
        matched.push({ orderId: order.id, platformOrderId: order.order_id, sku: shypassistSku, awb: storedAwb, customerName: order.customer_name })
      } else {
        unmatched.push({ orderId: order.id, sku: order.sku, customerName: order.customer_name, storedAwb })
      }
    })

    setEodMatchResult({ matched, unmatched })
    setShowEodConfirm(true)
  }

  const confirmEOD = async () => {
    if (!eodMatchResult) return
    const now = new Date().toISOString()
    // Tally how many pieces per barcode_sku are being dispatched in this batch,
    // so we can deduct that quantity from stock (paste flow has no per-piece scan).
    const dispatchBySku: Record<string, number> = {}
    for (const m of eodMatchResult.matched) {
      await supabase.from('dispatch_orders').update({
        is_dispatched: true,
        dispatched_at: now,
        tracking_number: m.awb,
        sku: m.sku,
        scanned_barcode: m.sku,
      }).eq('id', m.orderId)
      logEvent(m.platformOrderId, 'dispatched', `Dispatched · AWB ${m.awb}`)
      // Resolve the packed SKU (master) from the order for stock deduction.
      const ord = orders.find(o => o.id === m.orderId)
      const psku = (ord?.barcode_sku || '').trim()
      if (psku) dispatchBySku[psku] = (dispatchBySku[psku] || 0) + 1
    }

    // Soft FIFO deduction: for each SKU, flip up to N oldest 'stocked' units to dispatched.
    // Quantity-based (paste flow doesn't know which exact piece) — keeps counts accurate.
    for (const [psku, qty] of Object.entries(dispatchBySku)) {
      const { data: avail } = await supabase
        .from('packed_units')
        .select('id')
        .eq('sku', psku)
        .eq('status', 'stocked')
        .order('stocked_at', { ascending: true, nullsFirst: true })
        .limit(qty)
      const ids = (avail || []).map(u => u.id)
      if (ids.length > 0) {
        await supabase.from('packed_units')
          .update({ status: 'dispatched', dispatched_at: now })
          .in('id', ids)
          .eq('status', 'stocked')
      }
    }

    await loadOrders()
    setShowEodConfirm(false)
    setEodDone(true)
  }

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)
  const handleSignOut = async () => { await supabase.auth.signOut(); window.location.href = '/login' }



  // ── Search results ──
  const searchMatch = useCallback((o: DBOrder, q: string) =>
    o.order_id.toLowerCase().includes(q) ||
    o.customer_name.toLowerCase().includes(q) ||
    o.sku.toLowerCase().includes(q) ||
    (o.tracking_number ? o.tracking_number.toLowerCase().includes(q) : false) ||
    (o.scanned_barcode ? o.scanned_barcode.toLowerCase().includes(q) : false) ||
    (o.lr_number ? o.lr_number.toLowerCase().includes(q) : false) ||
    (o.pincode ? o.pincode.includes(q) : false), [])
  const searchTerms = useMemo(() => searchQuery.split(',').map(t => t.trim()).filter(t => t.length >= 3), [searchQuery])
  // Universal search hits the DATABASE (not just the in-memory active-orders subset), so it finds
  // ANY order — including dispatched/delivered ones that aren't loaded in memory.
  const [searchResults, setSearchResults] = useState<DBOrder[]>([])
  // Find: frames, boxes and SKUs matched by the same top search (single term only).
  type UnitHits = { frames: { barcode: string; shape: string | null; size: string | null; status: string }[]; boxes: { barcode: string; sku: string; status: string; column_code: string | null }[]; skus: { sku: string; descr: string | null }[] }
  const [unitHits, setUnitHits] = useState<UnitHits>({ frames: [], boxes: [], skus: [] })
  const [findTarget, setFindTarget] = useState<FindTarget | null>(null)
  const unitCount = unitHits.frames.length + unitHits.boxes.length + unitHits.skus.length
  useEffect(() => {
    const q = searchQuery.trim().replace(/[,()%]/g, ' ').trim()
    if (searchQuery.includes(',') || q.length < 3) { setUnitHits({ frames: [], boxes: [], skus: [] }); return }
    let cancelled = false
    const h = setTimeout(async () => {
      const [fr, bx, sk] = await Promise.all([
        supabase.from('pieces').select('barcode,shape,size,status').ilike('barcode', `%${q}%`).order('barcode').limit(6),
        supabase.from('packed_units').select('barcode,sku,status,column_code').ilike('barcode', `%${q}%`).order('barcode').limit(6),
        supabase.from('packed_skus').select('sku,descr').or(`sku.ilike.%${q}%,descr.ilike.%${q}%`).order('sku').limit(5),
      ])
      if (!cancelled) setUnitHits({ frames: (fr.data as UnitHits['frames']) || [], boxes: (bx.data as UnitHits['boxes']) || [], skus: (sk.data as UnitHits['skus']) || [] })
    }, 250)
    return () => { cancelled = true; clearTimeout(h) }
  }, [searchQuery, supabase])
  const openOrderById = async (orderId: string) => {
    const { data } = await supabase.from('dispatch_orders').select('*').eq('order_id', orderId).limit(1).maybeSingle()
    if (data) { setFindTarget(null); setHistoryOrder(data as DBOrder) }
  }
  const unitStatus = (s: string) => ({ stocked: 'In stock', packed: 'Packed', picked: 'Picked', dispatched: 'Dispatched', fba: 'At FBA', rto: 'Came back', void: 'Void', coated: 'Coated', returned: 'In repair', scrapped: 'Scrapped' } as Record<string, string>)[s] || s
  // One list of Find rows, used by both the desktop dropdown and the phone search.
  const findRows = (close: () => void, mono: React.CSSProperties) => {
    const group = (label: string) => <div style={{ padding: '8px 14px 4px', fontSize: 10.5, fontWeight: 700, letterSpacing: '.06em', color: 'var(--text3)', textTransform: 'uppercase' as const }}>{label}</div>
    const row = (key: string, t: FindTarget, main: string, sub: string, tag?: string) => (
      <button key={key} onMouseDown={e => e.preventDefault()} onClick={() => { setFindTarget(t); close() }}
        style={{ width: '100%', padding: '9px 14px', background: 'none', border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left' as const, display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ ...mono, fontWeight: 700 }}>{main}</div>
          <div style={{ fontSize: 12, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{sub}</div>
        </div>
        {tag && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text2)', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: '1px 7px', flexShrink: 0 }}>{tag}</span>}
      </button>
    )
    return (
      <>
        {unitHits.frames.length > 0 && <>{group('Frames')}{unitHits.frames.map(f => row('f' + f.barcode, { kind: 'frame', key: f.barcode }, f.barcode, [f.shape, f.size].filter(Boolean).join(' · ') || 'Frame', f.status === 'packed' ? 'In a box' : unitStatus(f.status)))}</>}
        {unitHits.boxes.length > 0 && <>{group('Boxes')}{unitHits.boxes.map(b => row('b' + b.barcode, { kind: 'box', key: b.barcode }, b.barcode, b.sku, b.status === 'stocked' && b.column_code ? `In stock · ${b.column_code}` : unitStatus(b.status)))}</>}
        {unitHits.skus.length > 0 && <>{group('SKUs')}{unitHits.skus.map(k => row('k' + k.sku, { kind: 'sku', key: k.sku }, k.sku, k.descr || 'SKU', 'Stock'))}</>}
        {unitCount > 0 && searchResults.length > 0 && group('Orders')}
      </>
    )
  }
  useEffect(() => {
    if (!searchTerms.length) { setSearchResults([]); return }
    let cancelled = false
    const h = setTimeout(async () => {
      const esc = (t: string) => t.replace(/[,()]/g, ' ').trim()
      const all: DBOrder[] = []
      const seen = new Set<string>()
      for (const term of searchTerms.slice(0, 5)) {
        const q = esc(term); if (q.length < 3) continue
        const { data } = await supabase.from('dispatch_orders').select('*')
          .or(`order_id.ilike.%${q}%,customer_name.ilike.%${q}%,sku.ilike.%${q}%,tracking_number.ilike.%${q}%,scanned_barcode.ilike.%${q}%,lr_number.ilike.%${q}%,pincode.ilike.%${q}%`)
          .limit(50)
        for (const o of (data || []) as DBOrder[]) { if (!seen.has(o.id)) { seen.add(o.id); all.push(o) } }
      }
      if (!cancelled) setSearchResults(all.slice(0, 50))
    }, 250)
    return () => { cancelled = true; clearTimeout(h) }
  }, [searchTerms, supabase])
  const notFoundTerms = useMemo(() => {
    if (searchTerms.length < 2) return []
    return searchTerms.filter(t => { const q = t.toLowerCase(); return !searchResults.some(o => searchMatch(o, q)) })
  }, [searchResults, searchTerms, searchMatch])

  // ── Computed ──
  const today = new Date().toISOString().split('T')[0]
  // An order is HELD if either the plan decision OR the customer confirmation says hold.
  // Unifies supply-hold (plan_decision) and customer-hold (confirmation_status) so a held
  // order behaves consistently — shown as Hold, blocked from dispatch — regardless of which
  // flag carries it (guards against drift between the two, e.g. a CallLens hold whose
  // plan_decision later got reset to scheduled by a reschedule/import).
  const isHeld = useCallback((o: DBOrder) => (o.plan_decision === 'hold' || o.confirmation_status === 'hold') && !o.is_cancelled && !o.is_dispatched, [])
  const activeOrders = useMemo(() => orders.filter(o => !o.is_cancelled && !o.is_dispatched), [orders])
  // "Needed" per barcode-SKU = active, not-yet-dispatched orders competing for that SKU.
  const neededBySku = useMemo(() => {
    const m: Record<string, number> = {}
    for (const o of activeOrders) { const k = (o.barcode_sku || '').trim(); if (k) m[k] = (m[k] || 0) + 1 }
    return m
  }, [activeOrders])

  // Packed stock keyed by PLATFORM sku (the demand matrix uses platform sku).
  // Resolve each platform sku to its barcode_sku via orders, then read stockBySku.
  const stockByPlatformSku = useMemo(() => {
    const platToBar: Record<string, string> = {}
    for (const o of orders) { if (o.sku && o.barcode_sku) platToBar[o.sku] = o.barcode_sku }
    const m: Record<string, number> = {}
    for (const [plat, bar] of Object.entries(platToBar)) {
      const st = stockBySku[bar]
      if (st !== undefined) m[plat] = st
    }
    return m
  }, [orders, stockBySku])
  const cancelledOrders = useMemo(() => orders.filter(o => o.is_cancelled), [orders])

  // Qty of each platform SKU committed in the picklist (scheduled + manager-dated
  // unfulfillable). Used to net down the Upcoming Demand stock column so it shows
  // stock REMAINING after the picklist is fulfilled.
  const picklistCommittedBySku = useMemo(() => {
    const m: Record<string, number> = {}
    for (const o of orders) {
      if (o.is_cancelled || o.is_dispatched) continue
      const inPicklist = (o.plan_decision === 'scheduled' && !!o.scheduled_date) ||
        (o.plan_decision === 'unfulfillable' && o.target_dispatch_date)
      if (inPicklist) m[o.sku] = (m[o.sku] || 0) + o.qty
    }
    return m
  }, [orders])

  // Unique scheduled dates for dispatch date filter
  // Live days-left to the effective dispatch deadline:
  //   (promise_date − today) − transit_days − 1-day buffer.
  // Computed every render from today's date, so it counts down daily.
  // Falls back to the stored days_left column only if promise_date is missing.
  const displayDaysLeft = (o: { promise_date?: string | null; transit_days?: number; days_left?: number | null }): number | null => {
    if (o.promise_date) {
      const promise = new Date(o.promise_date + 'T00:00:00')
      const now = new Date(today + 'T00:00:00')
      const daysToPromise = Math.round((promise.getTime() - now.getTime()) / 86400000)
      return daysToPromise - (o.transit_days ?? 0) - 1
    }
    return o.days_left === null || o.days_left === undefined ? null : o.days_left - 1
  }

  // Delivery-column timeliness: one source of truth for the cell, the sort, and the filter.
  // bucket: 'early' | 'ontime' | 'late' | 'overdue' | 'inflight' | 'rto' | 'none'
  // sortVal: higher = worse (most overdue/late at top when sorted desc).
  const deliveryTimeliness = (o: DBOrder): { bucket: string; sortVal: number } => {
    const liveStatus = (o.tracking_number && trackingData[o.tracking_number]?.status) || o.tracking_status || null
    if (!o.promise_date) return { bucket: 'none', sortVal: -1e9 }
    const promise = new Date(o.promise_date + 'T00:00:00').getTime()
    if (liveStatus === 'rto') return { bucket: 'rto', sortVal: 1e8 }
    if (liveStatus === 'delivered') {
      const delivered = o.tracking_last_update ? new Date(o.tracking_last_update).getTime() : null
      if (delivered === null) return { bucket: 'ontime', sortVal: 0 }
      const lateDays = Math.round((delivered - promise) / 86400000)
      if (lateDays < 0) return { bucket: 'early', sortVal: lateDays }   // negative → sorts low (best)
      if (lateDays === 0) return { bucket: 'ontime', sortVal: 0 }
      return { bucket: 'late', sortVal: 1000 + lateDays }               // late outranks in-flight
    }
    // Not yet delivered: in-flight; overdue if past promise.
    const daysLeft = Math.round((promise - new Date(today + 'T00:00:00').getTime()) / 86400000)
    if (daysLeft < 0) return { bucket: 'overdue', sortVal: 500 + Math.abs(daysLeft) }
    return { bucket: 'inflight', sortVal: -daysLeft }
  }

  // Active, still-undecided orders whose deadline has already passed (unplanned backlog).
  const overdueCount = useMemo(() =>
    activeOrders.filter(o => o.plan_decision !== 'hold' && o.plan_decision !== 'scheduled').filter(o => {
      const d = displayDaysLeft(o); return d !== null && d < 0
    }).length, [activeOrders]) // eslint-disable-line react-hooks/exhaustive-deps

  // Live urgency tier, derived from live days-left (same thresholds as the importer).
  // Falls back to the stored urgency if no promise date / days-left is available.
  const liveUrgency = (o: { promise_date?: string | null; transit_days?: number; days_left?: number | null; urgency?: UrgencyTier | null }): UrgencyTier | null => {
    const d = displayDaysLeft(o)
    if (d === null) return o.urgency ?? null
    if (d <= 0) return 'CRITICAL'
    if (d <= 2) return 'TODAY'
    if (d === 3) return 'PLAN'
    return 'HOLD'
  }

  // Faceted filtering for the Plan column filters: each filter's options + counts reflect the
  // rows left after the OTHER active column filters (plus the KPI chip and generated toggle),
  // so the values you see always match what filtering by them would actually yield. A filter is
  // excluded from its OWN facet, so all of its still-compatible values stay listed. Selected
  // values are unioned back into each option list below, so you can always deselect them.
  const planFacet = useCallback((except: 'courier' | 'sku' | 'days' | 'dispatchDate' | 'dispatchBy') => {
    let list = [...activeOrders]
    if (activeFilter === 'scheduled') list = list.filter(o => o.plan_decision === 'scheduled')
    else if (activeFilter === 'scheduled_today') list = list.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date === today)
    else if (activeFilter === 'slipped') list = list.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date && o.scheduled_date < today)
    else if (activeFilter === 'hold') list = list.filter(o => isHeld(o))
    else if (activeFilter === 'unfulfillable') list = list.filter(o => o.plan_decision === 'unfulfillable')
    else if (activeFilter === 'undecided') list = list.filter(o => o.plan_decision === 'undecided')
    else if (activeFilter === 'unmapped') list = list.filter(o => !o.barcode_sku)
    else if (activeFilter !== 'ALL') list = list.filter(o => liveUrgency(o) === activeFilter)
    if (except !== 'courier' && courierFilter.size > 0) list = list.filter(o => courierFilter.has(o.courier))
    if (except !== 'sku' && skuFilter.size > 0) list = list.filter(o => skuFilter.has(o.sku))
    if (except !== 'days' && daysFilter.size > 0) list = list.filter(o => daysFilter.has(displayDaysLeft(o) ?? -999))
    if (except !== 'dispatchDate' && dispatchDateFilter.size > 0) list = list.filter(o => dispatchDateFilter.has(o.scheduled_date || 'none'))
    if (except !== 'dispatchBy' && dispatchByFilter.size > 0) list = list.filter(o => dispatchByFilter.has(o.dispatch_by_date || 'none'))
    if (genFilter === 'generated') list = list.filter(o => !!o.dispatch_generated_at)
    else if (genFilter === 'not') list = list.filter(o => !o.dispatch_generated_at)
    return list
  }, [activeOrders, activeFilter, today, courierFilter, skuFilter, daysFilter, dispatchDateFilter, dispatchByFilter, genFilter])
  const skuFacet = useMemo(() => planFacet('sku'), [planFacet])
  const courierFacet = useMemo(() => planFacet('courier'), [planFacet])
  const daysFacet = useMemo(() => planFacet('days'), [planFacet])
  const dispatchDateFacet = useMemo(() => planFacet('dispatchDate'), [planFacet])
  const dispatchByFacet = useMemo(() => planFacet('dispatchBy'), [planFacet])

  const uniqueDispatchDates = useMemo(() => {
    const vals = new Set<string>()
    dispatchDateFacet.forEach(o => vals.add(o.scheduled_date || 'none'))
    dispatchDateFilter.forEach(v => vals.add(v))
    return Array.from(vals).sort()
  }, [dispatchDateFacet, dispatchDateFilter])

  const uniqueDispatchByDates = useMemo(() => {
    const vals = new Set<string>()
    dispatchByFacet.forEach(o => vals.add(o.dispatch_by_date || 'none'))
    dispatchByFilter.forEach(v => vals.add(v))
    return Array.from(vals).sort()
  }, [dispatchByFacet, dispatchByFilter])
  const dispatchedOrders = useMemo(() => orders.filter(o => o.is_dispatched && !o.is_cancelled), [orders])

  // ── Resolve the active date window into [fromISO, toISO] (null = no bound) ──
  const dispWindowRange = useMemo<{ from: string | null; to: string | null }>(() => {
    const now = new Date()
    const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
    if (dispWindow === '7d') { const f = startOfDay(new Date(now.getTime() - 6 * 86400000)); return { from: f.toISOString(), to: null } }
    if (dispWindow === '30d') { const f = startOfDay(new Date(now.getTime() - 29 * 86400000)); return { from: f.toISOString(), to: null } }
    if (dispWindow === 'month') { const f = new Date(now.getFullYear(), now.getMonth(), 1); return { from: f.toISOString(), to: null } }
    // custom
    return {
      from: dispCustomFrom ? new Date(dispCustomFrom + 'T00:00:00').toISOString() : null,
      to: dispCustomTo ? new Date(dispCustomTo + 'T23:59:59').toISOString() : null,
    }
  }, [dispWindow, dispCustomFrom, dispCustomTo])

  // Build the windowed dispatch query (shared by the view fetch + the export).
  const buildDispWindowQuery = useCallback((from: number, to: number) => {
    let q = supabase.from('dispatch_orders').select('*')
      .eq('is_dispatched', true).eq('is_cancelled', false)
      .order('dispatched_at', { ascending: false }).order('id', { ascending: false })
    if (dispWindowRange.from) q = q.gte('dispatched_at', dispWindowRange.from)
    if (dispWindowRange.to) q = q.lte('dispatched_at', dispWindowRange.to)
    return q.range(from, to)
  }, [supabase, dispWindowRange])

  // Load the window (custom needs both dates before it fetches).
  const loadDispWindow = useCallback(async () => {
    if (dispWindow === 'custom' && (!dispCustomFrom || !dispCustomTo)) { setDispWindowOrders([]); return }
    setDispWindowLoading(true)
    setDispPage(0)
    const rows = await fetchAllRows<DBOrder>((from, to) => buildDispWindowQuery(from, to))
    setDispWindowOrders(rows)
    setDispWindowLoading(false)
  }, [dispWindow, dispCustomFrom, dispCustomTo, buildDispWindowQuery])

  // Tracking source — independent of the view window: not delivered/RTO, any age.
  const loadTrackOrders = useCallback(async () => {
    const rows = await fetchAllRows<DBOrder>((from, to) =>
      supabase.from('dispatch_orders').select('*')
        .eq('is_dispatched', true).eq('is_cancelled', false)
        .or('tracking_status.is.null,tracking_status.not.in.("delivered","rto")')
        .not('tracking_number', 'is', null)
        .order('dispatched_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
    setTrackOrders(rows)
  }, [supabase])

  // Refetch whenever the window changes (and once when the dispatched tab is first opened).
  useEffect(() => {
    if (tab === 'dispatched') { loadDispWindow(); loadTrackOrders() }
  }, [tab, loadDispWindow, loadTrackOrders])

  const uniqueDispatchedDates = useMemo(() => {
    const dates = new Set<string>()
    dispWindowOrders.forEach(o => {
      if (o.dispatched_at) dates.add(o.dispatched_at.slice(0, 10))
    })
    return Array.from(dates).sort().reverse() // newest first
  }, [dispWindowOrders])

  const filteredDispatched = useMemo(() => {
    let list = [...dispWindowOrders]
    if (dispatchedSearch.trim().length >= 2) {
      const q = dispatchedSearch.toLowerCase()
      list = list.filter(o =>
        o.order_id.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        o.sku.toLowerCase().includes(q) ||
        (o.tracking_number && o.tracking_number.toLowerCase().includes(q))
      )
    }
    if (dispatchedDateFilter.size > 0) {
      list = list.filter(o => {
        const dateKey = o.dispatched_at ? o.dispatched_at.slice(0, 10) : 'unknown'
        return dispatchedDateFilter.has(dateKey)
      })
    }
    if (dispatchedStatusFilter.size > 0) {
      list = list.filter(o => {
        const liveStatus = (o.tracking_number && trackingData[o.tracking_number]?.status) || o.tracking_status || 'none'
        return dispatchedStatusFilter.has(liveStatus)
      })
    }
    if (dispatchedCourierFilter.size > 0) {
      list = list.filter(o => dispatchedCourierFilter.has(o.courier))
    }
    if (deliveryFilter.size > 0) {
      list = list.filter(o => deliveryFilter.has(deliveryTimeliness(o).bucket))
    }
    // Delivery-timeliness sort takes precedence when active (it's a computed value).
    if (deliverySortDir !== 'none') {
      list.sort((a, b) => {
        const av = deliveryTimeliness(a).sortVal
        const bv = deliveryTimeliness(b).sortVal
        return deliverySortDir === 'asc' ? av - bv : bv - av
      })
    } else if (dispatchedSortCol) {
      list.sort((a, b) => {
        const av = (a as unknown as Record<string, unknown>)[dispatchedSortCol] ?? ''
        const bv = (b as unknown as Record<string, unknown>)[dispatchedSortCol] ?? ''
        const cmp = String(av).localeCompare(String(bv), undefined, { numeric: true })
        return dispatchedSortDir === 'asc' ? cmp : -cmp
      })
    }
    return list
  }, [dispWindowOrders, dispatchedSearch, dispatchedSortCol, dispatchedSortDir, dispatchedDateFilter, dispatchedStatusFilter, dispatchedCourierFilter, deliveryFilter, deliverySortDir, trackingData])

  // Facet counts: the visible set with all filters applied EXCEPT the one being
  // counted (so a filter's own options stay selectable). 'except' names the filter to skip.
  const facetSet = useCallback((except: 'search' | 'date' | 'status' | 'courier' | 'delivery') => {
    let list = [...dispWindowOrders]
    if (except !== 'search' && dispatchedSearch.trim().length >= 2) {
      const q = dispatchedSearch.toLowerCase()
      list = list.filter(o => o.order_id.toLowerCase().includes(q) || o.customer_name.toLowerCase().includes(q) || o.sku.toLowerCase().includes(q) || (o.tracking_number && o.tracking_number.toLowerCase().includes(q)))
    }
    if (except !== 'date' && dispatchedDateFilter.size > 0) {
      list = list.filter(o => dispatchedDateFilter.has(o.dispatched_at ? o.dispatched_at.slice(0, 10) : 'unknown'))
    }
    if (except !== 'status' && dispatchedStatusFilter.size > 0) {
      list = list.filter(o => { const ls = (o.tracking_number && trackingData[o.tracking_number]?.status) || o.tracking_status || 'none'; return dispatchedStatusFilter.has(ls) })
    }
    if (except !== 'courier' && dispatchedCourierFilter.size > 0) {
      list = list.filter(o => dispatchedCourierFilter.has(o.courier))
    }
    if (except !== 'delivery' && deliveryFilter.size > 0) {
      list = list.filter(o => deliveryFilter.has(deliveryTimeliness(o).bucket))
    }
    return list
  }, [dispWindowOrders, dispatchedSearch, dispatchedDateFilter, dispatchedStatusFilter, dispatchedCourierFilter, deliveryFilter, trackingData])
  // Reset to first page whenever the filtered set changes (search/filters/window).
  useEffect(() => { setDispPage(0) }, [dispatchedSearch, dispatchedDateFilter, dispatchedStatusFilter, dispatchedCourierFilter, dispWindowOrders])

  const unfulfillableOrders = useMemo(() => activeOrders.filter(o => o.plan_decision === 'unfulfillable'), [activeOrders])

  // Page the filtered window at 100/page.
  const dispPageCount = Math.max(1, Math.ceil(filteredDispatched.length / DISP_PAGE_SIZE))
  const dispPageSafe = Math.min(dispPage, dispPageCount - 1)
  const pagedDispatched = useMemo(
    () => filteredDispatched.slice(dispPageSafe * DISP_PAGE_SIZE, (dispPageSafe + 1) * DISP_PAGE_SIZE),
    [filteredDispatched, dispPageSafe])

  // Export the ENTIRE current filtered window to CSV (not just the visible page).
  const exportDispatchedCSV = useCallback((): string => {
      const cols: { key: string; label: string }[] = [
        { key: 'dispatched_at', label: 'Dispatched At' },
        { key: 'order_id', label: 'Order ID' },
        { key: 'platform_order_id', label: 'Platform Order ID' },
        { key: 'customer_name', label: 'Customer' },
        { key: 'sku', label: 'SKU' },
        { key: 'scanned_barcode', label: 'Dispatched Barcode' },
        { key: 'courier', label: 'Courier' },
        { key: 'tracking_number', label: 'AWB' },
        { key: 'tracking_status', label: 'Tracking Status' },
        { key: 'pincode', label: 'Pincode' },
        { key: 'city', label: 'City' },
        { key: 'promise_date', label: 'Promise Date' },
      ]
      const esc = (v: unknown) => {
        const s = v == null ? '' : String(v)
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      }
      const rows = filteredDispatched.map(o => cols.map(c => esc((o as unknown as Record<string, unknown>)[c.key])).join(','))
      return [cols.map(c => c.label).join(','), ...rows].join('\n')
  }, [filteredDispatched, dispWindow])

  const scheduledCount = useMemo(() => orders.filter(o => o.plan_decision === 'scheduled' && !o.is_cancelled && !o.is_dispatched).length, [orders])
  const dispatchTodayCount = useMemo(() => orders.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date === today && !o.is_cancelled && !o.is_dispatched).length, [orders, today])
  const slippedCount = useMemo(() => orders.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date && o.scheduled_date < today && !o.is_cancelled && !o.is_dispatched).length, [orders, today])
  const unmappedCount = useMemo(() => activeOrders.filter(o => !o.barcode_sku).length, [activeOrders])
  const holdCount = useMemo(() => orders.filter(o => isHeld(o)).length, [orders, isHeld])
  const unfulfillableCount = useMemo(() => unfulfillableOrders.length, [unfulfillableOrders])
  const undecidedCount = useMemo(() => activeOrders.filter(o => o.plan_decision === 'undecided').length, [activeOrders])

  const tierCounts = useMemo(() => {
    const c: Record<string, number> = {}
    activeOrders.forEach(o => { const u = liveUrgency(o); if (u) c[u] = (c[u] || 0) + 1 })
    return c
  }, [activeOrders])

  // Display days left = raw - 1 (buffer)

  // ── Upcoming demand matrix (undecided orders: SKU rows × day columns) ──
  const [demandView, setDemandView] = useState<'weekly' | 'daily'>('weekly')
  const [pickCourierFilter, setPickCourierFilter] = useState<'all' | 'Bluedart' | 'Delhivery'>('all')
  const [demandSkuFilter, setDemandSkuFilter] = useState<Set<string>>(new Set())
  const [demandSort, setDemandSort] = useState<{ key: 'sku' | 'total' | 'stock'; dir: 'asc' | 'desc' }>({ key: 'total', dir: 'desc' })
  const [pickSortKey, setPickSortKey] = useState<'date' | 'courier' | 'sku' | 'qty' | 'count' | null>(null)
  const [pickSortDir, setPickSortDir] = useState<'asc' | 'desc'>('asc')
  const [pickDateFilter, setPickDateFilter] = useState<Set<string>>(new Set())
  const [pickSkuFilter, setPickSkuFilter] = useState<Set<string>>(new Set())
  const [showPickDatePopover, setShowPickDatePopover] = useState(false)
  const [showPickSkuPopover, setShowPickSkuPopover] = useState(false)
  const [pickPopoverPos, setPickPopoverPos] = useState({ top: 0, left: 0 })
  const [pickSkuSearch, setPickSkuSearch] = useState('')
  const [showDemandSkuPopover, setShowDemandSkuPopover] = useState(false)
  const [demandSkuSearch, setDemandSkuSearch] = useState('')

  // ISO week number helper
  const getISOWeek = (dateStr: string): number => {
    const d = new Date(dateStr + 'T00:00:00')
    const jan4 = new Date(d.getFullYear(), 0, 4)
    return Math.ceil(((d.getTime() - jan4.getTime()) / 86400000 + jan4.getDay() + 1) / 7)
  }

  const daysLeftToDate = (daysLeft: number): string => {
    const d = new Date()
    d.setDate(d.getDate() + daysLeft)
    return d.toISOString().split('T')[0]
  }

  const upcomingDemand = useMemo(() => {
    const undecided = orders.filter(o => o.plan_decision === 'undecided' && !o.is_cancelled && !o.is_dispatched)

    const dateSkuQty: Record<string, Record<string, number>> = {}
    const dateSkuOrders: Record<string, Record<string, number>> = {}
    undecided.forEach(o => {
      // Always compute dispatch deadline from days_left + today
      const dl = displayDaysLeft(o) ?? 999
      const dateKey = daysLeftToDate(dl)
      if (!dateSkuQty[dateKey]) { dateSkuQty[dateKey] = {}; dateSkuOrders[dateKey] = {} }
      dateSkuQty[dateKey][o.sku] = (dateSkuQty[dateKey][o.sku] || 0) + o.qty
      dateSkuOrders[dateKey][o.sku] = (dateSkuOrders[dateKey][o.sku] || 0) + 1
    })

    const allDates = Object.keys(dateSkuQty).sort()

    // Group into ISO weeks
    const weekBuckets: Record<string, string[]> = {}
    const weekMeta: Record<string, { weekNum: number; startDate: string; endDate: string; label: string }> = {}
    allDates.forEach(date => {
      const wNum = getISOWeek(date)
      const d = new Date(date + 'T00:00:00')
      const dayOfWeek = d.getDay() === 0 ? 6 : d.getDay() - 1
      const weekStart = new Date(d); weekStart.setDate(d.getDate() - dayOfWeek)
      const weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 6)
      // Use week number as the unique key — prevents duplicate week entries
      const wKey = `W${String(wNum).padStart(2, '0')}`
      const startFmt = weekStart.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
      const endFmt = weekEnd.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
      const wLabel = `${wKey}·${startFmt}–${endFmt}`
      if (!weekBuckets[wKey]) { weekBuckets[wKey] = []; weekMeta[wKey] = { weekNum: wNum, startDate: weekStart.toISOString().split('T')[0], endDate: weekEnd.toISOString().split('T')[0], label: wLabel } }
      weekBuckets[wKey].push(date)
    })

    const weekSkuQty: Record<string, Record<string, number>> = {}
    const weekSkuOrders: Record<string, Record<string, number>> = {}
    Object.entries(weekBuckets).forEach(([wKey, dates]) => {
      weekSkuQty[wKey] = {}; weekSkuOrders[wKey] = {}
      dates.forEach(date => {
        Object.entries(dateSkuQty[date] || {}).forEach(([sku, qty]) => {
          weekSkuQty[wKey][sku] = (weekSkuQty[wKey][sku] || 0) + qty
          weekSkuOrders[wKey][sku] = (weekSkuOrders[wKey][sku] || 0) + (dateSkuOrders[date][sku] || 0)
        })
      })
    })

    const sortedWeekLabels = Object.keys(weekBuckets).sort((a, b) => weekMeta[a].weekNum - weekMeta[b].weekNum)

    const allSkus = Array.from(new Set(undecided.map(o => o.sku)))
    const skuTotals: Record<string, number> = {}
    undecided.forEach(o => { skuTotals[o.sku] = (skuTotals[o.sku] || 0) + o.qty })
    allSkus.sort((a, b) => (skuTotals[b] || 0) - (skuTotals[a] || 0))

    const weeklyCols = sortedWeekLabels.map(wKey => {
      const meta = weekMeta[wKey]
      const parts = meta.label.split('·')
      const isThisWeek = today >= meta.startDate && today <= meta.endDate
      const isPast = meta.endDate < today
      return { key: wKey, label: parts[0].trim(), sublabel: parts[1]?.trim() || '', isUrgent: isThisWeek, isOverdue: isPast, startDate: meta.startDate }
    })

    const todayPlus2 = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0]
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0]
    const dailyCols = allDates.map(date => {
      const isPast = date < today
      const isToday = date === today
      const daysDiff = Math.round((new Date(date).getTime() - new Date(today).getTime()) / 86400000)
      // Always show actual date as primary label
      const dateLabel = isToday ? 'Today'
        : date === tomorrow ? 'Tomorrow'
        : new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
      // Sub-label shows overdue indicator
      const sublabel = isPast ? `${Math.abs(daysDiff)}d late` : undefined
      return { key: date, label: dateLabel, sublabel, isUrgent: date <= todayPlus2 && !isPast, isOverdue: isPast }
    })

    const totalOrders = undecided.length
    const totalQty = undecided.reduce((s, o) => s + o.qty, 0)

    return { allSkus, dailyCols, weeklyCols, dateSkuQty, dateSkuOrders, weekSkuQty, weekSkuOrders, skuTotals, totalOrders, totalQty }
  }, [orders, displayDaysLeft, today])

  // Export the Upcoming Demand matrix as CSV — matches the current view (weekly/daily),
  // SKU filter and sort: one row per SKU, a column per period, plus total / stock / short.
  const exportDemandCsv = () => {
    const ud = upcomingDemand
    if (!ud.totalOrders) return ''
    const cols: { key: string; label: string; sublabel?: string }[] = demandView === 'weekly' ? ud.weeklyCols : ud.dailyCols
    const stockAvailOf = (sku: string): number | null => { const stk = stockByPlatformSku[sku]; return stk === undefined ? null : stk - (picklistCommittedBySku[sku] || 0) }
    const visibleSkus = demandSkuFilter.size > 0 ? ud.allSkus.filter(s => demandSkuFilter.has(s)) : ud.allSkus
    const sortedSkus = [...visibleSkus].sort((a, b) => {
      const dir = demandSort.dir === 'asc' ? 1 : -1
      let av: string | number, bv: string | number
      if (demandSort.key === 'sku') { av = a.toLowerCase(); bv = b.toLowerCase() }
      else if (demandSort.key === 'stock') { av = stockAvailOf(a) ?? -Infinity; bv = stockAvailOf(b) ?? -Infinity }
      else { av = ud.skuTotals[a] || 0; bv = ud.skuTotals[b] || 0 }
      return av < bv ? -dir : av > bv ? dir : 0
    })
    const getQty = (sku: string, colKey: string) => demandView === 'weekly' ? (ud.weekSkuQty[colKey]?.[sku] || 0) : (ud.dateSkuQty[colKey]?.[sku] || 0)
    const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const headers = ['SKU', ...cols.map(c => (c.label + (c.sublabel ? ' ' + c.sublabel : '')).trim()), 'Total demand', 'Stock available', 'Short']
    const lines = [headers.join(',')]
    for (const sku of sortedSkus) {
      const total = ud.skuTotals[sku] || 0
      const stk = stockAvailOf(sku)
      const short = stk === null ? '' : Math.max(0, total - stk)
      lines.push([csvCell(sku), ...cols.map(c => csvCell(getQty(sku, c.key))), csvCell(total), csvCell(stk === null ? 'n/a' : stk), csvCell(short)].join(','))
    }
    return lines.join('\n')
  }


  const filteredActive = useMemo(() => {
    let list = [...activeOrders]
    // Decision/urgency filter
    if (activeFilter === 'scheduled') list = list.filter(o => o.plan_decision === 'scheduled')
    else if (activeFilter === 'scheduled_today') list = list.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date === today)
    else if (activeFilter === 'slipped') list = list.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date && o.scheduled_date < today)
    else if (activeFilter === 'hold') list = list.filter(o => isHeld(o))
    else if (activeFilter === 'unfulfillable') list = list.filter(o => o.plan_decision === 'unfulfillable')
    else if (activeFilter === 'undecided') list = list.filter(o => o.plan_decision === 'undecided')
    else if (activeFilter === 'unmapped') list = list.filter(o => !o.barcode_sku)
    else if (activeFilter !== 'ALL') list = list.filter(o => liveUrgency(o) === activeFilter)
    // Days left filter (applied to display value = raw - 1)
    if (daysFilter.size > 0) list = list.filter(o => daysFilter.has(displayDaysLeft(o) ?? -999))
    // Undecided view: oldest imports first so stale decisions surface (unless user sorted manually)
    if (activeFilter === 'undecided' && !sortCol) {
      list.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
    }
    if (courierFilter.size > 0) list = list.filter(o => courierFilter.has(o.courier))
    if (skuFilter.size > 0) list = list.filter(o => skuFilter.has(o.sku))
    if (dispatchDateFilter.size > 0) list = list.filter(o => dispatchDateFilter.has(o.scheduled_date || 'none'))
    if (dispatchByFilter.size > 0) list = list.filter(o => dispatchByFilter.has(o.dispatch_by_date || 'none'))
    if (genFilter === 'generated') list = list.filter(o => !!o.dispatch_generated_at)
    else if (genFilter === 'not') list = list.filter(o => !o.dispatch_generated_at)
    // Sort
    const to: Record<string, number> = { CRITICAL: 0, TODAY: 1, PLAN: 2, HOLD: 3 }
    if (sortCol) {
      list.sort((a, b) => {
        let av: any, bv: any
        if (sortCol === 'urgency') { av = to[liveUrgency(a) || 'HOLD'] ?? 3; bv = to[liveUrgency(b) || 'HOLD'] ?? 3 }
        else if (sortCol === 'days_left') { av = displayDaysLeft(a) ?? 999; bv = displayDaysLeft(b) ?? 999 }
        else if (sortCol === 'customer') { av = a.customer_name.toLowerCase(); bv = b.customer_name.toLowerCase() }
        else if (sortCol === 'sku') { av = a.sku.toLowerCase(); bv = b.sku.toLowerCase() }
        else if (sortCol === 'courier') { av = a.courier; bv = b.courier }
        else if (sortCol === 'promise') { av = a.promise_date || ''; bv = b.promise_date || '' }
        else if (sortCol === 'dispatch_by') { av = a.dispatch_by_date || ''; bv = b.dispatch_by_date || '' }
        else if (sortCol === 'transit') { av = a.transit_days; bv = b.transit_days }
        else if (sortCol === 'pincode') { av = a.pincode; bv = b.pincode }
        else if (sortCol === 'lr_number') { av = a.lr_number || ''; bv = b.lr_number || '' }
        else { av = 0; bv = 0 }
        if (av < bv) return sortDir === 'asc' ? -1 : 1
        if (av > bv) return sortDir === 'asc' ? 1 : -1
        return 0
      })
    } else {
      list.sort((a, b) => {
        if (a.is_priority !== b.is_priority) return a.is_priority ? -1 : 1
        return (to[liveUrgency(a) || 'HOLD'] ?? 3) - (to[liveUrgency(b) || 'HOLD'] ?? 3) || (displayDaysLeft(a) ?? 99) - (displayDaysLeft(b) ?? 99)
      })
    }
    return list
  }, [activeOrders, activeFilter, daysFilter, courierFilter, skuFilter, dispatchDateFilter, dispatchByFilter, genFilter, sortCol, sortDir])

  // Orders matching ONLY the active KPI/urgency card (no courier/days/sku sub-filters).
  // Used so sub-filter dropdowns (courier, days) show counts scoped to the selected card.
  // Unique display days left values — faceted (respects the other active filters).
  const uniqueDaysLeft = useMemo(() => {
    const vals = new Set<number>()
    daysFacet.forEach(o => { const d = displayDaysLeft(o); if (d !== null) vals.add(d) })
    daysFilter.forEach(v => vals.add(v))
    return Array.from(vals).sort((a, b) => a - b)
  }, [daysFacet, daysFilter])

  const handleColSort = (col: string) => {
    if (sortCol === col) {
      if (sortDir === 'asc') setSortDir('desc')
      else { setSortCol(null); setSortDir('asc') }
    } else {
      setSortCol(col)
      setSortDir('asc')
    }
  }

  const picklist = useMemo(() => {
    // Include scheduled orders AND unfulfillable orders that have been given a target date by manager.
    // Guard: a 'scheduled' order MUST have a scheduled_date to appear (a dateless
    // 'scheduled' order is an invalid/stale state — it goes back to the Plan tab, not the picklist).
    const scheduled = orders.filter(o =>
      !o.is_cancelled && !o.is_dispatched && (
        (o.plan_decision === 'scheduled' && !!o.scheduled_date) ||
        (o.plan_decision === 'unfulfillable' && o.target_dispatch_date)
      )
    )
    // Use target_dispatch_date for unfulfillable orders, scheduled_date for scheduled
    // Group by date -> courier -> sku
    const dateMap: Record<string, Record<string, Record<string, { sku: string; courier: Courier; qty: number; count: number; orders: DBOrder[] }>>> = {}
    scheduled.forEach(o => {
      const date = (o.plan_decision === 'unfulfillable' ? o.target_dispatch_date : o.scheduled_date) || 'Unscheduled'
      const courier = o.courier
      const key = `${o.sku}__${courier}`
      if (!dateMap[date]) dateMap[date] = {}
      if (!dateMap[date][courier]) dateMap[date][courier] = {}
      if (!dateMap[date][courier][key]) dateMap[date][courier][key] = { sku: o.sku, courier: courier as Courier, qty: 0, count: 0, orders: [] }
      dateMap[date][courier][key].qty += o.qty
      dateMap[date][courier][key].count += 1
      dateMap[date][courier][key].orders.push(o)
    })
    // Sort dates ascending
    return Object.entries(dateMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, courierMap]) => ({
        date,
        couriers: Object.entries(courierMap).map(([courier, skuMap]) => ({
          courier: courier as Courier,
          items: Object.values(skuMap).sort((a, b) => a.sku.localeCompare(b.sku)),
        }))
      }))
  }, [orders])

  // Flattened picklist: one row per (date, courier, sku) for the consolidated table.
  const flatPicklist = useMemo(() => {
    const rows: { date: string; courier: Courier; sku: string; qty: number; count: number }[] = []
    for (const { date, couriers } of picklist) {
      for (const { courier, items } of couriers) {
        for (const it of items) rows.push({ date, courier, sku: it.sku, qty: it.qty, count: it.count })
      }
    }
    // Sort by date, then courier, then sku.
    return rows.sort((a, b) =>
      a.date.localeCompare(b.date) || a.courier.localeCompare(b.courier) || a.sku.localeCompare(b.sku))
  }, [picklist])

  // Courier-filtered view of the picklist — this is what's shown AND printed.
  const shownPicklist = useMemo(
    () => pickCourierFilter === 'all' ? flatPicklist : flatPicklist.filter(r => r.courier === pickCourierFilter),
    [flatPicklist, pickCourierFilter])

  // Distinct dates/SKUs for the picklist column filters.
  const pickDates = useMemo(() => Array.from(new Set(shownPicklist.map(r => r.date))).sort(), [shownPicklist])
  const pickSkus = useMemo(() => Array.from(new Set(shownPicklist.map(r => r.sku))).sort(), [shownPicklist])

  // The picklist rows actually shown: courier chips (shownPicklist) + Date/SKU column
  // filters + optional column sort. Falls back to the default date→courier→sku order.
  const pickView = useMemo(() => {
    let rows = shownPicklist
    if (pickDateFilter.size > 0) rows = rows.filter(r => pickDateFilter.has(r.date))
    if (pickSkuFilter.size > 0) rows = rows.filter(r => pickSkuFilter.has(r.sku))
    if (pickSortKey) {
      const dir = pickSortDir === 'asc' ? 1 : -1
      rows = [...rows].sort((a, b) => {
        let av: string | number, bv: string | number
        if (pickSortKey === 'qty') { av = a.qty; bv = b.qty }
        else if (pickSortKey === 'count') { av = a.count; bv = b.count }
        else { av = String(a[pickSortKey]).toLowerCase(); bv = String(b[pickSortKey]).toLowerCase() }
        return av < bv ? -dir : av > bv ? dir : 0
      })
    }
    return rows
  }, [shownPicklist, pickDateFilter, pickSkuFilter, pickSortKey, pickSortDir])

  const allVisibleSelected = filteredActive.length > 0 && filteredActive.every(o => selectedIds.has(o.id))
  const toggleSelectAll = () => {
    if (allVisibleSelected) setSelectedIds(prev => { const n = new Set(prev); filteredActive.forEach(o => n.delete(o.id)); return n })
    else setSelectedIds(prev => { const n = new Set(prev); filteredActive.forEach(o => n.add(o.id)); return n })
  }
  const toggleSelect = (id: string) => setSelectedIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleFilter = (f: ActiveFilter) => { setActiveFilter(prev => prev === f ? 'ALL' : f); setSelectedIds(new Set()) }

  const cancelOrder = orders.find(o => o.id === cancelOrderId)

  // ── Urgency badge helper ──
  const urgencyStyle = (u: string | null) => ({
    CRITICAL: { color: 'var(--critical)', bg: 'var(--critical-bg)', border: '#fecaca' },
    TODAY:    { color: 'var(--today)',    bg: 'var(--today-bg)',    border: '#fed7aa' },
    PLAN:     { color: 'var(--plan)',     bg: 'var(--plan-bg)',     border: '#fde68a' },
    HOLD:     { color: 'var(--hold)',     bg: 'var(--hold-bg)',     border: '#bfdbfe' },
  }[u || ''] || { color: 'var(--text3)', bg: 'var(--bg2)', border: 'var(--border)' })

  // ── Export Plan orders to Excel (.xlsx via SpreadsheetML, no dependency) ──
  // ── Generate Dispatch Docs: Cargo labels (Bluedart skipped) + GST invoices ──
  // Runs on selected orders, or the whole filtered view if none selected.
  const loadScript = (src: string) => new Promise<void>((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve()
    const el = document.createElement('script'); el.src = src
    el.onload = () => resolve(); el.onerror = () => reject(new Error('load ' + src))
    document.head.appendChild(el)
  })

  const generateDispatchDocs = async () => {
    const base = selectedIds.size > 0 ? filteredActive.filter(o => selectedIds.has(o.id)) : filteredActive
    if (base.length === 0) { alert('No orders to generate.'); return }
    if (base.length > 200 && !confirm(`Generate docs for ${base.length} orders? This can take a while.`)) return
    setGenDocs(true); setGenProgress('Loading libraries…')
    setGenOverlayOpen(true); setGenError(null); setGenSummary(null)
    setGenRows(base.map(o => ({ orderId: o.order_id, sku: o.barcode_sku || o.sku || '', courier: isBluedart(o) ? 'Bluedart' : 'Shiprocket', status: 'pending' as const, error: null })))
    try {
      await Promise.all([
        loadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'),
        loadScript('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'),
        loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js'),
        loadScript('https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js'),
      ])
      // Cargo access token from the server endpoint (auto-refreshes server-side;
      // the refresh token never reaches the browser). E-signature from app_config.
      const tokRes = await fetch('/api/cargo-token/access')
      const token = tokRes.ok ? (((await tokRes.json()).token as string) || '') : ''
      const { data: sigCfg } = await supabase.from('app_config').select('value').eq('key', 'invoice_signature').maybeSingle()
      const signatureDataUrl = (sigCfg?.value as string) || null

      const labelParts: Uint8Array[] = []
      const invoiceParts: Uint8Array[] = []
      const failed: string[] = []
      // Per-order generation outcome (order_id -> { status, error }).
      const genOutcome: Record<string, { status: 'ok' | 'failed'; error: string | null }> = {}
      // Ordered label slots — one per order, filled in loop order so labels stay
      // in the SAME sequence as invoices for printing. Bluedart labels are fetched
      // in parallel AFTER the loop (fast) but written back into their slot by index.
      const labelSlots: (Uint8Array | null)[] = base.map(() => null)
      const bdJobs: { idx: number; order: DBOrder }[] = []
      // One invoice per ORDER (not per piece). Multi-qty orders are stored as several
      // piece-rows (one AWB each) that repeat the line total, so group by order_id and
      // build the invoice's line items from the distinct product lines within the order.
      const rowsByOrder = new Map<string, DBOrder[]>()
      for (const ord of base) { const g = rowsByOrder.get(ord.order_id); if (g) g.push(ord); else rowsByOrder.set(ord.order_id, [ord]) }
      const invoiceLinesFor = (grp: DBOrder[]): InvoiceLine[] => {
        const m = new Map<string, DBOrder[]>()
        for (const r of grp) { const k = `${r.barcode_sku || r.sku || ''}|${r.taxable_value ?? ''}|${r.tax_amount ?? ''}`; const g = m.get(k); if (g) g.push(r); else m.set(k, [r]) }
        return Array.from(m.values()).map(rs => { const r = rs[0]; return { name: r.sku || '', sku: r.barcode_sku || r.sku || '', qty: rs.reduce((s, x) => s + (x.qty || 1), 0), taxable: +(r.taxable_value || 0), tax: +(r.tax_amount || 0), igst: +(r.igst || 0), cgst: +(r.cgst || 0), sgst: +(r.sgst || 0) } })
      }
      const invoicedOrders = new Set<string>()
      let done = 0
      for (let i = 0; i < base.length; i++) {
        const o = base[i]
        done++
        setGenProgress(`Order ${done}/${base.length} — ${o.order_id}`)
        setGenRows(prev => prev.map(r => r.orderId === o.order_id ? { ...r, status: 'working' } : r))
        const issues: string[] = []
        // Invoice: one per order_id (generated on the first piece we reach), with a line
        // item per distinct product in the order.
        if (!invoicedOrders.has(o.order_id)) {
          invoicedOrders.add(o.order_id)
          try { invoiceParts.push(await invoicePdfBytes(o, { signatureDataUrl, lines: invoiceLinesFor(rowsByOrder.get(o.order_id) || [o]) })) }
          catch (e) { failed.push(`${o.order_id} invoice: ${(e as Error).message}`); issues.push('invoice failed') }
        }
        // Label: Bluedart comes from the label app (fetched in parallel after the loop);
        // everything else is Cargo-fetchable inline.
        if (isBluedart(o)) {
          if (o.tracking_number) bdJobs.push({ idx: i, order: o })
          else { failed.push(`${o.order_id} label: no AWB`); issues.push('label failed (no AWB)') }
        } else if (o.tracking_number) {
          if (!token) { failed.push(`${o.order_id} label: no Cargo token set`); issues.push('label failed (no token)') }
          else {
            try {
              const raw = await fetchLabelBytes(o.tracking_number, token)
              labelSlots[i] = await stripAdPage(raw)
            } catch (e) { failed.push(`${o.order_id} label: ${(e as Error).message}`); issues.push('label failed') }
          }
        }
        genOutcome[o.order_id] = issues.length
          ? { status: 'failed', error: issues.join(' · ') }
          : { status: 'ok', error: null }
        setGenRows(prev => prev.map(r => r.orderId === o.order_id ? { ...r, status: genOutcome[o.order_id].status, error: genOutcome[o.order_id].error } : r))
      }

      // Fetch all Bluedart labels in parallel (one call each, concurrent = fast),
      // writing each into its slot so the print order matches the invoices.
      if (bdJobs.length) {
        setGenProgress(`Fetching ${bdJobs.length} Bluedart label(s)…`)
        await Promise.all(bdJobs.map(async ({ idx, order }) => {
          try {
            const pdf = await fetchBluedartLabels([order.tracking_number as string])
            if (pdf.length) labelSlots[idx] = pdf
            else throw new Error('empty label')
          } catch (e) {
            failed.push(`${order.order_id} label: ${(e as Error).message}`)
            genOutcome[order.order_id] = { status: 'failed', error: [genOutcome[order.order_id]?.error, 'label failed'].filter(Boolean).join(' · ') }
            setGenRows(prev => prev.map(r => r.orderId === order.order_id ? { ...r, status: 'failed', error: genOutcome[order.order_id].error } : r))
          }
        }))
      }
      // Collapse slots (in order). As we go, assign a per-courier sequence number,
      // compute days-left, stamp a "COURIER #N · X days left" strip on the label, and
      // build the checklist rows (same order as the printed stack).
      const courierOf = (o: DBOrder) => isBluedart(o) ? 'Bluedart' : 'Shiprocket'
      const daysLeftOf = (o: DBOrder): number | null => {
        if (!o.dispatch_by_date) return null
        const due = new Date(o.dispatch_by_date + 'T00:00:00')
        if (isNaN(due.getTime())) return null
        const today = new Date(); today.setHours(0, 0, 0, 0)
        return Math.round((due.getTime() - today.getTime()) / 86400000)
      }
      const perCourierSeq: Record<string, number> = {}
      const newChecklist: { seq: number; courier: string; order_id: string; sku: string; awb: string; daysLeft: number | null }[] = []
      setGenProgress('Numbering labels…')
      for (let i = 0; i < base.length; i++) {
        const slot = labelSlots[i]
        if (!slot) continue
        const o = base[i]
        const courier = courierOf(o)
        const seq = (perCourierSeq[courier] = (perCourierSeq[courier] || 0) + 1)
        const d = daysLeftOf(o)
        const byDate = o.dispatch_by_date ? (() => { const dt = new Date(o.dispatch_by_date + 'T00:00:00'); return isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) })() : '—'
        const stripSegs = [
          { label: 'Courier', value: courier },
          { label: 'Seq', value: `#${seq}` },
          { label: 'Dispatch by', value: byDate },
        ]
        labelParts.push(await stampLabelStrip(slot, stripSegs))
        newChecklist.push({ seq, courier, order_id: o.order_id, sku: o.barcode_sku || o.sku || '', awb: o.tracking_number || o.lr_number || '', daysLeft: d })
      }
      // Persist generation status on every processed order (chunked).
      setGenProgress('Saving generation status…')
      const nowIso = new Date().toISOString()
      const okIds = base.filter(o => genOutcome[o.order_id]?.status === 'ok').map(o => o.order_id)
      const failedEntries = base.filter(o => genOutcome[o.order_id]?.status === 'failed')
      for (let i = 0; i < okIds.length; i += 200) {
        const chunk = okIds.slice(i, i + 200)
        await supabase.from('dispatch_orders')
          .update({ dispatch_generated_at: nowIso, dispatch_gen_status: 'ok', dispatch_gen_error: null, updated_at: nowIso })
          .in('order_id', chunk)
      }
      // Failed ones carry their specific error, so update individually.
      for (const o of failedEntries) {
        await supabase.from('dispatch_orders')
          .update({ dispatch_generated_at: nowIso, dispatch_gen_status: 'failed', dispatch_gen_error: genOutcome[o.order_id].error, updated_at: nowIso })
          .eq('order_id', o.order_id)
      }
      // Reflect in local state so the Plan badges/filter update without a reload.
      setOrders(prev => prev.map(x => genOutcome[x.order_id]
        ? { ...x, dispatch_generated_at: nowIso, dispatch_gen_status: genOutcome[x.order_id].status, dispatch_gen_error: genOutcome[x.order_id].error } as DBOrder
        : x))
      const stamp = new Date().toISOString().slice(0, 10)
      if (labelParts.length) { setGenProgress('Merging labels…'); downloadBytes(await mergePdfs(labelParts), `labels-${stamp}.pdf`) }
      if (invoiceParts.length) { setGenProgress('Merging invoices…'); downloadBytes(await mergePdfs(invoiceParts), `invoices-${stamp}.pdf`) }
      // Session checklist (session-only; ticks reset on refresh) — shown in the overlay.
      if (newChecklist.length) { setChecklist(newChecklist); setChecklistTicks({}) }
      setGenSummary({ labels: labelParts.length, invoices: invoiceParts.length, failed: failedEntries.length })
    } catch (e) {
      setGenError((e as Error).message)
    } finally {
      setGenDocs(false); setGenProgress('')
    }
  }

  const exportPlanXlsx = () => {
    const rowsData = filteredActive
    const decisionLabel = (o: DBOrder) =>
      o.plan_decision === 'scheduled' ? (o.scheduled_date ? `Scheduled ${o.scheduled_date}` : 'Scheduled')
      : o.plan_decision === 'hold' ? 'On Hold'
      : o.plan_decision === 'unfulfillable' ? 'Unfulfillable'
      : 'Undecided'
    const headers = ['Urgency', 'Order ID', 'Customer', 'SKU', 'Barcode SKU', 'Courier', 'Pincode', 'City', 'ODA', 'AWB', 'LR', 'Transit (d)', 'Promise', 'Dispatch By', 'Days Left', 'Decision', 'Scheduled Date']
    const rows = rowsData.map(o => [
      liveUrgency(o) || '',
      o.order_id,
      o.customer_name,
      o.sku,
      o.barcode_sku || '',
      o.courier,
      o.pincode,
      o.city || '',
      o.oda === 'ODA' ? 'ODA' : '',
      o.tracking_number || '',
      o.lr_number || '',
      o.transit_days,
      o.promise_date || '',
      o.dispatch_by_date || '',
      displayDaysLeft(o) ?? '',
      decisionLabel(o),
      o.scheduled_date || '',
    ])

    const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const cell = (v: unknown) => {
      if (typeof v === 'number') return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`
      return `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`
    }
    const headerRow = `<Row>${headers.map(h => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${esc(h)}</Data></Cell>`).join('')}</Row>`
    const bodyRows = rows.map(r => `<Row>${r.map(cell).join('')}</Row>`).join('')

    const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hdr"><Font ss:Bold="1"/><Interior ss:Color="#F0F0F0" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="Plan">
  <Table>${headerRow}${bodyRows}</Table>
 </Worksheet>
</Workbook>`

    return xml
  }

  const reviewCount = unfulfillableOrders.filter(o => !o.target_dispatch_date).length

  const navItems: NavItem[] = [
    { key: 'overview', label: 'Overview', count: 0, section: 'orders', show: effectiveAccess.can_owner },
    { key: 'import', label: 'Import', count: 0, section: 'orders', show: effectiveAccess.can_import },
    { key: 'plan', label: 'Plan', count: activeOrders.length, section: 'orders', show: effectiveAccess.can_plan },
    { key: 'review', label: 'Review', count: reviewCount, section: 'orders', show: effectiveAccess.can_review },
    { key: 'private', label: 'Private', section: 'orders', show: effectiveAccess.can_dispatched },
    { key: 'allorders', label: 'All Orders', section: 'orders', show: effectiveAccess.can_allorders },
    { key: 'calllens', label: 'CallLens', section: 'orders', show: effectiveAccess.can_calllens },
    { key: 'recon', label: 'Recon', section: 'money', show: effectiveAccess.can_recon },
    { key: 'otdr', label: 'OTDR', section: 'money', show: effectiveAccess.can_otdr },
    { key: 'handling', label: 'Handling time', section: 'money', show: effectiveAccess.can_handling },
    { key: 'reports', label: isOwner && pendingReports > 0 ? `Reports (${pendingReports})` : 'Reports', count: 0, section: 'money', show: effectiveAccess.can_reports },
    { key: 'delays', label: 'Delays', section: 'money', show: effectiveAccess.can_delays },
    // ── Make (same permissions as before the move) ──
    { key: 'wh:stock', label: 'Frames received', section: 'make', show: effectiveAccess.can_wh_stock },
    { key: 'wh:coating-orders', label: 'Coating orders', section: 'make', show: effectiveAccess.can_wh_coating_orders },
    { key: 'wh:coating', label: 'Coating', section: 'make', show: effectiveAccess.can_wh_coating },
    { key: 'wh:picking', label: 'Pack schedule', section: 'make', show: effectiveAccess.can_wh_picking },
    { key: 'wh:barcodes', label: 'Frame barcodes', section: 'make', show: effectiveAccess.can_wh_barcodes },
    { key: 'wh:products', label: 'Products', section: 'settings', show: effectiveAccess.can_wh_inventory },
    // ── Pack (same permissions as before the move) ──
    { key: 'wh:pack-labels', label: 'Box labels', section: 'pack', show: !!effectiveAccess.can_wh_pack_generate },
    { key: 'wh:pack-map', label: 'Pack & Map', section: 'pack', show: !!effectiveAccess.can_wh_pack_map },
    { key: 'wh:pack-batches', label: 'Batches', section: 'pack', show: !!effectiveAccess.can_users },
    // ── Dispatch (same permissions as before the move) ──
    { key: 'picklist', label: 'Picklist', count: dispatchTodayCount, section: 'dispatch', show: effectiveAccess.can_picklist },
    { key: 'wh:dispatch-pick', label: 'Pick from rows', section: 'dispatch', show: !!effectiveAccess.can_wh_pack_pick },
    { key: 'wh:dispatch-fba', label: 'FBA', section: 'dispatch', show: !!effectiveAccess.can_wh_pack_fba },
    { key: 'dispatched', label: 'Dispatched', count: fullLoaded ? dispatchedOrders.length : (dispatchedCount ?? dispatchedOrders.length), section: 'dispatch', show: effectiveAccess.can_dispatched },
    { key: 'eod', label: 'End of day', section: 'dispatch', show: effectiveAccess.can_eod },
    // ── Returns, in the order a return moves (same permissions as before) ──
    { key: 'returncalls', label: '1 · Calls', section: 'returns', show: effectiveAccess.can_calllens },
    { key: 'returnspickup', label: '2 · Pickup', count: stepBadge?.pickup, hot: !!stepBadge?.pickupLate, section: 'returns', show: effectiveAccess.can_returns },
    { key: 'wh:returns-rto', label: '3 · Receive', section: 'returns', show: !!effectiveAccess.can_wh_pack_rto },
    { key: 'wh:returns-repair', label: '4 · Inspect & repair', section: 'returns', show: !!effectiveAccess.can_wh_pack_treatment },
    { key: 'returnsrefund', label: '5 · Refund', count: stepBadge?.refund, hot: !!stepBadge?.refundLate, section: 'returns', show: effectiveAccess.can_returns },
    { key: 'returnstest', label: 'Track returns', section: 'returns', show: !!effectiveAccess.can_returns_test },
    // ── Store (same permissions as before the move) ──
    { key: 'wh:store-scan', label: 'Scan to stock', section: 'store', show: !!effectiveAccess.can_wh_pack_scan },
    { key: 'wh:store-putaway', label: 'Put in a row', section: 'store', show: !!effectiveAccess.can_wh_pack_stockin },
    { key: 'wh:store-rows', label: 'Rows', section: 'store', show: !!effectiveAccess.can_wh_pack_columns },
    { key: 'wh:store-stock', label: 'Stock', section: 'store', show: !!(effectiveAccess.can_wh_inventory || effectiveAccess.can_wh_pack_inventory) },
    { key: 'skumap', label: 'SKU Map', section: 'settings', show: effectiveAccess.can_users },
    { key: 'users', label: 'Users', section: 'settings', show: effectiveAccess.can_users },
    { key: 'requests', label: 'Requests', count: requestOpenCount, section: 'settings', show: true },
  ]
  return (
    <DeviceGate userEmail={user.email || ''} isOwner={isOwner}>
    <div className="dl-app-root sidebar-on" style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'row' as const }} onClick={() => { setShowDaysPopover(false); setShowCourierPopover(false); setShowDispatchDatePopover(false); setShowDispatchedDatePopover(false); setShowSkuPopover(false); setShowDispatchedStatusPopover(false); setShowDispatchedCourierPopover(false) }}>

      {/* ── Modals ── */}

      {/* Bulk confirm */}
      {fulfillableConfirm && (
        <Modal title="Mark SKU fulfillable" onClose={() => setFulfillableConfirm(null)}>
          <p style={{ color: 'var(--text2)', fontSize: 14, marginBottom: 8 }}>
            Mark <strong style={{ fontFamily: 'var(--font-mono)' }}>{fulfillableConfirm.sku}</strong> fulfillable again?
          </p>
          <p style={{ color: 'var(--text3)', fontSize: 13, marginBottom: 16 }}>
            New imports of this SKU will go to undecided again, and its {fulfillableConfirm.count} currently-unfulfillable order{fulfillableConfirm.count === 1 ? '' : 's'} will return to the undecided tab.
          </p>
          <ModalActions onCancel={() => setFulfillableConfirm(null)}
            onConfirm={async () => { const c = fulfillableConfirm; setFulfillableConfirm(null); await markSkuFulfillable(c.sku) }}
            confirmLabel="Mark fulfillable" confirmColor="var(--dispatched)" />
        </Modal>
      )}

      {showBulkConfirm && bulkDecision && (
        <Modal title={`Apply to ${selectedIds.size} orders`} onClose={() => setShowBulkConfirm(false)}>
          <p style={{ color: 'var(--text2)', fontSize: 14, marginBottom: 12 }}>
            Mark <strong>{selectedIds.size} orders</strong> as{' '}
            <strong style={{ color: bulkDecision === 'scheduled' ? 'var(--dispatched)' : bulkDecision === 'hold' ? 'var(--hold)' : 'var(--critical)' }}>
              {bulkDecision === 'scheduled' ? 'Scheduled' : bulkDecision === 'hold' ? 'On Hold' : 'Unfulfillable'}
            </strong>?
          </p>
          {bulkDecision === 'scheduled' && (
            <div style={{ marginBottom: 14 }}>
              <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 6, fontWeight: 500 }}>Dispatch date</label>
              <input type="date"
                value={bulkScheduleDate}
                min={new Date().toISOString().split('T')[0]}
                onChange={e => setBulkScheduleDate(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-mono)' }}
              />
            </div>
          )}
          <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, marginBottom: 4 }}>
            {Array.from(selectedIds).map(id => {
              const o = orders.find(x => x.id === id)
              if (!o) return null
              return (
                <div key={id} style={{ padding: '7px 12px', borderBottom: '1px solid var(--border)', fontSize: 12, fontFamily: 'var(--font-mono)', display: 'flex', gap: 12, color: 'var(--text2)' }}>
                  <span style={{ color: 'var(--text)' }}>{o.customer_name}</span>
                  <span>{o.sku}</span>
                  <span style={{ color: 'var(--text3)' }}>{o.courier === 'Bluedart' ? 'BD' : 'DL'}</span>
                </div>
              )
            })}
          </div>
          <ModalActions onCancel={() => setShowBulkConfirm(false)} onConfirm={handleBulkConfirm}
            confirmLabel="Confirm"
            confirmColor={bulkDecision === 'scheduled' ? 'var(--dispatched)' : bulkDecision === 'hold' ? 'var(--hold)' : 'var(--critical)'} />
        </Modal>
      )}

      {/* Manual cancel */}
      {/* Manual dispatch modal */}
      {manualDispatchOrder && (
        <Modal title="Mark as Dispatched" onClose={() => { setManualDispatchOrder(null); setManualDispatchSku('') }}>
          <div style={{ marginBottom: 4 }}>
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12, marginBottom: 16, display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
              <span style={{ color: 'var(--text)', fontWeight: 500 }}>{manualDispatchOrder.customer_name}</span>
              <span style={{ color: 'var(--text2)' }}>{manualDispatchOrder.sku}</span>
              <span style={{ color: 'var(--text3)' }}>{manualDispatchOrder.order_id}</span>
            </div>
            <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 6, fontWeight: 500 }}>
              Barcode SKU from Shypassist
            </label>
            <input
              type="text"
              value={manualDispatchSku}
              onChange={e => setManualDispatchSku(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleManualDispatch() }}
              placeholder="Scan or type barcode SKU…"
              autoFocus
              style={{
                width: '100%', padding: '9px 12px',
                borderRadius: 7, border: '1px solid var(--border)',
                background: 'var(--bg)', color: 'var(--text)',
                fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none',
              }}
              onFocus={e => e.target.style.borderColor = 'var(--dispatched)'}
              onBlur={e => e.target.style.borderColor = 'var(--border)'}
            />
            <p style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>
              This will be stored in the order history for reference.
            </p>
          </div>
          <ModalActions
            onCancel={() => { setManualDispatchOrder(null); setManualDispatchSku('') }}
            onConfirm={handleManualDispatch}
            confirmLabel={manualDispatching ? 'Marking…' : 'Mark as Dispatched'}
            confirmColor="var(--dispatched)"
            disabled={manualDispatching || !manualDispatchSku.trim()}
          />
        </Modal>
      )}

      {cancelOrderId && cancelOrder && (
        <Modal title="Cancel Order" onClose={() => setCancelOrderId(null)}>
          <div style={{ marginBottom: 4 }}>
            <p style={{ color: 'var(--text2)', fontSize: 14, marginBottom: 16 }}>
              Manually cancel this order? This is typically done after confirming with the customer.
            </p>
            <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12, display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
              <span style={{ color: 'var(--text)', fontWeight: 500 }}>{cancelOrder.customer_name}</span>
              <span style={{ color: 'var(--text2)' }}>{cancelOrder.sku}</span>
              <span style={{ color: 'var(--text3)' }}>{cancelOrder.order_id}</span>
            </div>
          </div>
          <ModalActions onCancel={() => setCancelOrderId(null)} onConfirm={handleManualCancel} confirmLabel="Cancel Order" confirmColor="var(--critical)" />
        </Modal>
      )}

      {/* Unfulfillable SKU — partial allocation */}
      {unfulfillableSku && (() => {
        const skuOrders = orders.filter(o => o.sku === unfulfillableSku && o.plan_decision === 'scheduled' && !o.is_cancelled && !o.is_dispatched)
        const totalQty = skuOrders.reduce((s, o) => s + o.qty, 0)
        const closeModal = () => { setUnfulfillableSku(null); setUnfulfillableReason('Not ready'); setUnfulfillableNote(''); setAvailableQty(''); setAllocationPreview(null) }
        const showPreview = allocationPreview !== null
        const canConfirm = showPreview && allocationPreview.unfulfillable.length > 0 && !(unfulfillableReason === 'Other' && !unfulfillableNote.trim())

        return (
          <Modal title="Mark SKU Unfulfillable" onClose={closeModal} width={520}>
            {/* SKU pill */}
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, background: 'var(--bg2)', padding: '8px 12px', borderRadius: 6, marginBottom: 20, color: 'var(--text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{unfulfillableSku}</span>
              <span style={{ color: 'var(--text3)', fontSize: 12 }}>{skuOrders.length} orders · {totalQty} pcs total</span>
            </div>

            {/* Step 1: Available qty */}
            <div style={{ marginBottom: 20 }}>
              <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 8, fontWeight: 600 }}>
                How many pieces are available to dispatch?
              </label>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <input
                  type="number" min={0} max={totalQty}
                  value={availableQty}
                  onChange={e => {
                    const val = e.target.value === '' ? '' : Math.min(Math.max(0, parseInt(e.target.value)), totalQty)
                    setAvailableQty(val as number | '')
                    setAllocationPreview(null)
                  }}
                  placeholder={`0 – ${totalQty}`}
                  style={{ width: 100, padding: '8px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'var(--font-mono)', outline: 'none', textAlign: 'center' as const }}
                  onFocus={e => e.target.style.borderColor = 'var(--accent)'}
                  onBlur={e => e.target.style.borderColor = 'var(--border)'}
                />
                <span style={{ fontSize: 13, color: 'var(--text3)' }}>out of {totalQty}</span>
                <button
                  onClick={() => {
                    if (availableQty === '' || (availableQty as number) >= totalQty) return
                    setAllocationPreview(computeAllocation(unfulfillableSku, availableQty as number))
                  }}
                  disabled={availableQty === '' || (availableQty as number) >= totalQty}
                  style={{
                    padding: '8px 16px', borderRadius: 7, border: 'none',
                    background: availableQty === '' || (availableQty as number) >= totalQty ? 'var(--bg2)' : 'var(--accent)',
                    color: availableQty === '' || (availableQty as number) >= totalQty ? 'var(--text3)' : '#fff',
                    fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  Preview Allocation
                </button>
              </div>
              {availableQty !== '' && (availableQty as number) >= totalQty && (
                <p style={{ fontSize: 12, color: 'var(--today)', marginTop: 6 }}>
                  If all pieces are available, no orders need to be marked unfulfillable.
                </p>
              )}
              {availableQty !== '' && availableQty === 0 && (
                <p style={{ fontSize: 12, color: 'var(--critical)', marginTop: 6 }}>
                  0 available — all {skuOrders.length} orders will be marked unfulfillable.
                </p>
              )}
            </div>

            {/* Allocation preview */}
            {showPreview && (
              <div style={{ marginBottom: 20 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                  <div style={{ background: 'var(--dispatched-bg)', border: '1px solid #bbf7d0', borderRadius: 7, padding: '10px 14px', textAlign: 'center' as const }}>
                    <div style={{ fontSize: 20, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--dispatched)' }}>{allocationPreview.dispatch.length}</div>
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>Will dispatch</div>
                  </div>
                  <div style={{ background: 'var(--critical-bg)', border: '1px solid #fecaca', borderRadius: 7, padding: '10px 14px', textAlign: 'center' as const }}>
                    <div style={{ fontSize: 20, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--critical)' }}>{allocationPreview.unfulfillable.length}</div>
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>Unfulfillable</div>
                  </div>
                </div>

                <p style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 8 }}>Allocated by urgency — CRITICAL first, then TODAY, PLAN, HOLD:</p>

                <div style={{ border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden', maxHeight: 220, overflowY: 'auto' }}>
                  {/* Dispatch rows */}
                  {allocationPreview.dispatch.map((o, i) => {
                    const uc = {
                      CRITICAL: 'var(--critical)', TODAY: 'var(--today)',
                      PLAN: 'var(--plan)', HOLD: 'var(--hold)',
                    }[liveUrgency(o) as string] || 'var(--text3)'
                    return (
                      <div key={o.id} style={{
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--border)',
                        background: '#f0fdf4',
                        display: 'flex', alignItems: 'center', gap: 10,
                      }}>
                        <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', padding: '2px 6px', borderRadius: 4, border: '1px solid #bbf7d0', whiteSpace: 'nowrap' as const }}>DISPATCH</span>
                        <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: uc, minWidth: 60 }}>{liveUrgency(o)}</span>
                        <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>{o.customer_name}</span>
                        <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>d{displayDaysLeft(o) ?? '?'}</span>
                      </div>
                    )
                  })}
                  {/* Unfulfillable rows */}
                  {allocationPreview.unfulfillable.map((o, i) => {
                    const uc = {
                      CRITICAL: 'var(--critical)', TODAY: 'var(--today)',
                      PLAN: 'var(--plan)', HOLD: 'var(--hold)',
                    }[liveUrgency(o) as string] || 'var(--text3)'
                    return (
                      <div key={o.id} style={{
                        padding: '8px 12px',
                        borderBottom: i < allocationPreview.unfulfillable.length - 1 ? '1px solid var(--border)' : 'none',
                        background: '#fef2f2',
                        display: 'flex', alignItems: 'center', gap: 10,
                      }}>
                        <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--critical)', background: 'var(--critical-bg)', padding: '2px 6px', borderRadius: 4, border: '1px solid #fecaca', whiteSpace: 'nowrap' as const }}>UNFULFIL.</span>
                        <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: uc, minWidth: 60 }}>{liveUrgency(o)}</span>
                        <span style={{ fontSize: 12, color: 'var(--text)', flex: 1, fontFamily: 'var(--font-mono)' }}>{o.tracking_number || '— no AWB —'}</span>
                        <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>d{displayDaysLeft(o) ?? '?'}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Reason + note — only show after preview */}
            {showPreview && allocationPreview.unfulfillable.length > 0 && (
              <div style={{ marginBottom: 4 }}>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 6, fontWeight: 600 }}>Reason for unfulfillable orders</label>
                <select value={unfulfillableReason} onChange={e => setUnfulfillableReason(e.target.value as UnfulfillableReason)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, marginBottom: 12, cursor: 'pointer' }}>
                  {UNFULFILLABLE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text2)', marginBottom: 6, fontWeight: 500 }}>
                  {unfulfillableReason === 'Other' ? <>Note <span style={{ color: 'var(--critical)' }}>(required)</span></> : <>Note <span style={{ color: 'var(--text3)', fontWeight: 400 }}>(optional)</span></>}
                </label>
                <textarea value={unfulfillableNote} onChange={e => setUnfulfillableNote(e.target.value)}
                  placeholder={unfulfillableReason === 'Other' ? 'Describe the issue...' : 'Any additional context...'}
                  style={{ width: '100%', height: 68, padding: '9px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'var(--font-sans)', resize: 'vertical' as const, outline: 'none' }}
                  onFocus={e => e.target.style.borderColor = 'var(--critical)'}
                  onBlur={e => e.target.style.borderColor = 'var(--border)'}
                />
              </div>
            )}

            <ModalActions
              onCancel={closeModal}
              onConfirm={handleUnfulfillableSku}
              confirmLabel={`Mark ${allocationPreview?.unfulfillable.length ?? 0} Orders Unfulfillable`}
              confirmColor="var(--critical)"
              disabled={!canConfirm}
            />
          </Modal>
        )
      })()}

      {/* EOD confirm */}
      {showEodConfirm && eodMatchResult && (
        <Modal title="Confirm EOD Dispatch" onClose={() => setShowEodConfirm(false)} width={520}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
            <div style={{ padding: '12px 16px', background: 'var(--dispatched-bg)', border: '1px solid #bbf7d0', borderRadius: 7, textAlign: 'center' as const }}>
              <div style={{ fontSize: 24, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--dispatched)' }}>{eodMatchResult.matched.length}</div>
              <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>AWBs matched</div>
            </div>
            <div style={{ padding: '12px 16px', background: eodMatchResult.unmatched.length > 0 ? 'var(--critical-bg)' : 'var(--bg2)', border: `1px solid ${eodMatchResult.unmatched.length > 0 ? '#fecaca' : 'var(--border)'}`, borderRadius: 7, textAlign: 'center' as const }}>
              <div style={{ fontSize: 24, fontFamily: 'var(--font-mono)', fontWeight: 600, color: eodMatchResult.unmatched.length > 0 ? 'var(--critical)' : 'var(--text3)' }}>{eodMatchResult.unmatched.length}</div>
              <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Unmatched</div>
            </div>
          </div>
          {eodMatchResult.unmatched.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <p style={{ fontSize: 12, color: 'var(--critical)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}><AlertCircle size={13} /> These orders had no AWB — will remain pending:</p>
              <div style={{ border: '1px solid #fecaca', borderRadius: 6, maxHeight: 120, overflowY: 'auto' }}>
                {eodMatchResult.unmatched.map(o => (
                  <div key={o.orderId} style={{ padding: '6px 12px', borderBottom: '1px solid #fecaca', fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--critical)' }}>{o.customerName} — {o.sku}</div>
                ))}
              </div>
            </div>
          )}
          <p style={{ color: 'var(--text2)', fontSize: 13, marginBottom: 4 }}>Matched orders will be marked dispatched with their AWB numbers. This cannot be undone.</p>
          <ModalActions onCancel={() => setShowEodConfirm(false)} onConfirm={confirmEOD} confirmLabel="Confirm & Mark Dispatched" confirmColor="var(--dispatched)" />
        </Modal>
      )}

      {/* ── Header ── */}
      <style>{`
        @media (max-width: 767px) {
          .dl-sidebar { display: none !important; }
          .dl-header { display: none !important; }
          .dl-content-wrap { min-height: 100dvh !important; }
          main { padding: calc(52px + 12px) 0 calc(58px + env(safe-area-inset-bottom, 0px) + 78px) !important; max-width: 100% !important; }
          main > div { padding-left: 14px; padding-right: 14px; }
        }
        .dl-nav { -webkit-overflow-scrolling: touch; scrollbar-width: none; }
        .dl-nav::-webkit-scrollbar { display: none; }
        @media print {
          body { margin: 10mm; }
          button, .no-print { display: none !important; }
          html, body, .pick-print-area, .pick-scroll {
            max-height: none !important; height: auto !important; overflow: visible !important;
          }
          thead { display: table-header-group; }
          tfoot { display: table-row-group; }
          .pick-total-row { position: static !important; }
          tr, td, th { page-break-inside: avoid; }
          table { page-break-inside: auto; width: 100% !important; }
          /* When the dispatch checklist is open, print ONLY it, laid out for A4. */
          body.checklist-printing { background: #fff !important; }
          body.checklist-printing .dl-app-root { display: none !important; }
          body.checklist-printing .dl-checklist-overlay {
            position: static !important; inset: auto !important; background: none !important;
            padding: 0 !important; margin: 0 !important; overflow: visible !important; display: block !important;
          }
          body.checklist-printing .dl-checklist-card {
            box-shadow: none !important; border: none !important; max-width: none !important;
            width: 100% !important; margin: 0 !important; padding: 0 !important; border-radius: 0 !important;
          }
          body.checklist-printing .dl-checklist-overlay .no-print { display: none !important; }
          body.checklist-printing .dl-checklist-card table { font-size: 12pt !important; }
          body.checklist-printing .dl-checklist-card th,
          body.checklist-printing .dl-checklist-card td { padding: 6px 10px !important; }
          @page { size: A4; margin: 12mm; }
        }
      `}</style>
      {isMobile && (() => {
        const curKey = tab === 'warehouse' ? `wh:${warehouseTab}` : tab
        const go = (k: string) => { if (k.startsWith('wh:')) { setWarehouseTab(k.slice(3) as typeof warehouseTab); setTab('warehouse') } else { setTab(k as Tab) } }
        const sectionOf = (k: string): NavItem['section'] => navItems.find(i => i.key === k)?.section ?? 'orders'
        const activeSection = tab === 'warehouse' ? (warehouseTab.startsWith('store-') ? 'store' : warehouseTab.startsWith('pack-') ? 'pack' : warehouseTab.startsWith('dispatch-') ? 'dispatch' : warehouseTab.startsWith('returns-') ? 'returns' : warehouseTab === 'products' ? 'settings' : MAKE_WT_TO_SLUG[warehouseTab] ? 'make' : 'warehouse') : sectionOf(tab)
        const nItem = (keyName: string): TabItem | null => { const it = navItems.find(i => i.key === keyName && i.show); return it ? { key: it.key, label: it.label, badge: it.count } : null }
        // Orders has 14 tabs → show 5 primary + a "More" sheet. Warehouse/Settings have few tabs →
        // show ALL of them in the scrolling row (so nothing, e.g. Inventory, is ever omitted).
        let sectionTabs: TabItem[]
        if (activeSection === 'orders') {
          sectionTabs = ['import', 'plan', 'review', 'calllens', 'allorders'].map(nItem).filter(Boolean) as TabItem[]
        } else {
          sectionTabs = navItems.filter(i => i.section === activeSection && i.show)
            .map(i => ({ key: i.key, label: i.label, badge: i.count })) as TabItem[]
        }
        const moreGroups: SheetGroup[] = activeSection === 'orders' ? [
          { title: 'Ops', items: ['private'].map(nItem).filter(Boolean) as TabItem[] },
          { title: 'Account', items: [{ key: 'signout', label: 'Sign out' }] },
        ].filter(g => g.items.length) : [{ title: 'Account', items: [{ key: 'signout', label: 'Sign out' }] }]
        const bottomNav = [
          { key: 'orders', label: 'Orders', icon: <Package size={19} /> },
          ...(navItems.some(i => i.section === 'make' && i.show) ? [{ key: 'make', label: 'Make', icon: <Factory size={19} /> }] : []),
          ...(navItems.some(i => i.section === 'pack' && i.show) ? [{ key: 'pack', label: 'Pack', icon: <PackageCheck size={19} /> }] : []),
          ...(navItems.some(i => i.section === 'store' && i.show) ? [{ key: 'store', label: 'Store', icon: <Archive size={19} /> }] : []),
          ...(navItems.some(i => i.section === 'dispatch' && i.show) ? [{ key: 'dispatch', label: 'Dispatch', icon: <Truck size={19} /> }] : []),
          ...(navItems.some(i => i.section === 'returns' && i.show) ? [{ key: 'returns', label: 'Returns', icon: <Undo2 size={19} /> }] : []),
          ...(navItems.some(i => i.section === 'money' && i.show) ? [{ key: 'money', label: 'Money', icon: <BarChart3 size={19} /> }] : []),
          { key: 'settings', label: 'Settings', icon: <SettingsIcon size={19} /> },
        ]
        const goSection = (sec: string) => { const first = navItems.find(i => i.section === sec && i.show); if (first) go(first.key) }
        return (
          <>
            <MobileShell sectionTabs={sectionTabs} activeTab={curKey} onTab={go}
              onMore={moreGroups.length ? () => setMoreOpen(true) : undefined}
              onSearch={() => setMobileSearchOpen(true)}
              bottomNav={bottomNav} activeSection={activeSection} onSection={goSection} />
            <MoreSheet open={moreOpen} groups={moreGroups} onPick={(k) => { if (k === 'signout') { setMoreOpen(false); setShowLogoutConfirm(true) } else { go(k) } }} onClose={() => setMoreOpen(false)} />
            {mobileSearchOpen && (
              <div style={{ position: 'fixed' as const, inset: 0, background: 'var(--bg)', zIndex: 60, display: 'flex', flexDirection: 'column' as const }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 'calc(env(safe-area-inset-top, 0px) + 10px) 12px 10px', borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
                  <input autoFocus value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="Order · AWB · frame · box · SKU"
                    style={{ flex: 1, height: 42, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg2)', padding: '0 12px', fontSize: 16, color: 'var(--text)', outline: 'none' }} />
                  <button onClick={() => { setSearchQuery(''); setMobileSearchOpen(false) }} style={{ background: 'none', border: 'none', color: 'var(--accent)', fontSize: 15, fontWeight: 600, cursor: 'pointer', padding: '0 4px' }}>Cancel</button>
                </div>
                <div style={{ flex: 1, overflowY: 'auto' as const }}>
                  {searchQuery.trim().length >= 3 && searchResults.length === 0 && unitCount === 0 && (
                    <div style={{ padding: 40, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 14 }}>Nothing found</div>
                  )}
                  {findRows(() => { setSearchQuery(''); setMobileSearchOpen(false) }, { fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text)' })}
                  {searchResults.slice(0, 100).map(order => (
                    <button key={order.id} onClick={() => { setHistoryOrder(order); setSearchQuery(''); setMobileSearchOpen(false) }}
                      style={{ width: '100%', padding: '12px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left' as const }}>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>{order.order_id}</div>
                      <div style={{ fontSize: 13.5, fontWeight: 500, margin: '2px 0' }}>{order.customer_name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{order.sku}{order.tracking_number ? ` · ${order.tracking_number}` : ''}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )
      })()}
      {!isMobile && (<Sidebar items={navItems} tab={tab === 'warehouse' ? `wh:${warehouseTab}` : tab} setTab={(k) => { if (k.startsWith('wh:')) { setWarehouseTab(k.slice(3) as typeof warehouseTab); setTab('warehouse') } else { setTab(k as Tab) } }} username={user.user_metadata?.name?.split(' ')[0] || user.email?.split('@')[0] || ''} onSignOut={() => setShowLogoutConfirm(true)} />)}

      {/* Find — journey of a frame, box or SKU, opened from the top search */}
      {findTarget && (
        <FindPanel target={findTarget} isOwner={isOwner} userId={user.id} isMobile={isMobile}
          onClose={() => setFindTarget(null)} onOpenOrder={id => void openOrderById(id)} onFind={setFindTarget} />
      )}

      {/* Floating "+ Request" — on every tab except the Requests list itself */}
      {tab !== 'requests' && (
        <RequestButton
          tabKey={tab === 'warehouse' ? `wh:${warehouseTab}` : tab}
          tabLabel={navItems.find(i => i.key === (tab === 'warehouse' ? `wh:${warehouseTab}` : tab))?.label || (tab === 'warehouse' ? `wh:${warehouseTab}` : tab)}
          userEmail={user.email || ''}
          isMobile={isMobile}
          raised={isMobile && tab === 'plan'}
          onSubmitted={() => setReqBump(b => b + 1)}
        />
      )}
      <div className="dl-content-wrap" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' as const, minHeight: '100vh' }}>
      {!isMobile && <header className="dl-header" style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', padding: '0 32px', height: 56, display: 'flex', alignItems: 'center', position: 'sticky' as const, top: 0, zIndex: 100, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
        <div className="dl-logo" style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 32, flexShrink: 0 }}>
          <div style={{ width: 30, height: 30, background: 'var(--accent)', borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-mono)', fontWeight: 500, fontSize: 14, color: '#fff' }}>D</div>
          <span className="dl-wordmark" style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, fontSize: 15, color: 'var(--text)' }}>DispatchLens</span>
        </div>
        <nav ref={navRef} className="dl-nav" style={{ display: 'flex', alignItems: 'center', gap: 2, flex: 1, minWidth: 0, overflowX: 'auto' as const }}>
          {/* Pipeline stages, in workflow order, joined by chevrons */}
          {([
            { key: 'import', label: 'Import', count: 0, show: effectiveAccess.can_import },
            { key: 'plan', label: 'Plan', count: activeOrders.length, show: effectiveAccess.can_plan },
            { key: 'review', label: 'Review', count: reviewCount, show: effectiveAccess.can_review },
            { key: 'picklist', label: 'Picklist', count: dispatchTodayCount, show: effectiveAccess.can_picklist },
            { key: 'dispatched', label: 'Dispatched', count: fullLoaded ? dispatchedOrders.length : (dispatchedCount ?? dispatchedOrders.length), show: effectiveAccess.can_dispatched },
            { key: 'eod', label: 'EOD', count: 0, show: effectiveAccess.can_eod },
          ] as { key: Tab; label: string; count: number; show: boolean }[]).filter(t => t.show).map(({ key, label, count }, i) => (
            <span key={key} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
              {i > 0 && <span style={{ color: 'var(--text3)', fontSize: 11, margin: '0 1px', userSelect: 'none' as const }}>›</span>}
              <button data-active={tab === key} onClick={() => setTab(key)} style={{
                padding: '6px 11px', border: 'none', borderRadius: 6,
                background: tab === key ? 'var(--accent-bg)' : 'transparent',
                color: tab === key ? 'var(--accent)' : 'var(--text2)',
                fontFamily: 'var(--font-sans)', fontWeight: tab === key ? 600 : 400, fontSize: 13,
                cursor: 'pointer', transition: 'all 0.15s',
                display: 'flex', alignItems: 'center', gap: 5,
                position: 'relative' as const, whiteSpace: 'nowrap' as const,
              }}>
                {label}
                {count > 0 && (
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, background: tab === key ? 'var(--surface)' : 'var(--bg2)', color: tab === key ? 'var(--accent)' : 'var(--text3)', borderRadius: 8, padding: '1px 6px' }}>{count}</span>
                )}
                {key === 'review' && reviewCount > 0 && (
                  <span style={{ position: 'absolute' as const, top: 2, right: 2, width: 6, height: 6, borderRadius: '50%', background: 'var(--today)' }} />
                )}
              </button>
            </span>
          ))}
          <div style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 10px', flexShrink: 0 }} />
          {/* Non-pipeline cluster */}
          {([
            { key: 'returns', label: 'Returns', show: effectiveAccess.can_returns },
            { key: 'returnstest', label: 'Returns test', show: !!effectiveAccess.can_returns_test },
            { key: 'allorders', label: 'All Orders', show: effectiveAccess.can_allorders },
            { key: 'calllens', label: 'CallLens', show: effectiveAccess.can_calllens },
            { key: 'skumap', label: 'SKU Map', show: effectiveAccess.can_users },
            { key: 'handling', label: 'Handling Time', show: effectiveAccess.can_handling },
            { key: 'warehouse', label: 'Warehouse', show: effectiveAccess.can_wh_stock || access.can_wh_coating || access.can_wh_coating_orders || access.can_wh_picking || access.can_wh_inventory || access.can_wh_barcodes || access.can_wh_pack_generate || access.can_wh_pack_scan || access.can_wh_pack_inventory || access.can_wh_pack_rto || access.can_wh_pack_units },
            { key: 'recon', label: 'Recon', show: effectiveAccess.can_recon },
            { key: 'otdr', label: 'OTDR', show: effectiveAccess.can_otdr },
            { key: 'reports', label: isOwner && pendingReports > 0 ? `Reports (${pendingReports})` : 'Reports', show: effectiveAccess.can_reports },
            { key: 'delays', label: 'Delays', show: effectiveAccess.can_delays },
            { key: 'users', label: 'Users', show: effectiveAccess.can_users },
          ] as { key: Tab; label: string; show: boolean }[]).filter(t => t.show).map(({ key, label }) => (
            <button key={key} onClick={() => setTab(key)} style={{
              padding: '6px 10px', border: 'none', borderRadius: 6,
              background: tab === key ? 'var(--accent-bg)' : 'transparent',
              color: tab === key ? 'var(--accent)' : 'var(--text3)',
              fontFamily: 'var(--font-sans)', fontWeight: tab === key ? 600 : 400, fontSize: 12.5,
              cursor: 'pointer', transition: 'all 0.15s', whiteSpace: 'nowrap' as const, flexShrink: 0,
            }}>
              {label}
            </button>
          ))}
        </nav>
        <div className="dl-right" style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
          {/* Global search */}
          <div style={{ position: 'relative' as const }}>
            <div className={`dl-search-wrap${showSearch ? ' dl-search-open' : ''}`} style={{
              display: 'flex', alignItems: 'center', gap: 8,
              background: 'var(--bg2)', border: '1px solid var(--border)',
              borderRadius: 7, padding: '5px 12px',
              transition: 'width 0.2s, border-color 0.15s',
              width: showSearch ? 240 : 160,
              overflow: 'hidden',
            }}>
              <Search size={13} style={{ color: 'var(--text3)', flexShrink: 0 }} />
              <input
                value={searchQuery}
                onChange={e => { const v = e.target.value; setSearchQuery(v); setShowSearch(true); if (v.includes(',') && v.trim().length >= 3) setMultiSearchOpen(true) }}
                onFocus={() => setShowSearch(true)}
                onKeyDown={e => { if (e.key === 'Enter' && searchQuery.includes(',')) setMultiSearchOpen(true); if (e.key === 'Escape') { setMultiSearchOpen(false); setShowSearch(false) } }}
                onBlur={() => setTimeout(() => setShowSearch(false), 200)}
                ref={searchInputRef}
                placeholder="Order · AWB · frame · box · SKU  ⌘K"
                style={{
                  border: 'none', background: 'transparent',
                  color: 'var(--text)', fontSize: 13, outline: 'none',
                  width: '100%', fontFamily: 'var(--font-sans)',
                }}
              />
              {searchQuery && (
                <button onClick={() => { setSearchQuery(''); setShowSearch(false); setMultiSearchOpen(false) }}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0, lineHeight: 1 }}>
                  <X size={12} />
                </button>
              )}
            </div>
            {/* Search results dropdown */}
            {showSearch && !searchQuery.includes(',') && (searchResults.length > 0 || unitCount > 0) && (
              <div style={{
                position: 'fixed' as const,
                top: 56, right: 156,
                width: 360, zIndex: 300,
                background: 'var(--surface)', border: '1px solid var(--border)',
                borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                // Scrolls when there are more results than fit on screen.
                maxHeight: 'min(70vh, 560px)', overflowY: 'auto' as const, overscrollBehavior: 'contain' as const,
              }}>
                <div style={{ position: 'sticky' as const, top: 0, background: 'var(--surface)', zIndex: 1, padding: '8px 12px 6px', borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                  {searchResults.length + unitCount} result{searchResults.length + unitCount !== 1 ? 's' : ''}
                </div>
                {findRows(() => { setSearchQuery(''); setShowSearch(false) }, { fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text)' })}
                {searchResults.slice(0, 100).map(order => {
                  const lu = liveUrgency(order); const uc = { CRITICAL: 'var(--critical)', TODAY: 'var(--today)', PLAN: 'var(--plan)', HOLD: 'var(--hold)' }[lu as string] || 'var(--text3)'
                  return (
                    <button key={order.id}
                      onMouseDown={() => { setHistoryOrder(order); setSearchQuery(''); setShowSearch(false) }}
                      style={{
                        width: '100%', padding: '10px 14px',
                        background: 'none', border: 'none', borderBottom: '1px solid var(--border)',
                        cursor: 'pointer', textAlign: 'left' as const,
                        display: 'flex', alignItems: 'center', gap: 10,
                        transition: 'background 0.1s',
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = 'var(--bg2)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'none'}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{order.order_id}</span>
                          {lu && <span style={{ fontSize: 9, fontFamily: 'var(--font-mono)', fontWeight: 600, color: uc, flexShrink: 0 }}>{lu}</span>}
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <span style={{ fontSize: 12, color: 'var(--text)', fontWeight: 500 }}>{order.customer_name}</span>
                          <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{order.sku}</span>
                        </div>
                      </div>
                      <div style={{ flexShrink: 0, fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                        {order.is_dispatched ? '✓ dispatched' : order.is_cancelled ? 'cancelled' : order.plan_decision === 'scheduled' ? `📅 ${order.scheduled_date ? new Date(order.scheduled_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}` : order.plan_decision}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
            {showSearch && !searchQuery.includes(',') && searchQuery.length >= 3 && searchResults.length === 0 && unitCount === 0 && (
              <div style={{
                position: 'fixed' as const, top: 56, right: 156,
                width: 280, zIndex: 300,
                background: 'var(--surface)', border: '1px solid var(--border)',
                borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                padding: '16px', textAlign: 'center' as const,
                color: 'var(--text3)', fontSize: 13,
              }}>
                Nothing found
              </div>
            )}

            {multiSearchOpen && searchQuery.includes(',') && (
              <div onMouseDown={() => setMultiSearchOpen(false)}
                style={{ position: 'fixed' as const, inset: 0, zIndex: 400, background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 80 }}>
                <div onMouseDown={e => e.stopPropagation()}
                  style={{ width: 'min(560px, 92vw)', maxHeight: '78vh', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.2)', display: 'flex', flexDirection: 'column' as const, overflow: 'hidden' }}>
                  <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Search size={15} style={{ color: 'var(--text3)' }} />
                    <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>Multi-order search</span>
                    <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{searchResults.length} found{notFoundTerms.length ? ` \u00b7 ${notFoundTerms.length} not found` : ''}</span>
                    <button onClick={() => setMultiSearchOpen(false)} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', display: 'flex' }}><X size={16} /></button>
                  </div>
                  <div style={{ overflowY: 'auto' as const, flex: 1 }}>
                    {searchResults.map(order => { const u = orderLatestUpdate(order); const t = UPD_TONE[u.tone]; return (
                      <button key={order.id} onClick={() => setHistoryOrder(order)}
                        style={{ width: '100%', textAlign: 'left' as const, padding: '12px 16px', background: 'none', border: 'none', borderBottom: '1px solid var(--border)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12 }}
                        onMouseEnter={e => e.currentTarget.style.background = 'var(--bg2)'} onMouseLeave={e => e.currentTarget.style.background = 'none'}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 3, flexWrap: 'wrap' as const }}>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, maxWidth: 170 }}>{order.order_id}</span>
                            <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: 500 }}>{order.customer_name}</span>
                            <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{order.sku}</span>
                          </div>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: t.c, background: t.b, padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap' as const, flexShrink: 0 }}>{u.label}</span>
                            {u.detail && <span style={{ fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{u.detail}</span>}
                          </div>
                        </div>
                        <ArrowRight size={15} style={{ color: 'var(--text3)', flexShrink: 0 }} />
                      </button>
                    ) })}
                    {notFoundTerms.map(t => (
                      <div key={t} style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg2)' }}>
                        <AlertCircle size={14} style={{ color: 'var(--text3)', flexShrink: 0 }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{t} \u2014 no order found</span>
                      </div>
                    ))}
                    {searchResults.length === 0 && notFoundTerms.length === 0 && (
                      <div style={{ padding: 32, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Paste comma-separated orders or AWBs to search several at once.</div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <span className="dl-date-pill" style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)', background: 'var(--bg2)', padding: '4px 10px', borderRadius: 20, border: '1px solid var(--border)', whiteSpace: 'nowrap' as const }}>
            {new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {user.user_metadata?.avatar_url && <img src={user.user_metadata.avatar_url} alt="" style={{ width: 28, height: 28, borderRadius: '50%' }} />}
            <span className="dl-username" style={{ fontSize: 13, color: 'var(--text2)' }}>{user.user_metadata?.name?.split(' ')[0] || user.email?.split('@')[0]}</span>
          </div>
          <button onClick={() => setShowLogoutConfirm(true)} title="Sign out" style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text3)', cursor: 'pointer', padding: '5px 8px', display: 'flex', alignItems: 'center', marginLeft: 4 }}><LogOut size={13} /></button>
        </div>
      </header>}

      <main style={{ flex: 1, padding: isMobile ? '28px 32px calc(150px + env(safe-area-inset-bottom, 0px))' : '28px 32px 104px', maxWidth: 1600, margin: '0 auto', width: '100%' }}>

        {/* ════ IMPORT ════ */}
        {tab === 'import' && effectiveAccess.can_import && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h1 style={{ fontSize: 18, fontWeight: 600 }}>Import Orders</h1>
              {orders.length > 0 && (
                <span style={{ fontSize: 13, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                  {orders.filter(o => !o.is_cancelled && !o.is_dispatched).length} active orders in pool
                </span>
              )}
            </div>
            <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
                  {[
                    { key: 'dl', label: 'DELHIVERY', color: '#7c3aed', text: delhiveryText, set: setDelhiveryText },
                    { key: 'bd', label: 'BLUEDART', color: '#2563eb', text: bluedartText, set: setBluedartText },
                  ].map(({ key, label, color, text, set }) => (
                    <div key={key} style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 500, color: 'var(--text2)', letterSpacing: '0.05em' }}>{label}</span>
                        {text.trim() && <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)' }}>~{text.trim().split('\n').length - 1} rows</span>}
                      </div>
                      <textarea value={text} onChange={e => set(e.target.value)}
                        placeholder={`Copy from ${label} planning sheet (include header row) and paste here`}
                        style={{ height: 260, width: '100%', padding: '12px 14px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 7, color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 12, resize: 'vertical' as const, outline: 'none', lineHeight: 1.5, transition: 'border-color 0.15s' }}
                        onFocus={e => e.target.style.borderColor = color}
                        onBlur={e => e.target.style.borderColor = 'var(--border)'}
                      />
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <button onClick={prepareImport} disabled={importing || preparingImport || (!delhiveryText.trim() && !bluedartText.trim())} style={{ padding: '9px 22px', borderRadius: 7, background: importing || preparingImport || (!delhiveryText.trim() && !bluedartText.trim()) ? 'var(--bg2)' : 'var(--accent)', border: 'none', color: importing || preparingImport || (!delhiveryText.trim() && !bluedartText.trim()) ? 'var(--text3)' : '#fff', fontWeight: 600, fontSize: 14, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Upload size={15} />{importing ? 'Importing…' : preparingImport ? 'Checking…' : 'Import Orders'}
                  </button>
                  {importPreview && (() => {
                    const p = importPreview
                    const canConfirm = p.blocks.length === 0 && (p.warnings.length === 0 || importAck)
                    const fmtD = (d: string) => d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '\u2014'
                    return (
                      <div onMouseDown={() => setImportPreview(null)} style={{ position: 'fixed' as const, inset: 0, zIndex: 500, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                        <div onMouseDown={e => e.stopPropagation()} style={{ width: 'min(540px, 96vw)', maxHeight: '86vh', overflowY: 'auto' as const, background: 'var(--surface)', borderRadius: 14, boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}>
                          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
                            <Upload size={18} style={{ color: 'var(--accent)' }} />
                            <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>Review before importing</span>
                          </div>
                          <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column' as const, gap: 14 }}>
                            <div style={{ display: 'flex', gap: 10 }}>
                              <div style={{ flex: 1, background: 'var(--bg2)', borderRadius: 10, padding: 12 }}><div style={{ fontSize: 12, color: 'var(--text3)' }}>Bluedart</div><div style={{ fontSize: 24, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>{p.bdCount}</div></div>
                              <div style={{ flex: 1, background: 'var(--bg2)', borderRadius: 10, padding: 12 }}><div style={{ fontSize: 12, color: 'var(--text3)' }}>Delhivery</div><div style={{ fontSize: 24, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>{p.dlCount}</div></div>
                              <div style={{ flex: 1.4, background: 'var(--bg2)', borderRadius: 10, padding: 12 }}><div style={{ fontSize: 12, color: 'var(--text3)' }}>Order dates</div><div style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>{fmtD(p.oldest)} \u2013 {fmtD(p.newest)}</div></div>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
                              {p.blocks.map((b, i) => (
                                <div key={'b' + i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'var(--critical-bg)', border: '1px solid #fecaca', borderRadius: 10, padding: '11px 12px' }}>
                                  <Ban size={18} style={{ color: 'var(--critical)', flexShrink: 0, marginTop: 1 }} />
                                  <div style={{ fontSize: 13, color: 'var(--critical)', fontWeight: 500 }}>{b}</div>
                                </div>
                              ))}
                              {p.warnings.map((w, i) => (
                                <div key={'w' + i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'var(--today-bg)', border: '1px solid #fed7aa', borderRadius: 10, padding: '11px 12px' }}>
                                  <AlertTriangle size={18} style={{ color: 'var(--today)', flexShrink: 0, marginTop: 1 }} />
                                  <div style={{ fontSize: 13, color: 'var(--today)', fontWeight: 500 }}>{w}</div>
                                </div>
                              ))}
                              {p.dupCount > 0 && (
                                <div style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'var(--bg2)', borderRadius: 10, padding: '11px 12px' }}>
                                  <AlertCircle size={18} style={{ color: 'var(--text3)', flexShrink: 0 }} />
                                  <div style={{ fontSize: 13, color: 'var(--text2)' }}>{p.dupCount} of {p.total} order IDs already exist \u2014 they&apos;ll be updated, not added.</div>
                                </div>
                              )}
                              {p.blocks.length === 0 && p.warnings.length === 0 && p.dupCount === 0 && (
                                <div style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'var(--dispatched-bg)', borderRadius: 10, padding: '11px 12px' }}>
                                  <CheckCircle size={18} style={{ color: 'var(--dispatched)', flexShrink: 0 }} />
                                  <div style={{ fontSize: 13, color: 'var(--dispatched)' }}>No issues found. {p.total} order{p.total !== 1 ? 's' : ''} ready to import.</div>
                                </div>
                              )}
                            </div>
                            {p.blocks.length === 0 && p.warnings.length > 0 && (
                              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
                                <input type="checkbox" checked={importAck} onChange={e => setImportAck(e.target.checked)} style={{ width: 16, height: 16 }} />
                                I&apos;ve checked this \u2014 import anyway
                              </label>
                            )}
                            {p.blocks.length > 0 && (
                              <div style={{ fontSize: 12, color: 'var(--critical)' }}>Fix the section or file above \u2014 this can&apos;t be imported as-is.</div>
                            )}
                          </div>
                          <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border)', display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                            <button onClick={() => setImportPreview(null)} style={{ padding: '8px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                            <button onClick={() => { if (!canConfirm) return; setImportPreview(null); handleImport() }} disabled={!canConfirm}
                              style={{ padding: '8px 16px', borderRadius: 7, border: 'none', background: canConfirm ? 'var(--accent)' : 'var(--bg2)', color: canConfirm ? '#fff' : 'var(--text3)', fontSize: 13, fontWeight: 700, cursor: canConfirm ? 'pointer' : 'default' }}>Import {p.total} order{p.total !== 1 ? 's' : ''}</button>
                          </div>
                        </div>
                      </div>
                    )
                  })()}
                  {importResult && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dispatched)', fontSize: 13, fontWeight: 500 }}>
                      <CheckCircle size={15} />{importResult.added} orders imported
                      {importResult.skipped > 0 && <span style={{ color: 'var(--text3)' }}>· {importResult.skipped} skipped</span>}
                      {importResult.unmapped > 0 && <span style={{ color: 'var(--today)', display: 'flex', alignItems: 'center', gap: 4 }}>· <AlertTriangle size={13} /> {importResult.unmapped} unmapped SKU{importResult.unmapped !== 1 ? 's' : ''}</span>}
                    </div>
                  )}
                  {orders.length > 0 && (
                    <button onClick={() => setTab('plan')} style={{ marginLeft: 'auto', padding: '9px 18px', borderRadius: 7, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                      Go to Plan <ArrowRight size={14} />
                    </button>
                  )}
                </div>
                {importResult && importResult.unmapped > 0 && (
                  <div style={{ padding: '12px 16px', background: 'var(--today-bg)', border: '1px solid #fed7aa', borderRadius: 8, color: 'var(--today)', fontSize: 13, display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AlertTriangle size={15} />
                      {importResult.unmapped} order{importResult.unmapped !== 1 ? 's' : ''} across {importResult.unmappedSkus.length} SKU{importResult.unmappedSkus.length !== 1 ? 's' : ''} couldn&apos;t resolve a barcode. Map these in the SKU Map tab — they can&apos;t be scan-verified until mapped (paste fallback still works).
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 6 }}>
                      {importResult.unmappedSkus.map(u => (
                        <span key={u.sku} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', background: 'var(--surface)', border: '1px solid #fed7aa', borderRadius: 5, fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>
                          {u.sku} <span style={{ color: 'var(--text3)' }}>×{u.count}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
            </>
          </div>
        )}

        {/* ════ OVERVIEW (owner) ════ */}
        {tab === 'overview' && effectiveAccess.can_owner && (
          <OverviewClient onNavigate={(k) => {
            if (k.startsWith('wh:')) { setWarehouseTab(k.slice(3) as typeof warehouseTab); setTab('warehouse') }
            else { setTab(k as Tab) }
          }} />
        )}

        {/* ════ REQUESTS (everyone) ════ */}
        {tab === 'requests' && (
          <RequestsTab
            userEmail={user.email || ''}
            onNavigate={(k) => { if (k.startsWith('wh:')) { setWarehouseTab(k.slice(3) as typeof warehouseTab); setTab('warehouse') } else { setTab(k as Tab) } }}
            onCountChange={setRequestOpenCount}
          />
        )}

        {/* ════ PLAN ════ */}
        {tab === 'plan' && effectiveAccess.can_plan && isMobile && (
          <PlanMobileCards
            orders={filteredActive}
            stats={[
              { label: 'Active', value: activeOrders.length, tone: 'accent' as const, onClick: () => toggleFilter('ALL' as ActiveFilter) },
              { label: 'Undecided', value: undecidedCount, onClick: () => toggleFilter('undecided' as ActiveFilter) },
              { label: 'Scheduled', value: scheduledCount, tone: 'ok' as const, onClick: () => toggleFilter('scheduled' as ActiveFilter) },
              { label: 'Today', value: dispatchTodayCount, tone: 'today' as const, onClick: () => toggleFilter('scheduled_today' as ActiveFilter) },
              { label: 'Slipped', value: slippedCount, tone: 'critical' as const, onClick: () => toggleFilter('slipped' as ActiveFilter) },
              { label: 'On Hold', value: holdCount, onClick: () => toggleFilter('hold' as ActiveFilter) },
              { label: 'Unfulfillable', value: unfulfillableCount, tone: 'critical' as const, onClick: () => toggleFilter('unfulfillable' as ActiveFilter) },
              { label: 'Unmapped', value: unmappedCount, onClick: () => toggleFilter('unmapped' as ActiveFilter) },
            ]}
            urgencyChips={URGENCY_ORDER.map(tier => ({ key: tier, label: tier, count: tierCounts[tier] ?? 0, active: activeFilter === tier, onClick: () => toggleFilter(tier) }))}
            selectedIds={selectedIds}
            onToggleSelect={(id) => setSelectedIds(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })}
            onDecision={(orderId, decision) => void updateDecision(orderId, decision)}
            onGenerate={generateDispatchDocs}
            genBusy={genDocs}
            genLabel={`Generate Dispatch${selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}`}
            daysLeft={displayDaysLeft}
            urgencyTone={(o) => { const u = liveUrgency(o); return u === 'CRITICAL' ? 'critical' : u === 'TODAY' ? 'today' : u === 'HOLD' ? 'plan' : 'ok' }}
            platformOf={(o) => (o.order_id || '').startsWith('0') ? 'Flipkart' : /^\d{3}-/.test(o.order_id || '') ? 'Amazon' : 'Website'}
          />
        )}
        {tab === 'plan' && effectiveAccess.can_plan && !isMobile && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 16 }}>
            {/* Flagged SKUs — sticky-unfulfillable. New imports of these auto-go unfulfillable
                and they drop out of the picklist. Mark fulfillable to release. */}
            {Object.keys(flaggedSkus).length > 0 && (
              <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' as const }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '11px 14px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)' }}>
                  <span style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}><Flag size={15} style={{ color: 'var(--critical)' }} /> SKUs marked unfulfillable</span>
                  <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{Object.keys(flaggedSkus).length} flagged</span>
                </div>
                {Object.entries(flaggedSkus).sort((a, b) => b[1].set_at.localeCompare(a[1].set_at)).map(([sku, f], i, arr) => {
                  const affected = orders.filter(o => (o.barcode_sku === sku || o.sku === sku) && o.plan_decision === 'unfulfillable' && !o.is_cancelled && !o.is_dispatched).length
                  const when = f.set_at ? new Date(f.set_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''
                  return (
                    <div key={sku} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 14px', borderBottom: i < arr.length - 1 ? '1px solid var(--border)' : 'none' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 700 }}>{sku}</div>
                        <div style={{ fontSize: 12, color: 'var(--text3)' }}>{f.reason}{f.note ? ` · "${f.note}"` : ''}{when ? ` · flagged ${when}` : ''}{f.set_by ? ` by ${f.set_by.split('@')[0]}` : ''}</div>
                      </div>
                      <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--critical)', background: 'var(--critical-bg)', padding: '2px 8px', borderRadius: 6, whiteSpace: 'nowrap' as const }}>{affected} order{affected === 1 ? '' : 's'}</span>
                      <button onClick={() => setFulfillableConfirm({ sku, count: affected })}
                        style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' as const }}>
                        Mark fulfillable
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            {/* Overdue backlog banner — mirrors the EOD 'undecided' banner pattern */}
            {overdueCount > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--critical-bg)', border: '1px solid #fecaca', borderRadius: 8, padding: '11px 16px' }}>
                <AlertTriangle size={16} style={{ color: 'var(--critical)', flexShrink: 0 }} />
                <span style={{ fontSize: 13, color: 'var(--critical)', fontWeight: 600 }}>
                  {overdueCount} order{overdueCount === 1 ? ' is' : 's are'} overdue — the dispatch date has already passed.
                </span>
                <button onClick={() => setActiveFilter(activeFilter === 'undecided' ? 'ALL' : 'undecided')}
                  style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 600, color: '#fff', background: 'var(--critical)', border: 'none', borderRadius: 6, padding: '5px 12px', cursor: 'pointer', whiteSpace: 'nowrap' as const }}>
                  {activeFilter === 'undecided' ? 'Show all' : 'Review undecided'}
                </button>
              </div>
            )}
            {/* KPI cards */}
            <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' as const, alignItems: 'flex-start' }}>
              {([
                { label: 'Pipeline', cards: [
                  { key: 'ALL' as ActiveFilter, label: 'Total Active', value: activeOrders.length, problem: false },
                  { key: 'undecided' as ActiveFilter, label: 'Undecided', value: undecidedCount, problem: false },
                  { key: 'scheduled' as ActiveFilter, label: 'Scheduled', value: scheduledCount, problem: false },
                  { key: 'scheduled_today' as ActiveFilter, label: 'Going Today', value: dispatchTodayCount, problem: false },
                ] },
                { label: 'Needs attention', cards: [
                  { key: 'slipped' as ActiveFilter, label: 'Slipped', value: slippedCount, problem: true },
                  { key: 'hold' as ActiveFilter, label: 'On Hold', value: holdCount, problem: false },
                  { key: 'unfulfillable' as ActiveFilter, label: 'Unfulfillable', value: unfulfillableCount, problem: true },
                  { key: 'unmapped' as ActiveFilter, label: 'Unmapped SKU', value: unmappedCount, problem: false },
                ] },
              ] as { label: string; cards: { key: ActiveFilter; label: string; value: number; problem: boolean }[] }[]).map(group => (
                <div key={group.label}>
                  <div style={{ fontSize: 10.5, letterSpacing: '0.1em', textTransform: 'uppercase' as const, color: 'var(--ink-3)', fontWeight: 600, marginBottom: 8, paddingLeft: 2 }}>{group.label}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(96px, 1fr))', gap: 8 }}>
                    {group.cards.map(kpi => {
                      const isActive = activeFilter === kpi.key
                      const numColor = isActive ? 'var(--accent-solid)' : (kpi.problem && kpi.value > 0 ? 'var(--red)' : 'var(--ink)')
                      return (
                        <button key={kpi.key} onClick={() => toggleFilter(kpi.key)} style={{
                          padding: '10px 14px', minWidth: 96,
                          background: isActive ? 'var(--accent-soft)' : 'var(--surface)',
                          border: `1px solid ${isActive ? 'var(--accent-line)' : 'var(--border)'}`,
                          borderRadius: 12, cursor: 'pointer',
                          display: 'flex', flexDirection: 'column' as const, gap: 2, textAlign: 'left' as const,
                          boxShadow: isActive ? 'none' : 'var(--shadow)',
                          opacity: kpi.value === 0 && !isActive ? 0.5 : 1,
                          transition: 'all 0.15s', outline: 'none',
                        }}>
                          <span style={{ color: numColor, fontFamily: 'var(--font-mono)', fontSize: 22, fontWeight: 600, lineHeight: 1 }}>{kpi.value}</span>
                          <span style={{ color: 'var(--ink-2)', fontSize: 11, fontWeight: 600, marginTop: 2 }}>{kpi.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
              <div style={{ flex: 1 }} />
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {URGENCY_ORDER.map(tier => {
                  const uc = urgencyStyle(tier)
                  const isActive = activeFilter === tier
                  return (
                    <button key={tier} onClick={() => toggleFilter(tier)} style={{ padding: '5px 12px', borderRadius: 6, border: `1px solid ${isActive ? uc.border : 'var(--border)'}`, background: isActive ? uc.bg : 'var(--surface)', color: isActive ? uc.color : 'var(--text2)', fontSize: 11, fontFamily: 'var(--font-mono)', cursor: 'pointer', fontWeight: 500 }}>
                      {tier}{tierCounts[tier] ? ` (${tierCounts[tier]})` : ''}
                    </button>
                  )
                })}
                <div style={{ display: 'flex', gap: 2, background: 'var(--bg2)', padding: 2, borderRadius: 6 }} title="Filter by dispatch-doc generation">
                  {([['ALL', 'All'], ['not', 'Not generated'], ['generated', 'Generated']] as const).map(([val, label]) => (
                    <button key={val} onClick={() => setGenFilter(val)}
                      style={{ padding: '4px 9px', borderRadius: 4, border: 'none', cursor: 'pointer', fontSize: 11, fontWeight: 600,
                        background: genFilter === val ? 'var(--surface)' : 'transparent', color: genFilter === val ? 'var(--text)' : 'var(--text3)',
                        boxShadow: genFilter === val ? '0 1px 2px rgba(0,0,0,0.08)' : 'none' }}>
                      {label}
                    </button>
                  ))}
                </div>
                <button onClick={() => loadOrders()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text2)', cursor: 'pointer', padding: '5px 10px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <RefreshCw size={12} />
                </button>
                <button onClick={() => xgPlan.handleExport({ rowCount: filteredActive.length, getCsv: exportPlanXlsx, filename: `dispatch-plan-${activeFilter === 'ALL' ? 'all' : activeFilter}-${new Date().toISOString().slice(0, 10)}.xls` })} disabled={filteredActive.length === 0 || xgPlan.disabled} title="Download current view as Excel" style={{ background: filteredActive.length === 0 ? 'var(--bg2)' : 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, color: filteredActive.length === 0 ? 'var(--text3)' : 'var(--text2)', cursor: filteredActive.length === 0 ? 'not-allowed' : 'pointer', padding: '5px 12px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500 }}>
                  <Download size={12} /> {xgPlan.label}
                </button>
                <button onClick={generateDispatchDocs} disabled={genDocs || filteredActive.length === 0}
                  title={selectedIds.size > 0 ? `Generate labels + invoices for ${selectedIds.size} selected` : 'Generate labels + invoices for the current view'}
                  style={{ background: genDocs ? 'var(--bg2)' : 'var(--accent)', border: 'none', borderRadius: 6, color: genDocs ? 'var(--text3)' : '#fff', cursor: genDocs ? 'wait' : 'pointer', padding: '5px 12px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  <Printer size={12} /> {genDocs ? (genProgress || 'Generating…') : `Generate Dispatch${selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}`}
                </button>
              </div>
            </div>

            {/* Bulk bar */}
            {selectedIds.size > 0 && (
              <div style={{ background: 'var(--text)', borderRadius: 8, padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ color: '#fff', fontSize: 13, fontWeight: 600 }}>{selectedIds.size} selected</span>
                <div style={{ flex: 1 }} />
                <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12 }}>Mark as:</span>
                {([
                  { d: 'scheduled' as PlanDecision, label: 'Schedule', bg: 'var(--dispatched)' },
                  { d: 'hold' as PlanDecision, label: 'Hold', bg: 'var(--hold)' },
                  { d: 'unfulfillable' as PlanDecision, label: 'Unfulfillable', bg: 'var(--critical)' },
                ]).map(({ d, label, bg }) => (
                  <button key={d} onClick={() => { setBulkDecision(d); setShowBulkConfirm(true) }} style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: bg, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>{label}</button>
                ))}
                <button onClick={() => bulkSetPrivate(true)} title="Route selected orders to Private transport (dispatch in the Private tab)" style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#6b3fa0', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Private transport</button>
                <button onClick={() => setSelectedIds(new Set())} style={{ background: 'none', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 6, color: 'rgba(255,255,255,0.6)', cursor: 'pointer', padding: '5px 10px', fontSize: 12 }}>Clear</button>
              </div>
            )}

            {/* Table */}
            {loadingOrders ? (
              <div style={{ ...card, padding: 60, textAlign: 'center' as const, color: 'var(--text3)' }}>Loading orders…</div>
            ) : activeOrders.length === 0 ? (
              <div style={{ ...card, padding: 60, textAlign: 'center' as const, color: 'var(--text2)' }}>
                No orders imported yet. Go to Import tab.
              </div>
            ) : (
              <div style={{ ...card, overflow: 'hidden' }}>
                <div style={{ overflowX: 'auto', overflowY: 'auto' as const, maxHeight: 'calc(100vh - 300px)' }} onScroll={() => { if (showSkuPopover) setShowSkuPopover(false); if (showCourierPopover) setShowCourierPopover(false); if (showDaysPopover) setShowDaysPopover(false); if (showDispatchDatePopover) setShowDispatchDatePopover(false); if (showDispatchByPopover) setShowDispatchByPopover(false) }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13 }}>
                    <thead style={{ position: 'sticky' as const, top: 0, zIndex: 20 }}>
                      <tr style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
                        <th style={{ background: 'var(--bg2)', padding: '9px 12px', width: 36 }}>
                          <input type="checkbox" checked={allVisibleSelected} onChange={toggleSelectAll} style={{ cursor: 'pointer', width: 14, height: 14, accentColor: 'var(--accent)' }} />
                        </th>
                        {/* Priority */}
                        <th style={{ background: 'var(--bg2)', padding: '9px 12px', width: 32 }} />
                        {/* Sortable headers */}
                        {([
                          { label: 'Urgency', col: 'urgency' },
                          { label: 'Order ID', col: null },
                          { label: 'Customer', col: 'customer' },
                          { label: 'SKU_FILTER_SPECIAL', col: 'sku' },
                          { label: 'COURIER_SPECIAL', col: 'courier' },
                          { label: 'Pincode · City', col: 'pincode' },
                          { label: 'ODA', col: null },
                          { label: 'AWB', col: null },
                          { label: 'LR', col: 'lr_number' },
                          { label: 'Transit', col: 'transit' },
                          { label: 'Promise', col: 'promise' },
                          { label: 'Dispatch By', col: 'dispatch_by' },
                        ] as { label: string; col: string | null }[]).map(({ label, col }) => {
                          // Special SKU header with filter
                          if (label === 'SKU_FILTER_SPECIAL') return (
                            <th key="sku" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span onClick={() => handleColSort('sku')} style={{ color: sortCol === 'sku' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, cursor: 'pointer', userSelect: 'none' as const }}>
                                  SKU{sortCol === 'sku' ? <span style={{ marginLeft: 3 }}>{sortDir === 'asc' ? '↑' : '↓'}</span> : <span style={{ marginLeft: 3, opacity: 0.3 }}>↕</span>}
                                </span>
                                <button onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setSkuPopoverPos({ top: rect.bottom + 6, left: rect.left })
                                  setShowSkuPopover(v => !v)
                                  setShowDaysPopover(false); setShowCourierPopover(false)
                                }} style={{
                                  background: skuFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: skuFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: skuFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}>
                                  {skuFilter.size > 0 ? `${skuFilter.size} ▾` : '▾'}
                                </button>
                                {skuFilter.size > 0 && <button onClick={() => setSkuFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                              </div>
                              {showSkuPopover && (
                                <div style={{ position: 'fixed' as const, top: skuPopoverPos.top, left: skuPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 220, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>SKU</span>
                                    <button onClick={() => { setSkuFilter(new Set()); setShowSkuPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  <input value={skuSearch} onChange={e => setSkuSearch(e.target.value)} placeholder="Search SKUs…"
                                    style={{ width: '100%', padding: '5px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11, outline: 'none', marginBottom: 6, fontFamily: 'var(--font-mono)' }} />
                                  <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
                                    {Array.from(new Set([...skuFacet.map(o => o.sku), ...skuFilter])).filter(s => !skuSearch || s.toLowerCase().includes(skuSearch.toLowerCase())).sort().map(sku => {
                                      const isSelected = skuFilter.has(sku)
                                      const count = skuFacet.filter(o => o.sku === sku).length
                                      return (
                                        <button key={sku} onClick={() => setSkuFilter(prev => { const n = new Set(prev); n.has(sku) ? n.delete(sku) : n.add(sku); return n })}
                                          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                          <span style={{ width: 13, height: 13, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                            {isSelected && <span style={{ color: '#fff', fontSize: 8 }}>✓</span>}
                                          </span>
                                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)', flex: 1 }}>{sku}</span>
                                          <span style={{ fontSize: 10, color: 'var(--text3)' }}>{count}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <button onClick={() => setShowSkuPopover(false)} style={{ marginTop: 8, width: '100%', padding: '5px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                                </div>
                              )}
                            </th>
                          )

                          // Special courier header with filter
                          if (label === 'COURIER_SPECIAL') return (
                            <th key="courier" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span
                                  onClick={() => handleColSort('courier')}
                                  style={{ color: sortCol === 'courier' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, cursor: 'pointer', userSelect: 'none' as const }}
                                >
                                  Cour.{sortCol === 'courier' ? <span style={{ marginLeft: 3 }}>{sortDir === 'asc' ? '↑' : '↓'}</span> : <span style={{ marginLeft: 3, opacity: 0.3 }}>↕</span>}
                                </span>
                                <button
                                  onClick={e => {
                                    e.stopPropagation()
                                    const rect = e.currentTarget.getBoundingClientRect()
                                    setCourierPopoverPos({ top: rect.bottom + 6, left: rect.left })
                                    setShowCourierPopover(v => !v)
                                    setShowDaysPopover(false)
                                  }}
                                  style={{
                                    background: courierFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                    border: courierFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                    borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                    color: courierFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                    fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                  }}
                                >
                                  {courierFilter.size > 0 ? `${courierFilter.size} ▾` : '▾'}
                                </button>
                                {courierFilter.size > 0 && (
                                  <button onClick={() => setCourierFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>
                                )}
                              </div>
                              {/* Courier popover */}
                              {showCourierPopover && (
                                <div
                                  style={{
                                    position: 'fixed' as const,
                                    top: courierPopoverPos.top,
                                    left: courierPopoverPos.left,
                                    zIndex: 500,
                                    background: 'var(--surface)', border: '1px solid var(--border)',
                                    borderRadius: 8, padding: 12, minWidth: 160,
                                    boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                                  }}
                                  onClick={e => e.stopPropagation()}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>COURIER</span>
                                    <button onClick={() => { setCourierFilter(new Set()); setShowCourierPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
                                    {(['Bluedart', 'Delhivery'] as const).map(courier => {
                                      const isSelected = courierFilter.has(courier)
                                      const count = courierFacet.filter(o => o.courier === courier).length
                                      const color = courier === 'Bluedart' ? '#2563eb' : '#7c3aed'
                                      return (
                                        <button key={courier} onClick={() => {
                                          setCourierFilter(prev => {
                                            const n = new Set(prev)
                                            n.has(courier) ? n.delete(courier) : n.add(courier)
                                            return n
                                          })
                                        }} style={{
                                          display: 'flex', alignItems: 'center', gap: 8,
                                          padding: '6px 8px', borderRadius: 5, border: 'none',
                                          background: isSelected ? 'var(--accent-bg)' : 'transparent',
                                          cursor: 'pointer', textAlign: 'left' as const, width: '100%',
                                        }}>
                                          <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                            {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                          </span>
                                          <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontWeight: 600, color }}>{courier === 'Bluedart' ? 'BD' : 'DL'}</span>
                                          <span style={{ fontSize: 11, color: 'var(--text)', flex: 1 }}>{courier}</span>
                                          <span style={{ fontSize: 11, color: 'var(--text3)' }}>{count}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <button onClick={() => setShowCourierPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                                </div>
                              )}
                            </th>
                          )
                          if (label === 'Dispatch By') return (
                            <th key="dispatch_by" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span onClick={() => handleColSort('dispatch_by')} style={{ color: sortCol === 'dispatch_by' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, cursor: 'pointer', userSelect: 'none' as const }}>
                                  Dispatch By{sortCol === 'dispatch_by' ? <span style={{ marginLeft: 3 }}>{sortDir === 'asc' ? '↑' : '↓'}</span> : <span style={{ marginLeft: 3, opacity: 0.3 }}>↕</span>}
                                </span>
                                <button onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setDispatchByPopoverPos({ top: rect.bottom + 6, left: rect.left })
                                  setShowDispatchByPopover(v => !v)
                                  setShowSkuPopover(false); setShowCourierPopover(false); setShowDaysPopover(false); setShowDispatchDatePopover(false)
                                }} style={{
                                  background: dispatchByFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: dispatchByFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: dispatchByFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}>
                                  {dispatchByFilter.size > 0 ? `${dispatchByFilter.size} ▾` : '▾'}
                                </button>
                                {dispatchByFilter.size > 0 && <button onClick={() => setDispatchByFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                              </div>
                              {showDispatchByPopover && (
                                <div style={{ position: 'fixed' as const, top: dispatchByPopoverPos.top, left: dispatchByPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 200, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DISPATCH BY</span>
                                    <button onClick={() => { setDispatchByFilter(new Set()); setShowDispatchByPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 240, overflowY: 'auto' }}>
                                    {uniqueDispatchByDates.map(date => {
                                      const isSelected = dispatchByFilter.has(date)
                                      const isToday = date === today
                                      const label = date === 'none' ? 'No date set'
                                        : new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                                      const color = date === 'none' ? 'var(--text3)' : isToday ? '#059669' : 'var(--today)'
                                      const count = dispatchByFacet.filter(o => (o.dispatch_by_date || 'none') === date).length
                                      return (
                                        <button key={date} onClick={() => {
                                          setDispatchByFilter(prev => { const n = new Set(prev); n.has(date) ? n.delete(date) : n.add(date); return n })
                                        }} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                          <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                            {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                          </span>
                                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 500, color, flex: 1 }}>{label}{isToday && ' (Today)'}</span>
                                          <span style={{ fontSize: 11, color: 'var(--text3)' }}>{count}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <button onClick={() => setShowDispatchByPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                                </div>
                              )}
                            </th>
                          )
                          return (
                          <th key={label}
                            onClick={() => col && handleColSort(col)}
                            style={{
                              background: 'var(--bg2)',
                              padding: '9px 12px', textAlign: 'left' as const,
                              color: sortCol === col ? 'var(--accent-solid)' : 'var(--ink-2)',
                              fontSize: 11, fontFamily: 'var(--font-sans)', fontWeight: 600,
                              textTransform: 'uppercase' as const, letterSpacing: '0.06em',
                              borderBottom: '1px solid var(--line)',
                              whiteSpace: 'nowrap' as const,
                              cursor: col ? 'pointer' : 'default',
                              userSelect: 'none' as const,
                            }}>
                            {label}
                            {col && sortCol === col && (
                              <span style={{ marginLeft: 4 }}>{sortDir === 'asc' ? '↑' : '↓'}</span>
                            )}
                            {col && sortCol !== col && (
                              <span style={{ marginLeft: 4, opacity: 0.3 }}>↕</span>
                            )}
                          </th>
                          )
                        })}
                        {/* Days Left — with filter popover */}
                        <th style={{ background: 'var(--bg2)', padding: '9px 12px', textAlign: 'left' as const, whiteSpace: 'nowrap' as const }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span
                              onClick={() => handleColSort('days_left')}
                              style={{ color: sortCol === 'days_left' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, cursor: 'pointer', userSelect: 'none' as const }}
                            >
                              Days Left
                              {sortCol === 'days_left' ? <span style={{ marginLeft: 4 }}>{sortDir === 'asc' ? '↑' : '↓'}</span> : <span style={{ marginLeft: 4, opacity: 0.3 }}>↕</span>}
                            </span>
                            {/* Filter button */}
                            <button
                              onClick={e => {
                                e.stopPropagation()
                                const rect = e.currentTarget.getBoundingClientRect()
                                setPopoverPos({ top: rect.bottom + 6, left: rect.left })
                                setShowDaysPopover(v => !v)
                              }}
                              style={{
                                background: daysFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                border: daysFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                color: daysFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                              }}
                            >
                              {daysFilter.size > 0 ? `${daysFilter.size} ▾` : '▾'}
                            </button>
                            {daysFilter.size > 0 && (
                              <button onClick={() => setDaysFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>
                            )}
                          </div>
                          {/* Popover — fixed position to escape table clipping */}
                          {showDaysPopover && (
                            <div
                              style={{
                                position: 'fixed' as const,
                                top: popoverPos.top,
                                left: popoverPos.left,
                                zIndex: 500,
                                background: 'var(--surface)', border: '1px solid var(--border)',
                                borderRadius: 8, padding: 12, minWidth: 180,
                                boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                              }}
                              onClick={e => e.stopPropagation()}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DAYS LEFT</span>
                                <button onClick={() => { setDaysFilter(new Set()); setShowDaysPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 220, overflowY: 'auto' }}>
                                {uniqueDaysLeft.map(d => {
                                  const isSelected = daysFilter.has(d)
                                  const color = d <= 0 ? 'var(--critical)' : d <= 2 ? 'var(--today)' : d === 3 ? 'var(--plan)' : 'var(--hold)'
                                  return (
                                    <button key={d} onClick={() => {
                                      setDaysFilter(prev => {
                                        const n = new Set(prev)
                                        n.has(d) ? n.delete(d) : n.add(d)
                                        return n
                                      })
                                    }} style={{
                                      display: 'flex', alignItems: 'center', gap: 8,
                                      padding: '5px 8px', borderRadius: 5, border: 'none',
                                      background: isSelected ? 'var(--accent-bg)' : 'transparent',
                                      cursor: 'pointer', textAlign: 'left' as const, width: '100%',
                                    }}>
                                      <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                        {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                      </span>
                                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600, color }}>{d}</span>
                                      <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>
                                        {daysFacet.filter(o => displayDaysLeft(o) === d).length}
                                      </span>
                                    </button>
                                  )
                                })}
                              </div>
                              <button onClick={() => setShowDaysPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                            </div>
                          )}
                        </th>
                        <th style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500 }}>Decision</span>
                            <button
                              onClick={e => {
                                e.stopPropagation()
                                const rect = e.currentTarget.getBoundingClientRect()
                                setDispatchDatePopoverPos({ top: rect.bottom + 6, left: rect.left })
                                setShowDispatchDatePopover(v => !v)
                                setShowDaysPopover(false)
                                setShowCourierPopover(false)
                              }}
                              style={{
                                background: dispatchDateFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                border: dispatchDateFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                color: dispatchDateFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                              }}
                            >
                              {dispatchDateFilter.size > 0 ? `${dispatchDateFilter.size} ▾` : '▾'}
                            </button>
                            {dispatchDateFilter.size > 0 && (
                              <button onClick={() => setDispatchDateFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>
                            )}
                          </div>
                          {/* Dispatch date popover */}
                          {showDispatchDatePopover && (
                            <div
                              style={{
                                position: 'fixed' as const,
                                top: dispatchDatePopoverPos.top,
                                left: dispatchDatePopoverPos.left,
                                zIndex: 500,
                                background: 'var(--surface)', border: '1px solid var(--border)',
                                borderRadius: 8, padding: 12, minWidth: 200,
                                boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                              }}
                              onClick={e => e.stopPropagation()}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DISPATCH DATE</span>
                                <button onClick={() => { setDispatchDateFilter(new Set()); setShowDispatchDatePopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 240, overflowY: 'auto' }}>
                                {uniqueDispatchDates.map(date => {
                                  const isSelected = dispatchDateFilter.has(date)
                                  const isToday = date === today
                                  const label = date === 'none' ? 'No date set'
                                    : new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                                  const color = date === 'none' ? 'var(--text3)' : isToday ? '#059669' : 'var(--hold)'
                                  const count = dispatchDateFacet.filter(o => (o.scheduled_date || 'none') === date).length
                                  return (
                                    <button key={date} onClick={() => {
                                      setDispatchDateFilter(prev => {
                                        const n = new Set(prev)
                                        n.has(date) ? n.delete(date) : n.add(date)
                                        return n
                                      })
                                    }} style={{
                                      display: 'flex', alignItems: 'center', gap: 8,
                                      padding: '5px 8px', borderRadius: 5, border: 'none',
                                      background: isSelected ? 'var(--accent-bg)' : 'transparent',
                                      cursor: 'pointer', textAlign: 'left' as const, width: '100%',
                                    }}>
                                      <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                        {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                      </span>
                                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 500, color, flex: 1 }}>
                                        {label}{isToday && ' (Today)'}
                                      </span>
                                      <span style={{ fontSize: 11, color: 'var(--text3)' }}>{count}</span>
                                    </button>
                                  )
                                })}
                              </div>
                              <button onClick={() => setShowDispatchDatePopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                            </div>
                          )}
                        </th>
                        <th style={{ padding: '9px 12px', width: 32 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredActive.length === 0 && (
                        <tr><td colSpan={17} style={{ padding: 40, textAlign: 'center' as const, color: 'var(--text3)' }}>No orders match this filter. Adjust or clear the filters above.</td></tr>
                      )}
                      {filteredActive.map(order => (
                        <OrderRow key={order.id} order={order}
                          selected={selectedIds.has(order.id)}
                          updating={updatingIds.has(order.id)}
                          daysLeftDisplay={displayDaysLeft(order)}
                          liveUrgencyTier={liveUrgency(order)}
                          stockCount={order.barcode_sku ? (stockBySku[order.barcode_sku] ?? null) : null}
                          neededCount={order.barcode_sku ? (neededBySku[order.barcode_sku] ?? null) : null}
                          onSelect={toggleSelect}
                          onDecision={updateDecision}
                          onSchedule={scheduleOrder}
                          onPriority={togglePriority}
                          onPrivate={togglePrivate}
                          onCancel={id => setCancelOrderId(id)}
                          onHistory={order => setHistoryOrder(order)}
                          onManualDispatch={order => setManualDispatchOrder(order)}
                          onSaveCourier={saveCourier}
                          editingAwbId={editingAwbId}
                          editingAwbValue={editingAwbValue}
                          onEditAwb={(id, val) => { setEditingAwbId(id); setEditingAwbValue(val) }}
                          onSaveAwb={saveAwb}
                          editingLrId={editingLrId}
                          editingLrValue={editingLrValue}
                          onEditLr={(id, val) => { setEditingLrId(id); setEditingLrValue(val) }}
                          onSaveLr={saveLr}
                          onCancelLr={() => { setEditingLrId(null); setEditingLrValue('') }}
                          onCancelAwb={() => { setEditingAwbId(null); setEditingAwbValue('') }}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Collapsed sections */}
            {cancelledOrders.length > 0 && (
              <div style={{ ...card, overflow: 'hidden' }}>
                <button onClick={() => setShowCancelled(v => !v)} style={{ width: '100%', padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text3)', fontSize: 13, fontWeight: 500 }}>
                  {showCancelled ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  Cancelled orders ({cancelledOrders.length})
                </button>
                {showCancelled && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '12px 16px' }}>
                    {cancelledOrders.map(o => (
                      <div key={o.id} style={{ padding: '5px 0', fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)', borderBottom: '1px solid var(--border)', display: 'flex', gap: 16 }}>
                        <span>{o.order_id}</span><span>{o.sku}</span><span>{o.customer_name}</span>
                        {o.manual_cancelled && <span style={{ color: 'var(--critical)', fontSize: 10 }}>MANUAL</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {dispatchedOrders.length > 0 && (
              <div style={{ ...card, overflow: 'hidden' }}>
                <button onClick={() => setShowDispatched(v => !v)} style={{ width: '100%', padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dispatched)', fontSize: 13, fontWeight: 500 }}>
                  {showDispatched ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  Already dispatched ({dispatchedOrders.length})
                </button>
                {showDispatched && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '12px 16px' }}>
                    {dispatchedOrders.map(o => (
                      <div key={o.id} style={{ padding: '5px 0', fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--dispatched)', borderBottom: '1px solid var(--border)', display: 'flex', gap: 16 }}>
                        <span>{o.order_id}</span><span>{o.sku}</span><span>{o.customer_name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ════ REVIEW ════ */}
        {tab === 'review' && effectiveAccess.can_review && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h1 style={{ fontSize: 18, fontWeight: 600 }}>Review — Unfulfillable Orders</h1>
              <span style={{ color: 'var(--text3)', fontSize: 14 }}>{unfulfillableOrders.length} orders need a decision</span>
            </div>

            {unfulfillableOrders.length === 0 ? (
              <div style={{ ...card, padding: 60, textAlign: 'center' as const, color: 'var(--text2)' }}>
                <CheckCircle size={28} style={{ margin: '0 auto 12px', color: 'var(--dispatched)' }} />
                <p>No unfulfillable orders. All orders have been planned.</p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 20 }}>
                {/* Group by reason */}
                {UNFULFILLABLE_REASONS.map(reason => {
                  const group = unfulfillableOrders.filter(o => o.unfulfillable_reason === reason)
                  if (group.length === 0) return null
                  return (
                    <div key={reason} style={{ ...card, overflow: 'hidden' }}>
                      <div style={{ padding: '12px 20px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, fontSize: 13, color: 'var(--critical)' }}>{reason}</span>
                        <span style={{ fontSize: 12, color: 'var(--text3)' }}>{group.length} order{group.length !== 1 ? 's' : ''}</span>
                      </div>
                      <div style={{ overflowX: 'auto' as const, overflowY: 'auto' as const, maxHeight: 'calc(100vh - 320px)' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13, minWidth: 900 }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border)' }}>
                            {['Customer', 'SKU', 'Courier', 'Promise', 'Days Left', 'Urgency', 'Note', 'Target Dispatch Date', 'Action'].map(h => (
                              <th key={h} style={{ padding: '8px 16px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {group.map((order, i) => {
                            const uc = urgencyStyle(liveUrgency(order))
                            const savedDate = order.target_dispatch_date
                            const inputDate = targetDates[order.id] ?? (savedDate || '')
                            return (
                              <tr key={order.id} style={{ borderBottom: i < group.length - 1 ? '1px solid var(--border)' : 'none', background: savedDate ? '#f0fdf4' : 'transparent' }}>
                                <td style={{ padding: '10px 16px' }}>
                                  <div style={{ fontSize: 13, fontWeight: 500 }}>{order.customer_name}</div>
                                  <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)', marginTop: 2 }}>{order.order_id.slice(0, 18)}</div>
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'var(--bg2)', padding: '2px 6px', borderRadius: 4 }}>{order.sku}</span>
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 500, color: order.courier === 'Bluedart' ? '#2563eb' : '#7c3aed', background: order.courier === 'Bluedart' ? '#eff6ff' : '#f5f3ff', padding: '2px 7px', borderRadius: 4 }}>
                                    {order.courier === 'Bluedart' ? 'BD' : 'DL'}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' as const }}>
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{order.pincode}</span>
                                  {order.city && <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 6 }}>{order.city}</span>}
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>
                                    {order.promise_date ? new Date(order.promise_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 16px', textAlign: 'center' as const }}>
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600, color: uc.color }}>{displayDaysLeft(order) ?? '—'}</span>
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 4, fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 500, color: uc.color, background: uc.bg, border: `1px solid ${uc.border}` }}>
                                    {liveUrgency(order) || '—'}
                                  </span>
                                </td>
                                <td style={{ padding: '10px 16px', maxWidth: 180 }}>
                                  <span style={{ fontSize: 12, color: 'var(--text2)', fontStyle: order.unfulfillable_note ? 'normal' : 'italic' }}>
                                    {order.unfulfillable_note || '—'}
                                  </span>
                                </td>
                                {/* Target date + save */}
                                <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' as const }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <DrumDatePicker value={inputDate} min={new Date().toISOString().split('T')[0]} onChange={v => setTargetDates(prev => ({ ...prev, [order.id]: v }))} placeholder="Set date" />
                                    {(targetDates[order.id] && targetDates[order.id] !== savedDate) && (
                                      <button onClick={() => saveTargetDate(order.id)} disabled={savingReview === order.id} style={{ padding: '5px 10px', borderRadius: 6, border: 'none', background: 'var(--dispatched)', color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
                                        {savingReview === order.id ? '…' : 'Save'}
                                      </button>
                                    )}
                                    {savedDate && (!targetDates[order.id] || targetDates[order.id] === savedDate) && (
                                      <span style={{ fontSize: 11, color: 'var(--dispatched)', display: 'flex', alignItems: 'center', gap: 3 }}>
                                        <CheckCircle size={12} /> Saved
                                      </span>
                                    )}
                                  </div>
                                </td>
                                {/* Cancel from review */}
                                <td style={{ padding: '10px 16px' }}>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    {order.target_dispatch_date && (
                                      <button onClick={() => approveForDispatch(order.id)} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #bbf7d0', background: 'var(--dispatched-bg)', color: 'var(--dispatched)', fontSize: 11, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                                        <CheckCircle size={11} /> Approve
                                      </button>
                                    )}
                                    <button onClick={() => cancelFromReview(order.id)} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 11, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                                      <Ban size={11} /> Cancel
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                      </div>
                    </div>
                  )
                })}

                {/* Orders with no reason set (bulk-marked unfulfillable from plan tab) */}
                {(() => {
                  const noReason = unfulfillableOrders.filter(o => !o.unfulfillable_reason)
                  if (noReason.length === 0) return null
                  return (
                    <div style={{ ...card, overflow: 'hidden' }}>
                      <div style={{ padding: '12px 20px', background: 'var(--bg2)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, fontSize: 13, color: 'var(--text2)' }}>No reason assigned</span>
                        <span style={{ fontSize: 12, color: 'var(--text3)' }}>{noReason.length} order{noReason.length !== 1 ? 's' : ''}</span>
                      </div>
                      <div style={{ overflowX: 'auto' as const, overflowY: 'auto' as const, maxHeight: 'calc(100vh - 320px)' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13, minWidth: 900 }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border)' }}>
                            {['Customer', 'SKU', 'Courier', 'Promise', 'Days Left', 'Target Dispatch Date', 'Action'].map(h => (
                              <th key={h} style={{ padding: '8px 16px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500 }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {noReason.map((order, i) => {
                            const uc = urgencyStyle(liveUrgency(order))
                            const savedDate = order.target_dispatch_date
                            const inputDate = targetDates[order.id] ?? (savedDate || '')
                            return (
                              <tr key={order.id} style={{ borderBottom: i < noReason.length - 1 ? '1px solid var(--border)' : 'none', background: savedDate ? '#f0fdf4' : 'transparent' }}>
                                <td style={{ padding: '10px 16px' }}>
                                  <div style={{ fontSize: 13, fontWeight: 500 }}>{order.customer_name}</div>
                                  <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)', marginTop: 2 }}>{order.order_id.slice(0, 18)}</div>
                                </td>
                                <td style={{ padding: '10px 16px' }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'var(--bg2)', padding: '2px 6px', borderRadius: 4 }}>{order.sku}</span></td>
                                <td style={{ padding: '10px 16px' }}><span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 500, color: order.courier === 'Bluedart' ? '#2563eb' : '#7c3aed' }}>{order.courier === 'Bluedart' ? 'BD' : 'DL'}</span></td>
                                <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{order.pincode}</span>{order.city && <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 6 }}>{order.city}</span>}{order.dispatch_generated_at && (order.dispatch_gen_status === 'failed'
                                  ? <span title={`Dispatch doc issue: ${order.dispatch_gen_error || 'failed'}`} style={{ marginLeft: 8, fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--critical)', background: 'var(--critical-bg)', padding: '1px 6px', borderRadius: 4 }}>⚠ gen: {order.dispatch_gen_error || 'failed'}</span>
                                  : <span title={`Dispatch generated ${new Date(order.dispatch_generated_at).toLocaleString('en-IN')}`} style={{ marginLeft: 8, fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', padding: '1px 6px', borderRadius: 4 }}>✓ gen</span>
                                )}</td>
                                <td style={{ padding: '10px 16px' }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{order.promise_date ? new Date(order.promise_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}</span></td>
                                <td style={{ padding: '10px 16px', textAlign: 'center' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600, color: uc.color }}>{displayDaysLeft(order) ?? '—'}</span></td>
                                <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' as const }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <DrumDatePicker value={inputDate} min={new Date().toISOString().split('T')[0]} onChange={v => setTargetDates(prev => ({ ...prev, [order.id]: v }))} placeholder="Set date" />
                                    {(targetDates[order.id] && targetDates[order.id] !== savedDate) && (
                                      <button onClick={() => saveTargetDate(order.id)} disabled={savingReview === order.id} style={{ padding: '5px 10px', borderRadius: 6, border: 'none', background: 'var(--dispatched)', color: '#fff', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}>
                                        {savingReview === order.id ? '…' : 'Save'}
                                      </button>
                                    )}
                                    {savedDate && (!targetDates[order.id] || targetDates[order.id] === savedDate) && <span style={{ fontSize: 11, color: 'var(--dispatched)', display: 'flex', alignItems: 'center', gap: 3 }}><CheckCircle size={12} /> Saved</span>}
                                  </div>
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    {order.target_dispatch_date && (
                                      <button onClick={() => approveForDispatch(order.id)} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #bbf7d0', background: 'var(--dispatched-bg)', color: 'var(--dispatched)', fontSize: 11, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                                        <CheckCircle size={11} /> Approve
                                      </button>
                                    )}
                                    <button onClick={() => cancelFromReview(order.id)} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 11, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 }}>
                                      <Ban size={11} /> Cancel
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                      </div>
                    </div>
                  )
                })()}
              </div>
            )}
          </div>
        )}

        {/* ════ PICKLIST ════ */}
        {tab === 'picklist' && effectiveAccess.can_picklist && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' as const }}>
              <h1 style={{ fontSize: 18, fontWeight: 600 }}>Picklist</h1>
              <span style={{ color: 'var(--text3)', fontSize: 14 }}>
                {scheduledCount} orders scheduled · {picklist.reduce((s, g) => s + g.couriers.reduce((cs, c) => cs + c.items.reduce((is, i) => is + i.qty, 0), 0), 0)} pieces
              </span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
                <div className="no-print" style={{ display: 'flex', gap: 4, background: 'var(--bg2)', padding: 3, borderRadius: 7 }}>
                  {([['all', 'All'], ['Bluedart', 'BD'], ['Delhivery', 'DL']] as const).map(([val, lbl]) => (
                    <button key={val} onClick={() => setPickCourierFilter(val)}
                      style={{ padding: '5px 12px', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                        fontFamily: 'var(--font-mono)',
                        background: pickCourierFilter === val ? 'var(--surface)' : 'transparent',
                        color: pickCourierFilter === val ? (val === 'Bluedart' ? '#2563eb' : val === 'Delhivery' ? '#7c3aed' : 'var(--text)') : 'var(--text3)',
                        boxShadow: pickCourierFilter === val ? '0 1px 2px rgba(0,0,0,0.08)' : 'none' }}>
                      {lbl}
                    </button>
                  ))}
                </div>
                <button onClick={() => window.print()} className="no-print" style={{
                  padding: '8px 16px', borderRadius: 7,
                  background: 'var(--accent)', border: 'none',
                  color: '#fff', fontSize: 13, cursor: 'pointer',
                  display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600,
                }}>
                  <Printer size={14} /> Print{pickCourierFilter !== 'all' ? ` (${pickCourierFilter === 'Bluedart' ? 'BD' : 'DL'})` : ''}
                </button>
              </div>
            </div>

            {shownPicklist.length === 0 ? (
              <div style={{ ...card, padding: 48, textAlign: 'center' as const, color: 'var(--text2)' }}>
                No orders scheduled yet. Go to Plan tab and assign dispatch dates.
              </div>
            ) : (
              <div style={{ ...card, overflow: 'hidden' }} className="pick-print-area">
                <div style={{ overflowX: 'auto' as const, overflowY: 'auto' as const, maxHeight: 'calc(100vh - 320px)' }} className="pick-scroll">
                  <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13, minWidth: 720 }}>
                    <thead style={{ position: 'sticky' as const, top: 0, zIndex: 20 }}>
                      <tr style={{ background: 'var(--bg2)', borderBottom: '1px solid var(--border)' }}>
                        {/* Date — sortable + filter */}
                        <th style={{ padding: '9px 16px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span onClick={() => { setPickSortDir(d => pickSortKey === 'date' ? (d === 'asc' ? 'desc' : 'asc') : 'asc'); setPickSortKey('date') }} style={{ cursor: 'pointer', userSelect: 'none' as const, color: pickSortKey === 'date' ? 'var(--accent)' : 'var(--text3)' }}>
                              Date {pickSortKey === 'date' ? (pickSortDir === 'asc' ? '↑' : '↓') : <span style={{ opacity: 0.3 }}>↕</span>}
                            </span>
                            <button onClick={e => { e.stopPropagation(); const rect = e.currentTarget.getBoundingClientRect(); setPickPopoverPos({ top: rect.bottom + 6, left: rect.left }); setShowPickDatePopover(v => !v); setShowPickSkuPopover(false) }} style={{ background: pickDateFilter.size > 0 ? 'var(--accent-bg)' : 'none', border: pickDateFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', padding: '1px 5px', color: pickDateFilter.size > 0 ? 'var(--accent)' : 'var(--text3)', fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4 }}>
                              {pickDateFilter.size > 0 ? `${pickDateFilter.size} ▾` : '▾'}
                            </button>
                            {pickDateFilter.size > 0 && <button onClick={() => setPickDateFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                          </div>
                          {showPickDatePopover && (
                            <div style={{ position: 'fixed' as const, top: pickPopoverPos.top, left: pickPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 200, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DATE</span>
                                <button onClick={() => { setPickDateFilter(new Set()); setShowPickDatePopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 240, overflowY: 'auto' }}>
                                {pickDates.map(date => {
                                  const isSelected = pickDateFilter.has(date)
                                  const label = date === 'Unscheduled' ? 'No date' : new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                                  const count = shownPicklist.filter(r => r.date === date).length
                                  return (
                                    <button key={date} onClick={() => setPickDateFilter(prev => { const n = new Set(prev); n.has(date) ? n.delete(date) : n.add(date); return n })} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                      <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{isSelected && <span style={{ color: '#fff', fontSize: 9 }}>✓</span>}</span>
                                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: date === today ? '#059669' : 'var(--text)', flex: 1 }}>{date === today ? `Today · ${label}` : label}</span>
                                      <span style={{ fontSize: 11, color: 'var(--text3)' }}>{count}</span>
                                    </button>
                                  )
                                })}
                              </div>
                              <button onClick={() => setShowPickDatePopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                            </div>
                          )}
                        </th>
                        {/* Courier — sortable */}
                        <th onClick={() => { setPickSortDir(d => pickSortKey === 'courier' ? (d === 'asc' ? 'desc' : 'asc') : 'asc'); setPickSortKey('courier') }} style={{ padding: '9px 16px', textAlign: 'left' as const, color: pickSortKey === 'courier' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)', cursor: 'pointer', userSelect: 'none' as const }}>
                          Courier {pickSortKey === 'courier' ? (pickSortDir === 'asc' ? '↑' : '↓') : <span style={{ opacity: 0.3 }}>↕</span>}
                        </th>
                        {/* SKU — sortable + filter */}
                        <th style={{ padding: '9px 16px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <span onClick={() => { setPickSortDir(d => pickSortKey === 'sku' ? (d === 'asc' ? 'desc' : 'asc') : 'asc'); setPickSortKey('sku') }} style={{ cursor: 'pointer', userSelect: 'none' as const, color: pickSortKey === 'sku' ? 'var(--accent)' : 'var(--text3)' }}>
                              SKU {pickSortKey === 'sku' ? (pickSortDir === 'asc' ? '↑' : '↓') : <span style={{ opacity: 0.3 }}>↕</span>}
                            </span>
                            <button onClick={e => { e.stopPropagation(); const rect = e.currentTarget.getBoundingClientRect(); setPickPopoverPos({ top: rect.bottom + 6, left: rect.left }); setShowPickSkuPopover(v => !v); setShowPickDatePopover(false) }} style={{ background: pickSkuFilter.size > 0 ? 'var(--accent-bg)' : 'none', border: pickSkuFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', padding: '1px 5px', color: pickSkuFilter.size > 0 ? 'var(--accent)' : 'var(--text3)', fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4 }}>
                              {pickSkuFilter.size > 0 ? `${pickSkuFilter.size} ▾` : '▾'}
                            </button>
                            {pickSkuFilter.size > 0 && <button onClick={() => setPickSkuFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                          </div>
                          {showPickSkuPopover && (
                            <div style={{ position: 'fixed' as const, top: pickPopoverPos.top, left: pickPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 220, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>SKU</span>
                                <button onClick={() => { setPickSkuFilter(new Set()); setShowPickSkuPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                              </div>
                              <input value={pickSkuSearch} onChange={e => setPickSkuSearch(e.target.value)} placeholder="Search SKUs…" style={{ width: '100%', padding: '5px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11, outline: 'none', marginBottom: 6, fontFamily: 'var(--font-mono)' }} />
                              <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
                                {pickSkus.filter(s => !pickSkuSearch || s.toLowerCase().includes(pickSkuSearch.toLowerCase())).map(sku => {
                                  const isSelected = pickSkuFilter.has(sku)
                                  const count = shownPicklist.filter(r => r.sku === sku).length
                                  return (
                                    <button key={sku} onClick={() => setPickSkuFilter(prev => { const n = new Set(prev); n.has(sku) ? n.delete(sku) : n.add(sku); return n })} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                      <span style={{ width: 13, height: 13, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{isSelected && <span style={{ color: '#fff', fontSize: 8 }}>✓</span>}</span>
                                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)', flex: 1 }}>{sku}</span>
                                      <span style={{ fontSize: 10, color: 'var(--text3)' }}>{count}</span>
                                    </button>
                                  )
                                })}
                              </div>
                              <button onClick={() => setShowPickSkuPopover(false)} style={{ marginTop: 8, width: '100%', padding: '5px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                            </div>
                          )}
                        </th>
                        {/* Qty — sortable */}
                        <th onClick={() => { setPickSortDir(d => pickSortKey === 'qty' ? (d === 'asc' ? 'desc' : 'asc') : 'asc'); setPickSortKey('qty') }} style={{ padding: '9px 16px', textAlign: 'right' as const, color: pickSortKey === 'qty' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)', cursor: 'pointer', userSelect: 'none' as const }}>
                          Qty {pickSortKey === 'qty' ? (pickSortDir === 'asc' ? '↑' : '↓') : <span style={{ opacity: 0.3 }}>↕</span>}
                        </th>
                        {/* Orders — sortable */}
                        <th onClick={() => { setPickSortDir(d => pickSortKey === 'count' ? (d === 'asc' ? 'desc' : 'asc') : 'asc'); setPickSortKey('count') }} style={{ padding: '9px 16px', textAlign: 'right' as const, color: pickSortKey === 'count' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)', cursor: 'pointer', userSelect: 'none' as const }}>
                          Orders {pickSortKey === 'count' ? (pickSortDir === 'asc' ? '↑' : '↓') : <span style={{ opacity: 0.3 }}>↕</span>}
                        </th>
                        {/* Action */}
                        <th style={{ padding: '9px 16px', textAlign: 'left' as const, color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap' as const, background: 'var(--bg2)' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pickView.filter(row => !flaggedSkus[row.sku]).map((row, i) => {
                        const isToday = row.date === today
                        const dateLabel = row.date === 'Unscheduled' ? 'No date'
                          : new Date(row.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                        const cc = row.courier === 'Bluedart' ? '#2563eb' : '#7c3aed'
                        const isUnfulfillable = orders.some(o => o.sku === row.sku && o.plan_decision === 'unfulfillable' && !o.is_cancelled)
                        return (
                          <tr key={`${row.date}__${row.courier}__${row.sku}`} style={{ borderBottom: '1px solid var(--border)', background: isUnfulfillable ? 'var(--critical-bg)' : (i % 2 === 0 ? 'transparent' : 'var(--bg2)') }}>
                            <td style={{ padding: '9px 16px', whiteSpace: 'nowrap' as const }}>
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, color: isToday ? '#059669' : 'var(--text2)' }}>{isToday ? `Today · ${dateLabel}` : dateLabel}</span>
                            </td>
                            <td style={{ padding: '9px 16px', whiteSpace: 'nowrap' as const }}>
                              <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: cc, background: row.courier === 'Bluedart' ? '#eff6ff' : '#f5f3ff', padding: '2px 7px', borderRadius: 4 }}>{row.courier === 'Bluedart' ? 'BD' : 'DL'}</span>
                            </td>
                            <td style={{ padding: '9px 16px', fontFamily: 'var(--font-mono)', fontSize: 12, color: isUnfulfillable ? 'var(--critical)' : 'var(--text)' }}>{row.sku}</td>
                            <td style={{ padding: '9px 16px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, color: cc, fontSize: 14 }}>{row.qty}</td>
                            <td style={{ padding: '9px 16px', textAlign: 'right' as const, color: 'var(--text2)', fontSize: 13 }}>{row.count}</td>
                            <td style={{ padding: '9px 16px', whiteSpace: 'nowrap' as const }}>
                              {!isUnfulfillable ? (
                                <button onClick={() => { setUnfulfillableSku(row.sku); setUnfulfillableReason('Not ready'); setUnfulfillableNote(''); setAvailableQty(''); setAllocationPreview(null) }}
                                  className="no-print"
                                  style={{ padding: '3px 9px', borderRadius: 5, border: '1px solid #fecaca', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 11, cursor: 'pointer', fontWeight: 500 }}>
                                  Unfulfillable
                                </button>
                              ) : (
                                <span style={{ fontSize: 11, color: 'var(--critical)', fontFamily: 'var(--font-mono)', display: 'flex', alignItems: 'center', gap: 3 }}>
                                  <AlertCircle size={11} />
                                  {orders.find(o => o.sku === row.sku && o.unfulfillable_reason)?.unfulfillable_reason || 'Unfulfillable'}
                                </span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="pick-total-row" style={{ borderTop: '2px solid var(--border2)', background: 'var(--bg2)', position: 'sticky' as const, bottom: 0 }}>
                        <td style={{ padding: '10px 16px', fontWeight: 700, fontSize: 13 }} colSpan={3}>
                          Total{pickCourierFilter !== 'all' ? ` · ${pickCourierFilter === 'Bluedart' ? 'BD' : 'DL'}` : ''} · {pickView.length} lines
                        </td>
                        <td style={{ padding: '10px 16px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>
                          {pickView.reduce((sum, r) => sum + r.qty, 0)}
                        </td>
                        <td style={{ padding: '10px 16px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 14, color: 'var(--text2)' }}>
                          {pickView.reduce((sum, r) => sum + r.count, 0)}
                        </td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          {/* ════ UPCOMING DEMAND MATRIX ════ */}
          {upcomingDemand.totalOrders > 0 && (
            <div style={{ marginTop: 8 }} className="no-print">
              {/* Header row */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' as const }}>
                <h2 style={{ fontSize: 16, fontWeight: 600 }}>Upcoming Demand</h2>
                {[
                  { label: 'Undecided', value: upcomingDemand.totalOrders, color: 'var(--text)', bg: 'var(--bg2)', border: 'var(--border)' },
                  { label: 'Total pieces', value: upcomingDemand.totalQty, color: 'var(--hold)', bg: 'var(--hold-bg)', border: '#bfdbfe' },
                  { label: 'SKUs', value: upcomingDemand.allSkus.length, color: 'var(--accent)', bg: 'var(--accent-bg)', border: 'var(--accent)' },
                ].map(k => (
                  <div key={k.label} style={{ display: 'flex', alignItems: 'baseline', gap: 6, padding: '5px 14px', background: k.bg, border: `1px solid ${k.border}`, borderRadius: 20 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: k.color }}>{k.value}</span>
                    <span style={{ fontSize: 11, color: 'var(--text3)' }}>{k.label}</span>
                  </div>
                ))}
                {/* SKU filter */}
                <div style={{ position: 'relative' as const }}>
                  <button onClick={() => setShowDemandSkuPopover(v => !v)} style={{
                    padding: '5px 14px', borderRadius: 20, cursor: 'pointer', fontSize: 12, fontWeight: 500,
                    background: demandSkuFilter.size > 0 ? 'var(--accent-bg)' : 'var(--bg2)',
                    border: `1px solid ${demandSkuFilter.size > 0 ? 'var(--accent)' : 'var(--border)'}`,
                    color: demandSkuFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                    display: 'flex', alignItems: 'center', gap: 6,
                  }}>
                    <Filter size={11} />
                    {demandSkuFilter.size > 0 ? `${demandSkuFilter.size} SKUs selected` : 'Filter SKUs'}
                  </button>
                  {showDemandSkuPopover && (
                    <div style={{
                      position: 'absolute' as const, top: '100%', left: 0, zIndex: 300, marginTop: 4,
                      background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8,
                      boxShadow: '0 8px 24px rgba(0,0,0,0.12)', width: 260, padding: 12,
                    }} onClick={e => e.stopPropagation()}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                        <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, color: 'var(--text2)' }}>FILTER SKUs</span>
                        <button onClick={() => setDemandSkuFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear all</button>
                      </div>
                      <input value={demandSkuSearch} onChange={e => setDemandSkuSearch(e.target.value)}
                        placeholder="Search SKUs…"
                        style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12, outline: 'none', marginBottom: 8, fontFamily: 'var(--font-mono)' }}
                      />
                      <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
                        {upcomingDemand.allSkus.filter(s => !demandSkuSearch || s.toLowerCase().includes(demandSkuSearch.toLowerCase())).map(sku => (
                          <button key={sku} onClick={() => setDemandSkuFilter(prev => { const n = new Set(prev); n.has(sku) ? n.delete(sku) : n.add(sku); return n })}
                            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 6px', borderRadius: 5, border: 'none', background: demandSkuFilter.has(sku) ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const }}>
                            <span style={{ width: 13, height: 13, borderRadius: 3, border: `2px solid ${demandSkuFilter.has(sku) ? 'var(--accent)' : 'var(--border2)'}`, background: demandSkuFilter.has(sku) ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                              {demandSkuFilter.has(sku) && <span style={{ color: '#fff', fontSize: 8 }}>✓</span>}
                            </span>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)', flex: 1 }}>{sku}</span>
                            <span style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{upcomingDemand.skuTotals[sku]}</span>
                          </button>
                        ))}
                      </div>
                      <button onClick={() => setShowDemandSkuPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                    </div>
                  )}
                </div>
                {demandSkuFilter.size > 0 && (
                  <button onClick={() => setDemandSkuFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11, padding: '2px 4px' }}>✕ clear</button>
                )}
                {/* Toggle */}
                <div style={{ marginLeft: 'auto', display: 'flex', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, overflow: 'hidden' }}>
                  {(['weekly', 'daily'] as const).map(v => (
                    <button key={v} onClick={() => setDemandView(v)} style={{
                      padding: '5px 14px', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 500,
                      background: demandView === v ? 'var(--accent)' : 'transparent',
                      color: demandView === v ? '#fff' : 'var(--text3)',
                    }}>{v.charAt(0).toUpperCase() + v.slice(1)}</button>
                  ))}
                </div>
                <button onClick={() => xgDemand.handleExport({ rowCount: 0, getCsv: exportDemandCsv, filename: `upcoming-demand-${demandView}-${new Date().toISOString().slice(0, 10)}.csv` })} disabled={xgDemand.disabled} title="Export the demand matrix (current view, filter & sort)" style={{ marginLeft: 'auto', padding: '5px 14px', borderRadius: 20, cursor: 'pointer', fontSize: 12, fontWeight: 500, background: 'var(--bg2)', border: '1px solid var(--border)', color: 'var(--text2)' }}>⤓ {xgDemand.label}</button>
              </div>

              {/* Matrix table */}
              {(() => {
                const cols = demandView === 'weekly' ? upcomingDemand.weeklyCols : upcomingDemand.dailyCols
                const visibleSkus = demandSkuFilter.size > 0 ? upcomingDemand.allSkus.filter(s => demandSkuFilter.has(s)) : upcomingDemand.allSkus
                const stockAvailOf = (sku: string) => { const stk = stockByPlatformSku[sku]; return stk === undefined ? -Infinity : stk - (picklistCommittedBySku[sku] || 0) }
                const sortedSkus = [...visibleSkus].sort((a, b) => {
                  const dir = demandSort.dir === 'asc' ? 1 : -1
                  let av: string | number, bv: string | number
                  if (demandSort.key === 'sku') { av = a.toLowerCase(); bv = b.toLowerCase() }
                  else if (demandSort.key === 'stock') { av = stockAvailOf(a); bv = stockAvailOf(b) }
                  else { av = upcomingDemand.skuTotals[a] || 0; bv = upcomingDemand.skuTotals[b] || 0 }
                  return av < bv ? -dir : av > bv ? dir : 0
                })
                const demandArrow = (k: 'sku' | 'total' | 'stock') => demandSort.key === k ? (demandSort.dir === 'asc' ? ' ↑' : ' ↓') : ''
                const getQty = (sku: string, colKey: string) => demandView === 'weekly'
                  ? upcomingDemand.weekSkuQty[colKey]?.[sku] || 0
                  : upcomingDemand.dateSkuQty[colKey]?.[sku] || 0
                const getOrders = (sku: string, colKey: string) => demandView === 'weekly'
                  ? upcomingDemand.weekSkuOrders[colKey]?.[sku] || 0
                  : upcomingDemand.dateSkuOrders[colKey]?.[sku] || 0
                const colTotal = (colKey: string) => visibleSkus.reduce((s, sku) => s + getQty(sku, colKey), 0)

                return (
                  <div style={{ ...card, overflow: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 12 }}>
                      <thead>
                        <tr style={{ background: 'var(--bg2)', borderBottom: '2px solid var(--border2)' }}>
                          <th onClick={() => setDemandSort(s => ({ key: 'sku', dir: s.key === 'sku' ? (s.dir === 'asc' ? 'desc' : 'asc') : 'asc' }))} style={{ padding: '9px 16px', textAlign: 'left' as const, fontFamily: 'var(--font-mono)', fontSize: 11, color: demandSort.key === 'sku' ? 'var(--accent)' : 'var(--text3)', fontWeight: 500, whiteSpace: 'nowrap' as const, position: 'sticky' as const, left: 0, background: 'var(--bg2)', zIndex: 1, minWidth: 160, cursor: 'pointer', userSelect: 'none' as const }}>SKU{demandArrow('sku') || (demandSort.key !== 'sku' ? ' ↕' : '')}</th>
                          <th onClick={() => setDemandSort(s => ({ key: 'total', dir: s.key === 'total' ? (s.dir === 'asc' ? 'desc' : 'asc') : 'desc' }))} style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontSize: 11, color: demandSort.key === 'total' ? 'var(--accent)' : 'var(--text3)', fontWeight: 500, whiteSpace: 'nowrap' as const, cursor: 'pointer', userSelect: 'none' as const }}>Total{demandArrow('total') || (demandSort.key !== 'total' ? ' ↕' : '')}</th>
                          <th onClick={() => setDemandSort(s => ({ key: 'stock', dir: s.key === 'stock' ? (s.dir === 'asc' ? 'desc' : 'asc') : 'desc' }))} style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontSize: 11, color: demandSort.key === 'stock' ? 'var(--accent)' : 'var(--text3)', fontWeight: 500, whiteSpace: 'nowrap' as const, cursor: 'pointer', userSelect: 'none' as const }} title="Stock remaining after the picklist is fulfilled (stock − committed to picklist)">Stock avail.{demandArrow('stock') || (demandSort.key !== 'stock' ? ' ↕' : '')}</th>
                          {cols.map(col => (
                            <th key={col.key} style={{
                              padding: '9px 12px', textAlign: 'center' as const,
                              fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600,
                              whiteSpace: 'nowrap' as const, minWidth: 80,
                              color: col.isOverdue ? '#dc2626' : col.isUrgent ? '#059669' : 'var(--text2)',
                              background: col.isOverdue ? '#fef2f2' : col.isUrgent ? '#ecfdf5' : 'transparent',
                            }}>
                              {col.label}
                              {'sublabel' in col && (col as {sublabel: string}).sublabel && (
                                <div style={{ fontSize: 9, fontWeight: 400, color: 'var(--text3)', marginTop: 1 }}>
                                  {(col as {sublabel: string}).sublabel}
                                </div>
                              )}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sortedSkus.map((sku, i) => {
                          const rowTotal = upcomingDemand.skuTotals[sku] || 0
                          return (
                            <tr key={sku} style={{ borderBottom: '1px solid var(--border)', background: i % 2 === 0 ? 'transparent' : 'var(--bg2)' }}>
                              <td style={{ padding: '8px 16px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)', fontWeight: 500, position: 'sticky' as const, left: 0, background: i % 2 === 0 ? 'var(--surface)' : 'var(--bg2)', zIndex: 1, whiteSpace: 'nowrap' as const }}>{sku}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--text)', fontSize: 13 }}>{rowTotal}</td>
                              {(() => {
                                const stk = stockByPlatformSku[sku]
                                const committed = picklistCommittedBySku[sku] || 0
                                const remaining = stk === undefined ? undefined : stk - committed
                                const covered = remaining !== undefined && remaining >= rowTotal
                                return (
                                  <td style={{ padding: '8px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: 12,
                                    color: remaining === undefined ? 'var(--text3)' : covered ? 'var(--dispatched)' : 'var(--critical)' }}
                                    title={stk !== undefined && committed > 0 ? `${stk} in stock − ${committed} committed to picklist = ${remaining} available` : undefined}>
                                    {remaining === undefined ? '—' : remaining}
                                    {committed > 0 && stk !== undefined && (
                                      <span style={{ fontSize: 9, color: 'var(--text3)', fontWeight: 400, marginLeft: 3 }}>({stk}−{committed})</span>
                                    )}
                                  </td>
                                )
                              })()}
                              {cols.map(col => {
                                const qty = getQty(sku, col.key)
                                const orderCount = getOrders(sku, col.key)
                                return (
                                  <td key={col.key} style={{
                                    padding: '8px 12px', textAlign: 'center' as const,
                                    fontFamily: 'var(--font-mono)',
                                    background: qty > 0 ? (col.isOverdue ? '#fef2f2' : col.isUrgent ? 'var(--today-bg)' : 'transparent') : 'transparent',
                                  }}>
                                    {qty > 0 ? (
                                      <div>
                                        <div style={{ fontWeight: 700, fontSize: 13, color: col.isOverdue ? '#dc2626' : col.isUrgent ? 'var(--today)' : 'var(--text)' }}>{qty}</div>
                                        <div style={{ fontSize: 9, color: 'var(--text3)', marginTop: 1 }}>{orderCount}o</div>
                                      </div>
                                    ) : (
                                      <span style={{ color: 'var(--border2)', fontSize: 11 }}>—</span>
                                    )}
                                  </td>
                                )
                              })}
                            </tr>
                          )
                        })}
                      </tbody>
                      <tfoot>
                        <tr style={{ borderTop: '2px solid var(--border2)', background: 'var(--bg2)' }}>
                          <td style={{ padding: '9px 16px', fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600, color: 'var(--text2)', position: 'sticky' as const, left: 0, background: 'var(--bg2)' }}>Total pcs</td>
                          <td style={{ padding: '9px 12px', textAlign: 'right' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{upcomingDemand.totalQty}</td>
                          {cols.map(col => (
                            <td key={col.key} style={{ padding: '9px 12px', textAlign: 'center' as const, fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13, color: col.isOverdue ? '#dc2626' : col.isUrgent ? 'var(--today)' : 'var(--text)' }}>
                              {colTotal(col.key) || '—'}
                            </td>
                          ))}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )
              })()}
            </div>
          )}
          </div>
        )}

        {/* ════ DISPATCHED ════ */}
        {tab === 'dispatched' && effectiveAccess.can_dispatched && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' as const }}>
              <h1 style={{ fontSize: 18, fontWeight: 600 }}>Dispatched Orders</h1>
              <span style={{ fontSize: 13, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{filteredDispatched.length} in window</span>
              {/* Sparkline: dispatches per day over the last 7 days (IST), from real dispatched_at data */}
              {(() => {
                const days: number[] = Array(7).fill(0)
                const now = Date.now()
                const istDayIdx = (iso: string) => Math.floor((new Date(istTodayStartISO()).getTime() + 86400000 - new Date(iso).getTime() - 1) / 86400000)
                dispWindowOrders.forEach(o => {
                  if (!o.dispatched_at) return
                  const d = istDayIdx(o.dispatched_at)
                  if (d >= 0 && d < 7) days[6 - d]++
                })
                const max = Math.max(...days, 1)
                const pts = days.map((v, i) => `${i * 12},${22 - (v / max) * 18}`).join(' ')
                return (
                  <svg width="76" height="24" viewBox="0 0 76 24" style={{ overflow: 'visible' }} aria-hidden="true">
                    <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )
              })()}
              {/* Window switcher */}
              <div style={{ display: 'flex', gap: 4, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, padding: 3 }}>
                {([['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['custom', 'Custom']] as [typeof dispWindow, string][]).map(([key, label]) => (
                  <button key={key} onClick={() => setDispWindow(key)} style={{
                    padding: '5px 11px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                    background: dispWindow === key ? 'var(--accent)' : 'transparent', color: dispWindow === key ? '#fff' : 'var(--text2)',
                  }}>{label}</button>
                ))}
              </div>
              {dispWindow === 'custom' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="date" value={dispCustomFrom} onChange={e => setDispCustomFrom(e.target.value)} style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }} />
                  <span style={{ color: 'var(--text3)', fontSize: 12 }}>→</span>
                  <input type="date" value={dispCustomTo} onChange={e => setDispCustomTo(e.target.value)} style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }} />
                  <button onClick={loadDispWindow} style={{ padding: '5px 12px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Load</button>
                </div>
              )}
              {/* Export the full filtered window */}
              <button onClick={() => xgDispatched.handleExport({ rowCount: filteredDispatched.length, getCsv: exportDispatchedCSV, filename: `dispatched-${dispWindow}-${new Date().toISOString().slice(0, 10)}.csv` })} disabled={filteredDispatched.length === 0 || xgDispatched.disabled} style={{
                padding: '6px 13px', borderRadius: 7, border: '1px solid var(--border)', cursor: filteredDispatched.length === 0 ? 'default' : 'pointer',
                background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6,
              }}><Download size={13} /> {xgDispatched.status==='none'||xgDispatched.status==='owner' ? `${xgDispatched.label} (${filteredDispatched.length})` : xgDispatched.label}</button>
              {/* Sync tracking */}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
                {trackingLastSync && (
                  <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                    Synced {trackingLastSync.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                )}
                <button onClick={syncTracking} disabled={trackingLoading} style={{
                  padding: '7px 16px', borderRadius: 7, border: 'none', cursor: trackingLoading ? 'default' : 'pointer',
                  background: trackingLoading ? 'var(--bg2)' : 'var(--accent)', color: trackingLoading ? 'var(--text3)' : '#fff',
                  fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6,
                }}>
                  <RefreshCw size={13} style={{ animation: trackingLoading ? 'spin 1s linear infinite' : 'none' }} />
                  {trackingLoading ? (trackingProgress ? `Syncing ${trackingProgress.done}/${trackingProgress.total}` : 'Syncing…') : 'Sync Tracking'}
                </button>
              </div>
              {/* Search */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '5px 12px' }}>
                <Search size={13} style={{ color: 'var(--text3)' }} />
                <input
                  value={dispatchedSearch}
                  onChange={e => setDispatchedSearch(e.target.value)}
                  placeholder="Search dispatched…"
                  style={{ border: 'none', background: 'transparent', color: 'var(--text)', fontSize: 13, outline: 'none', fontFamily: 'var(--font-sans)', width: 200 }}
                />
                {dispatchedSearch && <button onClick={() => setDispatchedSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0 }}><X size={12} /></button>}
              </div>
            </div>

            {access.can_users && <CargoTokenPanel />}

            {/* Status distribution — live counts from the current window; click a segment to filter. */}
            {(() => {
              const normA = (v: string | null | undefined) => (v || '').trim().replace(/\.0+$/, '')
              const counts: Record<string, number> = {}
              dispWindowOrders.forEach(o => {
                const awb = normA(o.tracking_number)
                const live = (o.tracking_number && trackingData[awb]?.status) || o.tracking_status || '__none'
                counts[live] = (counts[live] || 0) + 1
              })
              const SEGS: { key: string; label: string; bg: string; fg: string }[] = [
                { key: 'booked',     label: 'Booked',     bg: '#f1f5f9', fg: '#475569' },
                { key: 'picked_up',  label: 'Picked up',  bg: '#ecfeff', fg: '#0e7490' },
                { key: 'in_transit', label: 'In transit', bg: '#eff6ff', fg: '#1d4ed8' },
                { key: 'ofd',        label: 'OFD',        bg: '#f5f3ff', fg: '#6d28d9' },
                { key: 'delivered',  label: 'Delivered',  bg: '#ecfdf5', fg: '#047857' },
                { key: 'ndr',        label: 'NDR',        bg: '#fffbeb', fg: '#b45309' },
                { key: 'rto',        label: 'RTO',        bg: '#fef2f2', fg: '#b91c1c' },
                { key: 'unknown',    label: 'Unknown',    bg: '#f5f5f4', fg: '#57534e' },
                { key: '__none',     label: 'Not synced', bg: 'var(--bg2)', fg: 'var(--text3)' },
              ]
              const total = dispWindowOrders.length
              if (!total) return null
              const active = SEGS.filter(sg => (counts[sg.key] || 0) > 0)
              return (
                <div>
                  <div style={{ display: 'flex', height: 28, borderRadius: 7, overflow: 'hidden', border: '1px solid var(--border)' }}>
                    {active.map(sg => {
                      const n = counts[sg.key]
                      const isOn = sg.key !== '__none' && dispatchedStatusFilter.size === 1 && dispatchedStatusFilter.has(sg.key)
                      const wide = n / total > 0.09
                      return (
                        <button key={sg.key} title={`${sg.label}: ${n}`}
                          onClick={() => {
                            if (sg.key === '__none') { setDispatchedStatusFilter(new Set()); return }
                            setDispatchedStatusFilter(prev => (prev.size === 1 && prev.has(sg.key)) ? new Set() : new Set([sg.key]))
                          }}
                          style={{
                            flex: n, minWidth: 26, border: 'none', cursor: 'pointer', padding: 0,
                            background: sg.bg, color: sg.fg,
                            fontSize: 11, fontWeight: 600, fontFamily: 'var(--font-sans)',
                            whiteSpace: 'nowrap' as const, overflow: 'hidden',
                            boxShadow: isOn ? `inset 0 -3px 0 ${sg.fg}` : 'none',
                            opacity: dispatchedStatusFilter.size > 0 && !isOn ? 0.45 : 1,
                            transition: 'opacity 0.15s',
                          }}>
                          {wide ? `${sg.label} ${n}` : n}
                        </button>
                      )
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Click a segment to filter · click again to clear</div>
                </div>
              )
            })()}

            <div style={{ ...card, overflow: 'hidden' }}>
              <div style={{ overflowX: 'auto' as const, overflowY: 'auto' as const, maxHeight: 'calc(100vh - 320px)' }} onScroll={() => { if (showDispatchedCourierPopover) setShowDispatchedCourierPopover(false); if (showDispatchedStatusPopover) setShowDispatchedStatusPopover(false); if (showDispatchedDatePopover) setShowDispatchedDatePopover(false) }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' as const, minWidth: 900 }}>
                  <thead style={{ position: 'sticky' as const, top: 0, zIndex: 20 }}>
                    <tr style={{ borderBottom: '2px solid var(--border2)', background: 'var(--bg2)' }}>
                      {([
                        { label: 'DISPATCHED_DATE_SPECIAL', col: 'dispatched_at' },
                        { label: 'Order ID', col: 'order_id' },
                        { label: 'Platform', col: null },
                        { label: 'Customer', col: 'customer_name' },
                        { label: 'SKU', col: 'sku' },
                        { label: 'Dispatched Barcode', col: 'scanned_barcode' },
                        { label: 'COURIER_FILTER_SPECIAL', col: null },
                        { label: 'AWB', col: 'tracking_number' },
                        { label: 'Pincode · City', col: 'pincode' },
                        { label: 'Promise', col: 'promise_date' },
                        { label: 'DELIVERY_SPECIAL', col: null },
                        { label: 'STATUS_FILTER_SPECIAL', col: null },
                        { label: '', col: null },
                      ] as { label: string; col: string | null }[]).map(({ label, col }) => {
                        if (label === 'COURIER_FILTER_SPECIAL') {
                          const COURIER_OPTS = ['Bluedart', 'Delhivery']
                          const courierCount = (c: string) => facetSet('courier').filter(o => o.courier === c).length
                          return (
                            <th key="courier" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500 }}>Cour.</span>
                                <button onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setDispatchedCourierPopoverPos({ top: rect.bottom + 6, left: Math.max(8, rect.left - 80) })
                                  setShowDispatchedCourierPopover(v => !v)
                                }} style={{
                                  background: dispatchedCourierFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: dispatchedCourierFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: dispatchedCourierFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}>
                                  {dispatchedCourierFilter.size > 0 ? `${dispatchedCourierFilter.size} ▾` : '▾'}
                                </button>
                                {dispatchedCourierFilter.size > 0 && <button onClick={() => setDispatchedCourierFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                              </div>
                              {showDispatchedCourierPopover && (
                                <div style={{ position: 'fixed' as const, top: dispatchedCourierPopoverPos.top, left: dispatchedCourierPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 180, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>COURIER</span>
                                    <button onClick={() => { setDispatchedCourierFilter(new Set()); setShowDispatchedCourierPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
                                    {COURIER_OPTS.map(opt => {
                                      const isSelected = dispatchedCourierFilter.has(opt)
                                      return (
                                        <button key={opt} onClick={() => setDispatchedCourierFilter(prev => { const n = new Set(prev); n.has(opt) ? n.delete(opt) : n.add(opt); return n })}
                                          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                          <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                            {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                          </span>
                                          <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>{opt}</span>
                                          <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{courierCount(opt)}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <button onClick={() => setShowDispatchedCourierPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                                </div>
                              )}
                            </th>
                          )
                        }

                        if (label === 'DELIVERY_SPECIAL') {
                          const DELIV_OPTS: { key: string; label: string }[] = [
                            { key: 'early',    label: 'early' },
                            { key: 'ontime',   label: 'on time' },
                            { key: 'late',     label: 'late' },
                            { key: 'inflight', label: 'left' },
                            { key: 'overdue',  label: 'over' },
                            { key: 'rto',      label: 'RTO' },
                            { key: 'none',     label: '—' },
                          ]
                          const delivCount = (key: string) => facetSet('delivery').filter(o => deliveryTimeliness(o).bucket === key).length
                          return (
                            <th key="delivery" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const, position: 'relative' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <button onClick={() => setDeliverySortDir(d => d === 'desc' ? 'asc' : d === 'asc' ? 'none' : 'desc')}
                                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: deliverySortDir !== 'none' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, padding: 0, display: 'flex', alignItems: 'center', gap: 3 }}>
                                  Delivery {deliverySortDir === 'desc' ? '↓' : deliverySortDir === 'asc' ? '↑' : ''}
                                </button>
                                <button onClick={e => { e.stopPropagation(); setShowDeliveryPopover(v => !v) }} style={{
                                  background: deliveryFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: deliveryFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: deliveryFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}>
                                  {deliveryFilter.size > 0 ? `${deliveryFilter.size} ▾` : '▾'}
                                </button>
                                {deliveryFilter.size > 0 && <button onClick={() => setDeliveryFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                              </div>
                              {showDeliveryPopover && (
                                <div style={{ position: 'absolute' as const, top: '100%', left: 0, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 210, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', marginTop: 4 }} onClick={e => e.stopPropagation()}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DELIVERY</span>
                                    <button onClick={() => { setDeliveryFilter(new Set()); setShowDeliveryPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  {DELIV_OPTS.map(opt => {
                                    const on = deliveryFilter.has(opt.key)
                                    const cnt = delivCount(opt.key)
                                    return (
                                      <button key={opt.key} onClick={() => setDeliveryFilter(prev => { const n = new Set(prev); n.has(opt.key) ? n.delete(opt.key) : n.add(opt.key); return n })}
                                        style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 5, border: 'none', background: on ? 'var(--accent-bg)' : 'transparent', color: on ? 'var(--accent)' : 'var(--text2)', fontSize: 12, cursor: 'pointer', fontWeight: on ? 600 : 400, textAlign: 'left' as const }}>
                                        <span>{opt.label}</span>
                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>{cnt}</span>
                                      </button>
                                    )
                                  })}
                                </div>
                              )}
                            </th>
                          )
                        }
                        if (label === 'STATUS_FILTER_SPECIAL') {
                          const STATUS_OPTS: { key: string; label: string }[] = [
                            { key: 'delivered', label: 'Delivered' },
                            { key: 'ofd', label: 'Out for Delivery' },
                            { key: 'in_transit', label: 'In Transit' },
                            { key: 'picked_up', label: 'Picked Up' },
                            { key: 'booked', label: 'Pickup Scheduled' },
                            { key: 'ndr', label: 'NDR' },
                            { key: 'rto', label: 'RTO' },
                            { key: 'unknown', label: 'Unknown' },
                            { key: 'none', label: 'Not Synced' },
                          ]
                          const statusCount = (key: string) => facetSet('status').filter(o => {
                            const ls = (o.tracking_number && trackingData[o.tracking_number]?.status) || o.tracking_status || 'none'
                            return ls === key
                          }).length
                          return (
                            <th key="status" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span style={{ color: 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500 }}>Status</span>
                                <button onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setDispatchedStatusPopoverPos({ top: rect.bottom + 6, left: Math.max(8, rect.left - 80) })
                                  setShowDispatchedStatusPopover(v => !v)
                                }} style={{
                                  background: dispatchedStatusFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: dispatchedStatusFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: dispatchedStatusFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}>
                                  {dispatchedStatusFilter.size > 0 ? `${dispatchedStatusFilter.size} ▾` : '▾'}
                                </button>
                                {dispatchedStatusFilter.size > 0 && <button onClick={() => setDispatchedStatusFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>}
                              </div>
                              {showDispatchedStatusPopover && (
                                <div style={{ position: 'fixed' as const, top: dispatchedStatusPopoverPos.top, left: dispatchedStatusPopoverPos.left, zIndex: 500, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: 12, minWidth: 190, boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }} onClick={e => e.stopPropagation()}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>STATUS</span>
                                    <button onClick={() => { setDispatchedStatusFilter(new Set()); setShowDispatchedStatusPopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 280, overflowY: 'auto' }}>
                                    {STATUS_OPTS.filter(opt => statusCount(opt.key) > 0).map(opt => {
                                      const isSelected = dispatchedStatusFilter.has(opt.key)
                                      return (
                                        <button key={opt.key} onClick={() => setDispatchedStatusFilter(prev => { const n = new Set(prev); n.has(opt.key) ? n.delete(opt.key) : n.add(opt.key); return n })}
                                          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                          <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                            {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                          </span>
                                          <span style={{ fontSize: 12, color: 'var(--text)', flex: 1 }}>{opt.label}</span>
                                          <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{statusCount(opt.key)}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <button onClick={() => setShowDispatchedStatusPopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                                </div>
                              )}
                            </th>
                          )
                        }

                        if (label === 'DISPATCHED_DATE_SPECIAL') return (
                          <th key="dispatched_at" style={{ background: 'var(--bg2)', padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <span
                                onClick={() => {
                                  if (dispatchedSortCol === 'dispatched_at') setDispatchedSortDir(d => d === 'asc' ? 'desc' : 'asc')
                                  else { setDispatchedSortCol('dispatched_at'); setDispatchedSortDir('desc') }
                                }}
                                style={{ color: dispatchedSortCol === 'dispatched_at' ? 'var(--accent)' : 'var(--text3)', fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500, cursor: 'pointer', userSelect: 'none' as const }}
                              >
                                Dispatched{dispatchedSortCol === 'dispatched_at' ? <span style={{ marginLeft: 3 }}>{dispatchedSortDir === 'asc' ? '↑' : '↓'}</span> : <span style={{ marginLeft: 3, opacity: 0.3 }}>↕</span>}
                              </span>
                              <button
                                onClick={e => {
                                  e.stopPropagation()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setDispatchedDatePopoverPos({ top: rect.bottom + 6, left: rect.left })
                                  setShowDispatchedDatePopover(v => !v)
                                }}
                                style={{
                                  background: dispatchedDateFilter.size > 0 ? 'var(--accent-bg)' : 'none',
                                  border: dispatchedDateFilter.size > 0 ? '1px solid var(--accent)' : '1px solid var(--border)',
                                  borderRadius: 4, cursor: 'pointer', padding: '1px 5px',
                                  color: dispatchedDateFilter.size > 0 ? 'var(--accent)' : 'var(--text3)',
                                  fontSize: 10, fontFamily: 'var(--font-mono)', lineHeight: 1.4,
                                }}
                              >
                                {dispatchedDateFilter.size > 0 ? `${dispatchedDateFilter.size} ▾` : '▾'}
                              </button>
                              {dispatchedDateFilter.size > 0 && (
                                <button onClick={() => setDispatchedDateFilter(new Set())} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '0 2px' }}>✕</button>
                              )}
                            </div>
                            {showDispatchedDatePopover && (
                              <div
                                style={{
                                  position: 'fixed' as const,
                                  top: dispatchedDatePopoverPos.top,
                                  left: dispatchedDatePopoverPos.left,
                                  zIndex: 500,
                                  background: 'var(--surface)', border: '1px solid var(--border)',
                                  borderRadius: 8, padding: 12, minWidth: 200,
                                  boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                                }}
                                onClick={e => e.stopPropagation()}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                  <span style={{ fontSize: 11, color: 'var(--text2)', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>DISPATCH DATE</span>
                                  <button onClick={() => { setDispatchedDateFilter(new Set()); setShowDispatchedDatePopover(false) }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', fontSize: 11 }}>Clear</button>
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 240, overflowY: 'auto' }}>
                                  {uniqueDispatchedDates.map(date => {
                                    const isSelected = dispatchedDateFilter.has(date)
                                    const label = new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                                    const count = facetSet('date').filter(o => o.dispatched_at?.startsWith(date)).length
                                    return (
                                      <button key={date} onClick={() => setDispatchedDateFilter(prev => { const n = new Set(prev); n.has(date) ? n.delete(date) : n.add(date); return n })}
                                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 5, border: 'none', background: isSelected ? 'var(--accent-bg)' : 'transparent', cursor: 'pointer', textAlign: 'left' as const, width: '100%' }}>
                                        <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${isSelected ? 'var(--accent)' : 'var(--border2)'}`, background: isSelected ? 'var(--accent)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                          {isSelected && <span style={{ color: '#fff', fontSize: 9, lineHeight: 1 }}>✓</span>}
                                        </span>
                                        <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text)', flex: 1 }}>{label}</span>
                                        <span style={{ fontSize: 11, color: 'var(--text3)' }}>{count}</span>
                                      </button>
                                    )
                                  })}
                                </div>
                                <button onClick={() => setShowDispatchedDatePopover(false)} style={{ marginTop: 10, width: '100%', padding: '6px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text2)', cursor: 'pointer', fontSize: 12 }}>Done</button>
                              </div>
                            )}
                          </th>
                        )
                        return (
                        <th key={label || 'action'}
                          onClick={() => {
                            if (!col) return
                            if (dispatchedSortCol === col) setDispatchedSortDir(d => d === 'asc' ? 'desc' : 'asc')
                            else { setDispatchedSortCol(col); setDispatchedSortDir('asc') }
                          }}
                          style={{
                            background: 'var(--bg2)',
                            padding: '9px 12px', textAlign: 'left' as const,
                            color: dispatchedSortCol === col ? 'var(--accent)' : 'var(--text3)',
                            fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 500,
                            whiteSpace: 'nowrap' as const,
                            cursor: col ? 'pointer' : 'default',
                            userSelect: 'none' as const,
                          }}>
                          {label}
                          {col && dispatchedSortCol === col && <span style={{ marginLeft: 4 }}>{dispatchedSortDir === 'asc' ? '↑' : '↓'}</span>}
                          {col && dispatchedSortCol !== col && <span style={{ marginLeft: 4, opacity: 0.3 }}>↕</span>}
                        </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {dispWindowLoading ? (
                      <>{[0, 1, 2, 3, 4, 5].map(i => (
                        <tr key={`sk${i}`} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td colSpan={12} style={{ padding: '13px 12px' }}>
                            <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                              <div style={{ height: 11, width: 90, background: 'var(--bg2)', borderRadius: 4 }} />
                              <div style={{ height: 11, width: 150, background: 'var(--bg2)', borderRadius: 4 }} />
                              <div style={{ height: 11, width: 110, background: 'var(--bg2)', borderRadius: 4, opacity: 0.7 }} />
                              <div style={{ height: 11, width: 70, background: 'var(--bg2)', borderRadius: 4, opacity: 0.5 }} />
                              <div style={{ height: 11, flex: 1, maxWidth: 180, background: 'var(--bg2)', borderRadius: 4, opacity: 0.35 }} />
                            </div>
                          </td>
                        </tr>
                      ))}</>
                    ) : filteredDispatched.length === 0 ? (
                      <tr><td colSpan={12} style={{ padding: 40, textAlign: 'center' as const, color: 'var(--text3)' }}>No dispatched orders in this window</td></tr>
                    ) : pagedDispatched.map((order, i) => {
                      const cc = order.courier === 'Bluedart' ? '#2563eb' : '#7c3aed'
                      const dispDate = order.dispatched_at ? new Date(order.dispatched_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
                      return (
                        <tr key={order.id} style={{ borderBottom: i < pagedDispatched.length - 1 ? '1px solid var(--border)' : 'none', background: i % 2 === 0 ? 'transparent' : 'var(--bg2)' }}>
                          <td style={{ padding: '9px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--dispatched)', whiteSpace: 'nowrap' as const }}>{dispDate}</td>
                          <td style={{ padding: '9px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{order.order_id.length > 18 ? order.order_id.slice(0, 18) + '…' : order.order_id}</td>
                          <td style={{ padding: '9px 12px', fontSize: 11, whiteSpace: 'nowrap' as const }}>{(() => { const oid = order.order_id || ''; const p = /^\d{3}-\d{7}-\d{7}$/.test(oid) ? 'Amazon' : oid.startsWith('OD') ? 'Flipkart' : /^\d{3,8}$/.test(oid) ? 'Website' : null; return p ? <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--ink-2)', background: 'var(--panel-2)', border: '1px solid var(--line)', borderRadius: 5, padding: '1px 7px' }}>{p}</span> : <span style={{ color: 'var(--text3)' }}>—</span> })()}</td>
                          <td style={{ padding: '9px 12px', fontSize: 13, color: 'var(--text)', fontWeight: 500, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{order.customer_name}{order.rescheduled_from_hold && <span title="Rescheduled out of hold — cleared to dispatch" style={{ marginLeft: 6, fontSize: 9, fontFamily: 'var(--font-mono)', fontWeight: 600, color: '#7c3aed', background: '#f5f3ff', padding: '1px 5px', borderRadius: 4 }}>↻ resched</span>}</td>
                          <td style={{ padding: '9px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text)' }}>{order.sku}</td>
                          <td style={{ padding: '9px 12px', fontFamily: 'var(--font-mono)', fontSize: 11, color: order.scanned_barcode ? 'var(--text2)' : 'var(--text3)' }}>{order.scanned_barcode || '—'}</td>
                          <td style={{ padding: '9px 12px' }}>
                            <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: cc, background: order.courier === 'Bluedart' ? '#eff6ff' : '#f5f3ff', padding: '2px 7px', borderRadius: 4 }}>
                              {order.courier === 'Bluedart' ? 'BD' : 'DL'}
                            </span>
                          </td>
                          <td style={{ padding: '9px 12px' }}>
                            {order.tracking_number ? (
                              <a
                                href={order.courier === 'Bluedart'
                                  ? `https://www.bluedart.com/trackdartresultthirdparty?trackFor=0&trackNo=${order.tracking_number}`
                                  : `https://www.delhivery.com/track/package/${order.tracking_number}`
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{
                                  fontFamily: 'var(--font-mono)', fontSize: 11,
                                  color: 'var(--dispatched)',
                                  background: 'var(--dispatched-bg)',
                                  padding: '2px 7px', borderRadius: 4,
                                  border: '1px solid #bbf7d0',
                                  textDecoration: 'none',
                                  display: 'inline-flex', alignItems: 'center', gap: 4,
                                }}
                                onMouseEnter={e => (e.currentTarget.style.textDecoration = 'underline')}
                                onMouseLeave={e => (e.currentTarget.style.textDecoration = 'none')}
                              >
                                {order.tracking_number}
                                <ExternalLink size={9} />
                              </a>
                            ) : (
                              <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '9px 12px', whiteSpace: 'nowrap' as const }}>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{order.pincode}</span>
                            {order.city && <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 6 }}>{order.city}</span>}
                          </td>
                          <td style={{ padding: '9px 12px', fontSize: 12, color: 'var(--text2)', whiteSpace: 'nowrap' as const }}>{order.promise_date ? new Date(order.promise_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}</td>
                          <td style={{ padding: '9px 12px', whiteSpace: 'nowrap' as const }}>{(() => {
                            const liveStatus = (order.tracking_number && trackingData[order.tracking_number]?.status) || order.tracking_status || null
                            if (!order.promise_date) return <span style={{ fontSize: 11, color: 'var(--text3)' }}>—</span>
                            const promise = new Date(order.promise_date + 'T00:00:00').getTime()
                            if (liveStatus === 'delivered') {
                              const delivered = order.tracking_last_update ? new Date(order.tracking_last_update).getTime() : null
                              if (!delivered) return <span style={{ fontSize: 11, color: 'var(--dispatched)' }}>Delivered</span>
                              const lateDays = Math.round((delivered - promise) / 86400000)
                              if (lateDays < 0) return <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--dispatched)' }}>{Math.abs(lateDays)}d early</span>
                              if (lateDays === 0) return <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--dispatched)' }}>On time</span>
                              return <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--today)' }}>{lateDays}d late</span>
                            }
                            if (liveStatus === 'rto') return <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--critical)' }}>RTO</span>
                            const daysLeft = Math.round((promise - new Date(today + 'T00:00:00').getTime()) / 86400000)
                            return daysLeft < 0
                              ? <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--critical)' }}>{Math.abs(daysLeft)}d over</span>
                              : <span style={{ fontSize: 11, fontWeight: 600, color: daysLeft <= 1 ? 'var(--today)' : 'var(--text2)' }}>{daysLeft}d left</span>
                          })()}</td>
                          <td style={{ padding: '9px 12px' }}>
                            {order.tracking_number && (trackingData[order.tracking_number] || order.tracking_status) ? (() => {
                              const t = trackingData[order.tracking_number] || { status: order.tracking_status!, label: order.tracking_label || order.tracking_status!, lastUpdate: order.tracking_last_update || '' }
                              const colors: Record<string, { color: string; bg: string; border: string }> = {
                                delivered:   { color: 'var(--dispatched)', bg: 'var(--dispatched-bg)', border: '#bbf7d0' },
                                ofd:         { color: '#059669', bg: '#ecfdf5', border: '#6ee7b7' },
                                in_transit:  { color: 'var(--hold)', bg: 'var(--hold-bg)', border: '#bfdbfe' },
                                picked_up:   { color: 'var(--plan)', bg: 'var(--bg2)', border: 'var(--border)' },
                                ndr:         { color: 'var(--today)', bg: 'var(--today-bg)', border: '#fed7aa' },
                                rto:         { color: 'var(--critical)', bg: 'var(--critical-bg)', border: '#fecaca' },
                                booked:      { color: 'var(--text3)', bg: 'var(--bg2)', border: 'var(--border)' },
                                unknown:     { color: 'var(--text3)', bg: 'var(--bg2)', border: 'var(--border)' },
                              }
                              const c = colors[t.status] || colors.unknown
                              return (
                                <a
                                  href={order.courier === 'Bluedart'
                                    ? `https://www.bluedart.com/trackdartresultthirdparty?trackFor=0&trackNo=${order.tracking_number}`
                                    : `https://www.delhivery.com/track/package/${order.tracking_number}`}
                                  target="_blank" rel="noopener noreferrer"
                                  style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 4, border: `1px solid ${c.border}`, background: c.bg, color: c.color, fontSize: 11, fontWeight: 500, whiteSpace: 'nowrap' as const }}
                                  onMouseEnter={e => (e.currentTarget.style.textDecoration = 'underline')}
                                  onMouseLeave={e => (e.currentTarget.style.textDecoration = 'none')}
                                >
                                  {t.label} <ExternalLink size={9} />
                                </a>
                              )
                            })() : (
                              <span style={{ fontSize: 11, color: 'var(--text3)' }}>
                                {order.tracking_number ? '—' : 'No AWB'}
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '9px 12px' }}>
                            <button onClick={() => setHistoryOrder(order)} title="View history"
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2, display: 'flex', alignItems: 'center', borderRadius: 4, transition: 'color 0.15s' }}
                              onMouseEnter={e => e.currentTarget.style.color = 'var(--accent)'}
                              onMouseLeave={e => e.currentTarget.style.color = 'var(--text3)'}
                            >
                              <History size={13} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {/* Pager — 100 per page */}
              {!dispWindowLoading && filteredDispatched.length > DISP_PAGE_SIZE && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                    {dispPageSafe * DISP_PAGE_SIZE + 1}–{Math.min((dispPageSafe + 1) * DISP_PAGE_SIZE, filteredDispatched.length)} of {filteredDispatched.length}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button onClick={() => setDispPage(p => Math.max(0, p - 1))} disabled={dispPageSafe === 0} style={pagerBtn(dispPageSafe === 0)}>← Prev</button>
                    <span style={{ fontSize: 12, color: 'var(--text2)', fontFamily: 'var(--font-mono)' }}>Page {dispPageSafe + 1} / {dispPageCount}</span>
                    <button onClick={() => setDispPage(p => Math.min(dispPageCount - 1, p + 1))} disabled={dispPageSafe >= dispPageCount - 1} style={pagerBtn(dispPageSafe >= dispPageCount - 1)}>Next →</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ════ EOD ════ */}
        {tab === 'allorders' && effectiveAccess.can_allorders && (
          <AllOrdersTab />
        )}

        {tab === 'calllens' && effectiveAccess.can_calllens && (
          <CallLensTab currentUserEmail={user.email || ''} />
        )}

        {tab === 'eod' && effectiveAccess.can_eod && (
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 24, maxWidth: 700 }}>
            <h1 style={{ fontSize: 18, fontWeight: 600 }}>End of Day — {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</h1>

            {/* Reconcile leftover picks — picked but not dispatched -> back to stock */}
            {effectiveAccess.can_eod_reconcile && Object.keys(leftoverPicks).length > 0 && (() => {
              const totalLeft = Object.values(leftoverPicks).reduce((a, b) => a + b, 0)
              const totalReturn = Object.keys(reconcileQty).reduce((a, k) => a + Math.min(reconcileQty[k] || 0, leftoverPicks[k] || 0), 0)
              return (
                <div style={{ border: '1px solid #fed7aa', background: 'var(--today-bg)', borderRadius: 12, padding: '12px 14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Undo2 size={16} style={{ color: 'var(--today)' }} />
                    <div style={{ flex: 1, fontSize: 13, color: 'var(--today)' }}><b>{totalLeft} piece{totalLeft === 1 ? '' : 's'} picked but not dispatched.</b> Return the ones that won&apos;t go out to stock so they&apos;re free for the next picklist.</div>
                    <button onClick={() => setReconcileOpen(o => !o)} style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' as const }}>{reconcileOpen ? 'Hide' : 'Reconcile leftover picks'}</button>
                  </div>
                  {reconcileOpen && (
                    <div style={{ marginTop: 12, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' as const, background: 'var(--surface)' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 10, padding: '8px 14px', background: 'var(--bg2)', fontSize: 11, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '0.06em' }}>
                        <span>SKU</span><span>Picked</span><span style={{ textAlign: 'center' as const }}>Return</span>
                      </div>
                      {Object.keys(leftoverPicks).sort().map(sku => {
                        const have = leftoverPicks[sku]; const q = Math.min(reconcileQty[sku] ?? have, have)
                        const setQ = (v: number) => setReconcileQty(prev => ({ ...prev, [sku]: Math.max(0, Math.min(have, v)) }))
                        return (
                          <div key={sku} style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 10, alignItems: 'center', padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 500 }}>{sku}</span>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text3)' }}>{have}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <button onClick={() => setQ(q - 1)} style={{ width: 26, height: 26, padding: 0, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer' }}>&minus;</button>
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, width: 18, textAlign: 'center' as const, color: q === 0 ? 'var(--text3)' : 'var(--text)' }}>{q}</span>
                              <button onClick={() => setQ(q + 1)} style={{ width: 26, height: 26, padding: 0, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', cursor: 'pointer' }}>+</button>
                            </div>
                          </div>
                        )
                      })}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderTop: '1px solid var(--border)' }}>
                        <span style={{ fontSize: 12, color: 'var(--text3)' }}>Set 0 to keep a piece picked (going tomorrow).</span>
                        <button onClick={runReconcile} disabled={reconciling || totalReturn === 0} style={{ marginLeft: 'auto', padding: '8px 16px', borderRadius: 8, border: 'none', background: totalReturn === 0 ? 'var(--bg2)' : 'var(--accent)', color: totalReturn === 0 ? 'var(--text3)' : '#fff', fontSize: 13, fontWeight: 600, cursor: totalReturn === 0 || reconciling ? 'default' : 'pointer' }}>{reconciling ? 'Returning…' : `Return ${totalReturn} to stock`}</button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}

            {/* Dispatch performance strip */}
            {(() => {
              const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString().split('T')[0]
              const dispatchedToday = orders.filter(o => o.is_dispatched && o.dispatched_at && o.dispatched_at.startsWith(today)).length
              const scheduledTodayTotal = dispatchedToday + dispatchTodayCount
              const dispatched7d = orders.filter(o => o.is_dispatched && o.dispatched_at && o.dispatched_at.slice(0, 10) >= sevenDaysAgo)
              // Avg days late: dispatched date minus scheduled date, only when both known and positive
              const lateDiffs = dispatched7d
                .filter(o => o.scheduled_date)
                .map(o => Math.round((new Date(o.dispatched_at!.slice(0, 10)).getTime() - new Date(o.scheduled_date!).getTime()) / 86400000))
              const avgLate = lateDiffs.length > 0 ? (lateDiffs.reduce((s, d) => s + d, 0) / lateDiffs.length) : null
              return (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
                  {[
                    { label: 'Dispatched today', value: scheduledTodayTotal > 0 ? `${dispatchedToday}/${scheduledTodayTotal}` : '—' },
                    { label: 'Last 7 days', value: `${dispatched7d.length} dispatched` },
                    { label: 'Avg delay (7d)', value: avgLate === null ? '—' : avgLate <= 0 ? 'on time' : `${avgLate.toFixed(1)}d late` },
                  ].map(s => (
                    <div key={s.label} style={{ display: 'flex', alignItems: 'baseline', gap: 7, padding: '7px 14px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 20 }}>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{s.value}</span>
                      <span style={{ fontSize: 11, color: 'var(--text3)' }}>{s.label}</span>
                    </div>
                  ))}
                </div>
              )
            })()}
            {eodDone ? (
              (() => {
                const dispatchedToday = orders.filter(o => o.is_dispatched && o.dispatched_at && o.dispatched_at.startsWith(today))
                const missedToday = orders.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date === today && !o.is_cancelled && !o.is_dispatched)
                const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0]
                const tomorrowLabel = new Date(tomorrow + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
                return (
                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 16 }}>
                    {/* Reconciliation summary */}
                    <div style={{ ...card, padding: 28, border: missedToday.length > 0 ? '1px solid #fed7aa' : '1px solid #bbf7d0', background: missedToday.length > 0 ? '#fffbeb' : 'var(--dispatched-bg)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: missedToday.length > 0 ? 'var(--today)' : 'var(--dispatched)', marginBottom: 20 }}>
                        {missedToday.length > 0 ? <AlertCircle size={22} /> : <CheckCircle size={22} />}
                        <span style={{ fontWeight: 700, fontSize: 16 }}>
                          {missedToday.length > 0 ? `Batch confirmed — ${missedToday.length} still pending today` : 'All of today\'s orders dispatched'}
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>
                        {[
                          { label: 'Scheduled Today', value: dispatchedToday.length + missedToday.length, color: 'var(--text)' },
                          { label: 'Dispatched', value: dispatchedToday.length, color: 'var(--dispatched)' },
                          { label: 'Missed', value: missedToday.length, color: missedToday.length > 0 ? '#dc2626' : 'var(--text3)' },
                        ].map(s => (
                          <div key={s.label} style={{ textAlign: 'center' as const }}>
                            <div style={{ fontSize: 32, fontFamily: 'var(--font-mono)', fontWeight: 500, color: s.color }}>{s.value}</div>
                            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4 }}>{s.label}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Missed orders list + reschedule */}
                    {missedToday.length > 0 && (
                      <div style={{ ...card, overflow: 'hidden' }}>
                        <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Missed orders</span>
                          <button
                            onClick={async () => {
                              const ids = missedToday.map(o => o.id)
                              await supabase.from('dispatch_orders').update({ scheduled_date: tomorrow, updated_at: new Date().toISOString() }).in('id', ids)
                              for (const o of missedToday) {
                                logEvent(o.order_id, 'rescheduled', `Rescheduled to ${tomorrowLabel} (missed EOD)`)
                              }
                              setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, scheduled_date: tomorrow } : o))
                            }}
                            style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}
                          >
                            <Calendar size={12} /> Reschedule all to {tomorrowLabel}
                          </button>
                        </div>
                        {missedToday.map((o, i) => (
                          <div key={o.id} style={{ padding: '9px 20px', borderBottom: i < missedToday.length - 1 ? '1px solid var(--border)' : 'none', display: 'flex', gap: 12, alignItems: 'center', fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                            <span style={{ color: 'var(--text)', fontWeight: 500, minWidth: 140 }}>{o.customer_name}</span>
                            <span style={{ color: 'var(--text2)' }}>{o.sku}</span>
                            <span style={{ color: 'var(--text3)', marginLeft: 'auto' }}>{o.tracking_number || 'no AWB'}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Run another batch */}
                    <button onClick={() => { setEodDone(false); setShypassistText(''); setEodMatchResult(null) }}
                      style={{ alignSelf: 'flex-start', padding: '9px 18px', borderRadius: 7, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                      <RefreshCw size={14} /> Process another batch
                    </button>
                  </div>
                )
              })()
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
                  {[
                    { label: "Going Today", value: dispatchTodayCount, color: '#059669', bg: '#ecfdf5' },
                    { label: 'Future Scheduled', value: scheduledCount - dispatchTodayCount, color: 'var(--hold)', bg: 'var(--hold-bg)' },
                    { label: 'On Hold', value: holdCount, color: 'var(--text2)', bg: 'var(--surface)' },
                    { label: 'Unfulfillable', value: unfulfillableCount, color: 'var(--critical)', bg: 'var(--critical-bg)' }
                  ].map(s => (
                    <div key={s.label} style={{ padding: 16, background: s.bg, border: '1px solid var(--border)', borderRadius: 8, textAlign: 'center' as const }}>
                      <div style={{ fontSize: 24, fontFamily: 'var(--font-mono)', fontWeight: 500, color: s.color }}>{s.value}</div>
                      <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4 }}>{s.label}</div>
                    </div>
                  ))}
                </div>
                {/* Future scheduled orders info */}
                {scheduledCount - dispatchTodayCount > 0 && (
                  <div style={{ ...card, padding: 16 }}>
                    <div style={{ fontSize: 12, fontFamily: 'var(--font-mono)', fontWeight: 500, color: 'var(--text2)', marginBottom: 10 }}>SCHEDULED FOR FUTURE DATES</div>
                    {Array.from(new Set(
                      orders.filter(o => o.plan_decision === 'scheduled' && o.scheduled_date && o.scheduled_date > today && !o.is_cancelled && !o.is_dispatched)
                        .map(o => o.scheduled_date!)
                    )).sort().map(date => {
                      const count = orders.filter(o => o.scheduled_date === date && o.plan_decision === 'scheduled').length
                      return (
                        <div key={date} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                          <Calendar size={13} style={{ color: 'var(--hold)' }} />
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text)' }}>
                            {new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
                          </span>
                          <span style={{ color: 'var(--text3)', fontSize: 12 }}>{count} orders</span>
                        </div>
                      )
                    })}
                  </div>
                )}
                {undecidedCount > 0 && (
                  <div style={{ padding: '12px 16px', background: 'var(--today-bg)', border: '1px solid #fed7aa', borderRadius: 8, color: 'var(--today)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle size={15} />{undecidedCount} orders still undecided — complete Plan tab first.
                  </div>
                )}

                {/* ── Scan-out verification ── */}
                <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column' as const, gap: 16, border: '1px solid var(--accent)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ScanLine size={16} style={{ color: 'var(--accent)' }} />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 600, color: 'var(--text)', letterSpacing: '0.05em' }}>SCAN-OUT VERIFICATION</span>
                    {currentBatch(scanCourier).length > 0 && (
                      <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--dispatched)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <CheckCircle size={13} /> {currentBatch(scanCourier).length} in this batch
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--text3)', margin: 0, lineHeight: 1.5 }}>
                    Pick the courier you&apos;re loading, scan the AWB on the box, then scan the item barcode. The item&apos;s barcode (Master SKU + piece number, e.g. <span style={{ fontFamily: 'var(--font-mono)' }}>-1</span>) is checked against the order&apos;s mapped SKU before it&apos;s marked dispatched — catching mis-picks at the loading point.
                  </p>

                  {/* Stock-gate status + owner toggle */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 7, background: stockGateOn ? 'var(--dispatched-bg)' : 'var(--bg2)', border: `1px solid ${stockGateOn ? '#bbf7d0' : 'var(--border)'}` }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: stockGateOn ? 'var(--dispatched)' : 'var(--text3)' }}>
                      Stock gate: {stockGateOn ? 'ON — must be in warehouse stock' : 'OFF — no stock check'}
                    </span>
                    {isOwner && (
                      <button onClick={toggleStockGate} disabled={stockGateSaving} title="Owner: enable after opening stock is imported" style={{
                        marginLeft: 'auto', width: 42, height: 24, borderRadius: 12, border: 'none', cursor: stockGateSaving ? 'default' : 'pointer',
                        background: stockGateOn ? 'var(--dispatched)' : 'var(--border2)', position: 'relative' as const, transition: 'background 0.15s', flexShrink: 0,
                      }}>
                        <span style={{ position: 'absolute' as const, top: 2, left: stockGateOn ? 20 : 2, width: 20, height: 20, borderRadius: '50%', background: '#fff', transition: 'left 0.15s' }} />
                      </button>
                    )}
                  </div>

                  {/* Pick-gate status + owner toggle */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 7, background: pickGateOn ? 'var(--dispatched-bg)' : 'var(--bg2)', border: `1px solid ${pickGateOn ? '#bbf7d0' : 'var(--border)'}` }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: pickGateOn ? 'var(--dispatched)' : 'var(--text3)' }}>
                      Pick gate: {pickGateOn ? 'ON — must be picked before dispatch' : 'OFF — stocked pieces dispatch directly'}
                    </span>
                    {isOwner && (
                      <button onClick={togglePickGate} disabled={pickGateSaving} title="Owner: enable once the pick step is in use" style={{
                        marginLeft: 'auto', width: 42, height: 24, borderRadius: 12, border: 'none', cursor: pickGateSaving ? 'default' : 'pointer',
                        background: pickGateOn ? 'var(--dispatched)' : 'var(--border2)', position: 'relative' as const, transition: 'background 0.15s', flexShrink: 0,
                      }}>
                        <span style={{ position: 'absolute' as const, top: 2, left: pickGateOn ? 20 : 2, width: 20, height: 20, borderRadius: '50%', background: '#fff', transition: 'left 0.15s' }} />
                      </button>
                    )}
                  </div>

                  {/* Courier selector with day counts */}
                  <div style={{ display: 'flex', gap: 12 }}>
                    {(['Bluedart', 'Delhivery'] as const).map(c => {
                      const stats = courierDayStats(c)
                      const isSel = scanCourier === c
                      const cc = c === 'Bluedart' ? '#2563eb' : '#7c3aed'
                      return (
                        <button key={c} onClick={() => { setScanCourier(c); resetScan() }} style={{
                          flex: 1, padding: '12px 16px', borderRadius: 8, cursor: 'pointer', textAlign: 'left' as const,
                          background: isSel ? (c === 'Bluedart' ? '#eff6ff' : '#f5f3ff') : 'var(--surface)',
                          border: `2px solid ${isSel ? cc : 'var(--border)'}`,
                          display: 'flex', flexDirection: 'column' as const, gap: 6,
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ width: 9, height: 9, borderRadius: '50%', background: cc }} />
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 700, color: isSel ? cc : 'var(--text)' }}>{c}</span>
                            {isSel && <span style={{ marginLeft: 'auto', fontSize: 10, color: cc, fontWeight: 600 }}>● loading</span>}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 22, fontWeight: 700, color: isSel ? cc : 'var(--text)' }}>{stats.dispatched}<span style={{ fontSize: 14, color: 'var(--text3)', fontWeight: 500 }}> / {stats.planned}</span></span>
                            <span style={{ fontSize: 11, color: 'var(--text3)' }}>dispatched today</span>
                          </div>
                        </button>
                      )
                    })}
                  </div>

                  {!scanCourier ? (
                    <div style={{ padding: '14px 16px', background: 'var(--bg2)', border: '1px dashed var(--border)', borderRadius: 8, fontSize: 13, color: 'var(--text3)', textAlign: 'center' as const }}>
                      Select a courier above to start scanning.
                    </div>
                  ) : (
                  <>
                  {/* Step 1: AWB */}
                  <div>
                    <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 6, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>1 · SCAN AWB <span style={{ color: 'var(--text3)', fontWeight: 400 }}>({scanCourier})</span></label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        ref={awbInputRef}
                        value={scanAwb}
                        onChange={e => setScanAwb(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') handleScanAwb(scanAwb) }}
                        placeholder="Scan or type AWB, press Enter…"
                        disabled={!!scanOrder}
                        autoFocus
                        style={{ flex: 1, padding: '11px 14px', borderRadius: 7, border: `1px solid ${scanOrder ? 'var(--border)' : 'var(--accent)'}`, background: scanOrder ? 'var(--bg2)' : 'var(--bg)', color: 'var(--text)', fontSize: 15, fontFamily: 'var(--font-mono)', outline: 'none' }}
                      />
                      {(scanOrder || scanError) && (
                        <button onClick={resetScan} title="Clear and scan a new piece" style={{ flexShrink: 0, padding: '0 18px', borderRadius: 7, border: '1px solid var(--critical)', background: 'var(--critical-bg)', color: 'var(--critical)', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' as const }}>
                          <X size={15} /> Clear / New scan
                        </button>
                      )}
                    </div>
                  </div>

                  {scanError && (
                    <div style={{ padding: '10px 14px', background: 'var(--critical-bg)', border: '1px solid #fecaca', borderRadius: 7, color: 'var(--critical)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AlertCircle size={15} style={{ flexShrink: 0 }} /> {scanError}
                    </div>
                  )}

                  {scanSuccess && !scanError && !stockPrompt && (
                    <div style={{ padding: '10px 14px', background: 'var(--dispatched-bg)', border: '1px solid #bbf7d0', borderRadius: 7, color: 'var(--dispatched)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ flexShrink: 0, fontWeight: 700 }}>✓</span>
                      <span>Dispatched &amp; deducted — <span style={{ fontFamily: 'var(--font-mono)' }}>{scanSuccess.sku}</span> now <b>{scanSuccess.remaining}</b> in stock.</span>
                    </div>
                  )}

                  {stockPrompt && (
                    <div style={{ padding: '12px 14px', background: 'var(--today-bg)', border: '1px solid #fed7aa', borderRadius: 7, display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
                      <div style={{ fontSize: 13, color: 'var(--today)', fontWeight: 600 }}>Not in stock</div>
                      <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.5 }}>{stockPrompt.reason}</div>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
                        {stockPrompt.pickBypassId && (
                          <button onClick={() => dispatchWithoutPick(stockPrompt.scanned, stockPrompt.seq, stockPrompt.pickBypassId!, stockPrompt.pickBypassSku ?? null)} style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Dispatch anyway (skip pick)</button>
                        )}
                        <button onClick={() => moveToStockAndDispatch(stockPrompt.scanned, stockPrompt.seq)} style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: 'var(--dispatched)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Move to stock &amp; dispatch</button>
                        <button onClick={() => forceDispatchFromPrompt(stockPrompt.scanned, stockPrompt.seq)} style={{ padding: '7px 16px', borderRadius: 6, border: 'none', background: 'var(--today)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Force dispatch (no stock)</button>
                        <button onClick={() => { setStockPrompt(null); setScanError(null); setScanItem('') }} style={{ padding: '7px 16px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>Cancel</button>
                      </div>
                    </div>
                  )}

                  {/* Step 2: order pulled + item scan */}
                  {scanOrder && (
                    <>
                      <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 7, padding: '12px 14px', display: 'flex', flexDirection: 'column' as const, gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{scanOrder.customer_name}</span>
                          <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600, color: scanOrder.courier === 'Bluedart' ? '#2563eb' : '#7c3aed', background: scanOrder.courier === 'Bluedart' ? '#eff6ff' : '#f5f3ff', padding: '2px 7px', borderRadius: 4 }}>{scanOrder.courier === 'Bluedart' ? 'BD' : 'DL'}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)' }}>{scanOrder.order_id}</span>
                          {(() => {
                            const d = displayDaysLeft(scanOrder)
                            if (d === null) return null
                            const overdue = d < 0, today = d === 0
                            const color = overdue ? 'var(--critical)' : today ? 'var(--today)' : 'var(--dispatched)'
                            const bg = overdue ? 'var(--critical-bg)' : today ? 'var(--today-bg)' : 'var(--dispatched-bg)'
                            const label = overdue ? `${Math.abs(d)}d overdue` : today ? 'due today' : `${d}d left`
                            return (
                              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 700, color, background: bg, padding: '2px 8px', borderRadius: 4, whiteSpace: 'nowrap' as const }}>
                                {label}
                              </span>
                            )
                          })()}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                          <span style={{ fontSize: 11, color: 'var(--text3)' }}>Expected barcode SKU:</span>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 700, color: scanOrder.barcode_sku ? 'var(--accent)' : 'var(--critical)' }}>
                            {scanOrder.barcode_sku ? `${scanOrder.barcode_sku}-N` : 'NOT MAPPED'}
                          </span>
                        </div>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: 11, color: 'var(--text2)', marginBottom: 6, fontWeight: 600, fontFamily: 'var(--font-mono)' }}>2 · SCAN ITEM BARCODE</label>
                        <input
                          ref={itemInputRef}
                          value={scanItem}
                          onChange={e => setScanItem(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') handleScanItem(scanItem) }}
                          placeholder="Scan the item barcode, press Enter…"
                          autoFocus
                          style={{ width: '100%', padding: '11px 14px', borderRadius: 7, border: '1px solid var(--accent)', background: 'var(--bg)', color: 'var(--text)', fontSize: 15, fontFamily: 'var(--font-mono)', outline: 'none' }}
                        />
                      </div>
                    </>
                  )}

                  {/* Result block — only shown on a wrong-item mismatch (success is instant) */}
                  {scanResult && !scanResult.ok && (
                    <div style={{ padding: '16px 18px', background: 'var(--critical-bg)', border: '2px solid var(--critical)', borderRadius: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
                        <AlertTriangle size={28} style={{ color: 'var(--critical)', flexShrink: 0 }} />
                        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--critical)' }}>WRONG ITEM — not dispatched</div>
                      </div>
                      <div style={{ display: 'flex', gap: 20, fontFamily: 'var(--font-mono)', fontSize: 13, flexWrap: 'wrap' as const }}>
                        <div><span style={{ color: 'var(--text3)' }}>Expected: </span><span style={{ color: 'var(--dispatched)', fontWeight: 700 }}>{scanResult.expected}</span></div>
                        <div><span style={{ color: 'var(--text3)' }}>Scanned: </span><span style={{ color: 'var(--critical)', fontWeight: 700 }}>{scanResult.scanned}</span></div>
                      </div>
                      <button onClick={() => { setScanItem(''); setScanResult(null) }} style={{ marginTop: 12, padding: '7px 16px', borderRadius: 6, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Rescan item</button>
                    </div>
                  )}

                  {/* Live batch list — scanned & not yet manifested for this courier */}
                  {currentBatch(scanCourier).length > 0 && (
                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' as const }}>
                      <div style={{ padding: '8px 14px', background: 'var(--bg2)', fontSize: 11, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text2)', letterSpacing: '0.04em', display: 'flex', justifyContent: 'space-between' }}>
                        <span>THIS BATCH ({currentBatch(scanCourier).length})</span>
                        <span style={{ color: 'var(--text3)' }}>{scanCourier}</span>
                      </div>
                      <div style={{ maxHeight: 180, overflowY: 'auto' as const }}>
                        {currentBatch(scanCourier).slice(0, 40).map((s, i) => (
                          <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 14px', borderTop: i === 0 ? 'none' : '1px solid var(--border)', fontSize: 12 }}>
                            <CheckCircle size={13} style={{ color: 'var(--dispatched)', flexShrink: 0 }} />
                            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text2)' }}>{s.tracking_number}</span>
                            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text3)', marginLeft: 'auto' }}>{s.barcode_sku || s.sku}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Older un-manifested stragglers — dispatched before today, still open */}
                  {olderBatch(scanCourier).length > 0 && (() => {
                    const older = olderBatch(scanCourier)
                    const n = older.length
                    return (
                      <div style={{ border: '1px solid var(--today)', background: 'var(--today-bg)', borderRadius: 8, padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' as const }}>
                        <span style={{ fontSize: 13, color: 'var(--today)', fontWeight: 600 }}>
                          ⚠ {n} older un-manifested {scanCourier} piece{n !== 1 ? 's' : ''} from before today
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>
                          {older.slice(0, 3).map(o => o.tracking_number).join(', ')}{n > 3 ? ` +${n - 3} more` : ''}
                        </span>
                        <button
                          onClick={() => {
                            if (confirm(`Manifest ${n} older ${scanCourier} piece${n !== 1 ? 's' : ''} from before today? This generates the manifest and closes them out of the batch.`)) {
                              generateManifest(scanCourier!, older)
                            }
                          }}
                          style={{
                            marginLeft: 'auto', padding: '8px 16px', borderRadius: 7, border: '1px solid var(--today)',
                            background: 'var(--surface)', color: 'var(--today)', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', gap: 6,
                          }}
                        >
                          Manifest older
                        </button>
                      </div>
                    )
                  })()}

                  {/* Complete dispatch → manifest (this batch only) */}
                  {(() => {
                    const cc = scanCourier === 'Bluedart' ? '#2563eb' : '#7c3aed'
                    const n = currentBatch(scanCourier).length
                    return (
                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' as const }}>
                        <div style={{ fontSize: 13, color: 'var(--text2)' }}>
                          <strong style={{ color: cc, fontFamily: 'var(--font-mono)' }}>{n}</strong> {scanCourier} piece{n !== 1 ? 's' : ''} in this batch
                        </div>
                        <button
                          onClick={() => generateManifest(scanCourier!)}
                          disabled={n === 0}
                          style={{
                            marginLeft: 'auto', padding: '9px 18px', borderRadius: 7, border: 'none',
                            background: n === 0 ? 'var(--bg2)' : 'var(--dispatched)',
                            color: n === 0 ? 'var(--text3)' : '#fff',
                            fontSize: 13, fontWeight: 600, cursor: n === 0 ? 'not-allowed' : 'pointer',
                            display: 'flex', alignItems: 'center', gap: 7,
                          }}
                        >
                          <Printer size={15} /> Complete Dispatch — Generate Manifest
                        </button>
                      </div>
                    )
                  })()}
                  </>
                  )}
                </div>

                {/* Fallback divider */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                  <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>OR USE PASTE FALLBACK</span>
                  <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                </div>

                <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column' as const, gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Truck size={14} style={{ color: 'var(--text2)' }} />
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 500, color: 'var(--text2)', letterSpacing: '0.05em' }}>SHYPASSIST EXPORT</span>
                    <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)' }}>Paste SKU · QTY · AWB data</span>
                  </div>
                  <textarea value={shypassistText} onChange={e => { setShypassistText(e.target.value); setEodMatchResult(null) }}
                    placeholder={'SKU\tQTY\tAWB\nHT-DBM-EL-4x6\t1\t305328290\n...'}
                    style={{ height: 200, width: '100%', padding: '12px 14px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 7, color: 'var(--text)', fontFamily: 'var(--font-mono)', fontSize: 12, resize: 'vertical' as const, outline: 'none', lineHeight: 1.5, transition: 'border-color 0.15s' }}
                    onFocus={e => e.target.style.borderColor = 'var(--accent)'}
                    onBlur={e => e.target.style.borderColor = 'var(--border)'}
                  />
                  <button onClick={parseShypassist} disabled={!shypassistText.trim() || dispatchTodayCount === 0} style={{ padding: '9px 20px', borderRadius: 7, background: !shypassistText.trim() || dispatchTodayCount === 0 ? 'var(--bg2)' : 'var(--accent)', border: 'none', color: !shypassistText.trim() || dispatchTodayCount === 0 ? 'var(--text3)' : '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, width: 'fit-content' }}>
                    <CheckCircle size={14} /> Match & Preview
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* ════ RETURNS ════ */}
        {tab === 'returncalls' && effectiveAccess.can_calllens && (
          <CallLensTab currentUserEmail={user.email || ''} initialQueue="returncalls" />
        )}
        {tab === 'returnspickup' && effectiveAccess.can_returns && (
          <ReturnsPickupTab userEmail={user.email || ''} onChanged={() => setBadgeBump(b => b + 1)} />
        )}
        {tab === 'returnsrefund' && effectiveAccess.can_returns && (
          <ReturnsRefundTab userEmail={user.email || ''} canSeeAmount={effectiveAccess.can_returns}
            onOpenOrder={(order: DBOrder) => setHistoryOrder(order)} reloadSignal={returnsReload}
            onChanged={() => setBadgeBump(b => b + 1)} />
        )}

        {tab === 'returns' && effectiveAccess.can_returns && (
          <ReturnsTab
            canSeeAmount={effectiveAccess.can_returns}
            onOpenOrder={(order: DBOrder) => setHistoryOrder(order)}
            reloadSignal={returnsReload}
          />
        )}

        {/* ════ RETURNS TEST (owner only) ════ */}
        {tab === 'returnstest' && !!effectiveAccess.can_returns_test && (
          <ReturnsTestTab
            allReturns={effectiveAccess.can_returns ? { canSeeAmount: effectiveAccess.can_returns, onOpenOrder: (order: DBOrder) => setHistoryOrder(order) } : null}
            onNavigate={(k: string) => { if (k.startsWith('wh:')) { setWarehouseTab(k.slice(3) as typeof warehouseTab); setTab('warehouse') } else { setTab(k as Tab) } }}
            reloadSignal={returnsReload}
          />
        )}

        {/* ════ SKU MAP ════ */}
        {tab === 'skumap' && effectiveAccess.can_users && (
          <SkuMapTab />
        )}
        {tab === 'handling' && effectiveAccess.can_handling && (
          <HandlingTimeTab userEmail={user.email || ''} />
        )}

        {/* ════ WAREHOUSE ════ */}
        {tab === 'warehouse' && (effectiveAccess.can_wh_stock || effectiveAccess.can_wh_coating || effectiveAccess.can_wh_coating_orders || effectiveAccess.can_wh_picking || effectiveAccess.can_wh_inventory || effectiveAccess.can_wh_barcodes || effectiveAccess.can_wh_pack_generate || effectiveAccess.can_wh_pack_scan || effectiveAccess.can_wh_pack_stockin || effectiveAccess.can_wh_pack_pick || effectiveAccess.can_wh_pack_columns || effectiveAccess.can_wh_pack_fba || effectiveAccess.can_wh_pack_inventory || effectiveAccess.can_wh_pack_rto || effectiveAccess.can_wh_pack_treatment || effectiveAccess.can_wh_pack_units || effectiveAccess.can_wh_pack_lifecycle || effectiveAccess.can_wh_pack_map) && (
          <WarehouseSection userId={user.id} access={effectiveAccess} isOwner={isOwner} userEmail={user.email || undefined} topTab={warehouseTab} onTopTabChange={setWarehouseTab} />
        )}

        {tab === 'recon' && effectiveAccess.can_recon && (
          <ReconSection />
        )}

        {tab === 'otdr' && effectiveAccess.can_otdr && (
          <OtdrTab />
        )}
        {tab === 'delays' && effectiveAccess.can_delays && (
          <DelaysTab orders={orders} userEmail={user.email || undefined} onOrderUpdate={(oid, patch) => setOrders(prev => prev.map(o => o.order_id === oid ? { ...o, ...patch } as typeof o : o))} />
        )}
        {tab === 'private' && effectiveAccess.can_dispatched && (
          <PrivateTab currentUserEmail={user.email || null} />
        )}
        {tab === 'reports' && effectiveAccess.can_reports && (
          <ReportsTab userEmail={user.email || ''} isOwner={isOwner} onPendingChange={setPendingReports} />
        )}

        {/* ════ USERS ════ */}
        {tab === 'users' && effectiveAccess.can_users && (
          <UsersTab ownerEmail={user.email!} />
        )}
      </main>

      {/* History panel */}
      {historyOrder && (
        <OrderHistoryPanel
          order={historyOrder}
          currentUserEmail={user.email || ''}
          onClose={() => setHistoryOrder(null)}
          onReturnCreated={() => setReturnsReload(n => n + 1)}
        />
      )}

      {/* Dispatch checklist — appears after Generate Docs. Session-only ticks. */}
      {genOverlayOpen && typeof document !== 'undefined' && createPortal((() => {
        const total = genRows.length
        const doneCount = genRows.filter(r => r.status === 'ok' || r.status === 'failed').length
        const okCount = genRows.filter(r => r.status === 'ok').length
        const failCount = genRows.filter(r => r.status === 'failed').length
        const leftCount = total - doneCount
        const pct = total ? Math.round((doneCount / total) * 100) : 0
        const closeOverlay = () => { setGenOverlayOpen(false); setGenRows([]); setGenError(null); setGenSummary(null) }

        const byCourier: Record<string, typeof checklist> = {}
        for (const r of checklist) (byCourier[r.courier] ??= []).push(r)
        const couriers = Object.keys(byCourier).sort()
        const daysBadge = (d: number | null) => {
          if (d == null) return { bg: 'var(--bg2)', fg: 'var(--text3)', txt: '—' }
          if (d < 0) return { bg: 'var(--critical-bg)', fg: 'var(--critical)', txt: `${Math.abs(d)}d overdue` }
          if (d === 0) return { bg: 'var(--today-bg)', fg: 'var(--today)', txt: 'due today' }
          if (d <= 2) return { bg: '#fff4e6', fg: '#a86420', txt: `${d} day${d === 1 ? '' : 's'}` }
          return { bg: 'var(--dispatched-bg)', fg: 'var(--dispatched)', txt: `${d} days` }
        }
        const keyOf = (r: typeof checklist[number]) => `${r.courier}-${r.seq}`
        const totalTicked = Object.values(checklistTicks).filter(Boolean).length
        const doPrint = () => {
          document.body.classList.add('checklist-printing')
          const cleanup = () => { document.body.classList.remove('checklist-printing'); window.removeEventListener('afterprint', cleanup) }
          window.addEventListener('afterprint', cleanup)
          setTimeout(() => window.print(), 60)
        }
        const statusCell = (s: string) => {
          if (s === 'ok') return <span style={{ color: 'var(--dispatched)', fontWeight: 800, fontSize: 14, width: 18, textAlign: 'center' as const, display: 'inline-block' }}>✓</span>
          if (s === 'failed') return <span style={{ color: 'var(--critical)', fontWeight: 800, fontSize: 14, width: 18, textAlign: 'center' as const, display: 'inline-block' }}>✗</span>
          if (s === 'working') return <span style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--border2)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite', display: 'inline-block' }} />
          return <span style={{ color: 'var(--text3)', fontSize: 12, width: 18, textAlign: 'center' as const, display: 'inline-block' }}>○</span>
        }

        return (
          <div className="dl-checklist-overlay" onClick={() => { if (!genDocs) closeOverlay() }} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1100, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 20, overflowY: 'auto' as const }}>
            <div className="dl-checklist-card" onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, border: '1px solid var(--border)', padding: 24, maxWidth: 820, width: '100%', margin: '24px 0', boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <Printer size={16} style={{ color: 'var(--accent)' }} />
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Generate Dispatch</h3>
                <span className="no-print" style={{ fontSize: 12, color: genError ? 'var(--critical)' : genDocs ? 'var(--text3)' : 'var(--dispatched)', fontFamily: 'var(--font-mono)' }}>
                  {genDocs ? (genProgress || 'Working…') : genError ? 'Failed' : 'Done'}
                </span>
                <button className="no-print" disabled={genDocs} onClick={closeOverlay} style={{ marginLeft: 'auto', padding: '5px 12px', borderRadius: 7, border: 'none', background: genDocs ? 'var(--bg2)' : 'var(--accent)', color: genDocs ? 'var(--text3)' : '#fff', fontSize: 12, fontWeight: 700, cursor: genDocs ? 'not-allowed' : 'pointer', opacity: genDocs ? 0.6 : 1 }}>Close</button>
              </div>

              {/* Progress bar + tally */}
              {total > 0 && (
                <div className="no-print" style={{ marginBottom: 12 }}>
                  <div style={{ height: 6, borderRadius: 3, background: 'var(--bg2)', overflow: 'hidden', marginBottom: 6 }}>
                    <div style={{ height: '100%', width: `${pct}%`, background: 'var(--dispatched)', transition: 'width 0.2s' }} />
                  </div>
                  <div style={{ display: 'flex', gap: 14, fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                    <span style={{ color: 'var(--dispatched)' }}>{okCount} generated</span>
                    <span style={{ color: failCount ? 'var(--critical)' : 'var(--text3)' }}>{failCount} failed</span>
                    <span style={{ color: 'var(--text3)' }}>{leftCount} left</span>
                  </div>
                </div>
              )}

              {genError && (
                <div className="no-print" style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 8, background: 'var(--critical-bg)', border: '1px solid #fecaca', color: 'var(--critical)', fontSize: 13 }}>
                  Generation error: {genError}
                </div>
              )}

              {/* Live per-label list */}
              {total > 0 && (
                <div className="no-print" style={{ maxHeight: 260, overflowY: 'auto' as const, border: '1px solid var(--border)', borderRadius: 8, marginBottom: (!genDocs && checklist.length > 0) ? 18 : 0 }}>
                  {genRows.map((r, i) => (
                    <div key={r.orderId} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', borderTop: i === 0 ? 'none' : '1px solid var(--border)', background: r.status === 'failed' ? 'var(--critical-bg)' : 'transparent' }}>
                      {statusCell(r.status)}
                      <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 700, padding: '2px 6px', borderRadius: 4, color: r.courier === 'Bluedart' ? '#2563eb' : '#7c3aed', background: r.courier === 'Bluedart' ? '#eff6ff' : '#f5f3ff' }}>{r.courier === 'Bluedart' ? 'BD' : 'SR'}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{r.orderId}</span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)' }}>{r.sku || '—'}</span>
                      {r.status === 'failed' && r.error && <span style={{ fontSize: 11, color: 'var(--critical)', marginLeft: 'auto', textAlign: 'right' as const }}>{r.error}</span>}
                    </div>
                  ))}
                </div>
              )}

              {/* Summary line */}
              {!genDocs && genSummary && (
                <div className="no-print" style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)', margin: '4px 0 14px' }}>
                  {genSummary.labels} labels · {genSummary.invoices} invoices{genSummary.failed ? ` · ${genSummary.failed} issue(s)` : ''} — PDFs downloaded.
                </div>
              )}

              {/* Checklist (once generation is done) */}
              {!genDocs && checklist.length > 0 && (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                    <h4 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Dispatch checklist</h4>
                    <span className="no-print" style={{ fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{totalTicked} / {checklist.length} stuck</span>
                    <button className="no-print" onClick={doPrint} style={{ marginLeft: 'auto', padding: '5px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Print</button>
                  </div>
                  <p className="no-print" style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--text3)' }}>Tick each label as you stick it on its box. The number on the label matches the number here. (Ticks reset if you refresh.)</p>
                  {couriers.map(courier => {
                    const rows = byCourier[courier]
                    const stuck = rows.filter(r => checklistTicks[keyOf(r)]).length
                    return (
                      <div key={courier} style={{ marginBottom: 18, breakInside: 'avoid' as const }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: '8px 8px 0 0', borderBottom: 'none' }}>
                          <span style={{ fontSize: 11, fontWeight: 700, fontFamily: 'var(--font-mono)', padding: '3px 9px', borderRadius: 20, background: courier === 'Bluedart' ? '#e8eef7' : '#eef3e8', color: courier === 'Bluedart' ? '#2b5a9e' : '#5a7a2b' }}>{courier.toUpperCase()}</span>
                          <span style={{ fontWeight: 600, fontSize: 13 }}>{rows.length} label{rows.length === 1 ? '' : 's'}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)', fontFamily: 'var(--font-mono)' }}>{stuck} / {rows.length} stuck</span>
                        </div>
                        <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: 13, border: '1px solid var(--border)', borderRadius: '0 0 8px 8px', overflow: 'hidden', tableLayout: 'fixed' as const }}>
                          <thead><tr>{[['✓', 40], ['#', 48], ['SKU', 0], ['AWB', 0], ['Days left', 110]].map(([h, wdt]) => <th key={h as string} style={{ textAlign: 'left' as const, fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text3)', fontWeight: 500, padding: '7px 12px', background: 'var(--surface)', width: (wdt as number) ? (wdt as number) : 'auto' }}>{h}</th>)}</tr></thead>
                          <tbody>
                            {rows.map(r => {
                              const k = keyOf(r), on = !!checklistTicks[k], b = daysBadge(r.daysLeft)
                              return (
                                <tr key={k} onClick={() => setChecklistTicks(p => ({ ...p, [k]: !p[k] }))} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer', opacity: on ? 0.5 : 1, breakInside: 'avoid' as const }}>
                                  <td style={{ padding: '8px 12px' }}><span style={{ width: 20, height: 20, borderRadius: 5, border: on ? 'none' : '2px solid var(--border2)', background: on ? 'var(--dispatched)' : 'transparent', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 800, boxSizing: 'border-box' as const }}>{on ? '✓' : ''}</span></td>
                                  <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontWeight: 800, fontSize: 15 }}>{r.seq}</td>
                                  <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 12, overflow: 'hidden' as const, textOverflow: 'ellipsis' as const }}>{r.sku || '—'}</td>
                                  <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)', overflow: 'hidden' as const, textOverflow: 'ellipsis' as const }}>{r.awb || '—'}</td>
                                  <td style={{ padding: '8px 12px' }}><span style={{ fontSize: 11, fontWeight: 700, fontFamily: 'var(--font-mono)', padding: '2px 8px', borderRadius: 5, background: b.bg, color: b.fg, whiteSpace: 'nowrap' as const }}>{b.txt}</span></td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )
      })(), document.body)}

      {/* Logout confirmation */}
      {showLogoutConfirm && (
        <div onClick={() => setShowLogoutConfirm(false)} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, border: '1px solid var(--border)', padding: 24, maxWidth: 360, width: '100%', boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <LogOut size={18} style={{ color: 'var(--text2)' }} />
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Sign out?</h3>
            </div>
            <p style={{ margin: '0 0 20px', fontSize: 13, color: 'var(--text2)', lineHeight: 1.5 }}>You&apos;ll be returned to the login screen. Any unsaved scan in progress won&apos;t be affected, but you&apos;ll need to sign back in to continue.</p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowLogoutConfirm(false)} style={{ padding: '8px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text2)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={handleSignOut} style={{ padding: '8px 16px', borderRadius: 7, border: 'none', background: 'var(--critical)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Sign out</button>
            </div>
          </div>
        </div>
      )}

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div style={{ position: 'fixed' as const, bottom: 20, right: 20, zIndex: 1000, display: 'flex', flexDirection: 'column' as const, gap: 8, maxWidth: 380 }}>
          {toasts.map(t => (
            <div key={t.id} style={{
              background: 'var(--surface)', border: `1px solid ${t.kind === 'error' ? '#fecaca' : t.kind === 'success' ? '#bbf7d0' : 'var(--border)'}`,
              borderLeft: `3px solid ${t.kind === 'error' ? 'var(--critical)' : t.kind === 'success' ? 'var(--dispatched)' : 'var(--accent)'}`,
              borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--text)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.12)', display: 'flex', alignItems: 'flex-start', gap: 8,
            }}>
              <span style={{ flex: 1 }}>{t.msg}</span>
              <button onClick={() => setToasts(prev => prev.filter(x => x.id !== t.id))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0, lineHeight: 1 }}><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      </div>
    </div>
    </DeviceGate>
  )
}

// ── Order Row ──
function OrderRow({ order, selected, updating, onSelect, onDecision, onSchedule, onPriority, onPrivate, onCancel, onHistory, onManualDispatch, onSaveCourier, editingAwbId, editingAwbValue, onEditAwb, onSaveAwb, onCancelAwb, editingLrId, editingLrValue, onEditLr, onSaveLr, onCancelLr, daysLeftDisplay, liveUrgencyTier, stockCount, neededCount }: {
  order: DBOrder; selected: boolean; updating: boolean
  daysLeftDisplay: number | null
  liveUrgencyTier: UrgencyTier | null
  stockCount?: number | null
  neededCount?: number | null
  onSelect: (id: string) => void
  onDecision: (id: string, d: PlanDecision) => void
  onSchedule: (id: string, date: string) => void
  onPriority: (id: string, current: boolean) => void
  onPrivate: (id: string, current: boolean) => void
  onCancel: (id: string) => void
  onHistory: (order: DBOrder) => void
  onManualDispatch: (order: DBOrder) => void
  onSaveCourier: (id: string, courier: Courier) => void
  editingAwbId: string | null
  editingAwbValue: string
  onEditAwb: (id: string, current: string) => void
  onSaveAwb: (id: string) => void
  onCancelAwb: () => void
  editingLrId: string | null
  editingLrValue: string
  onEditLr: (id: string, current: string) => void
  onSaveLr: (id: string) => void
  onCancelLr: () => void
}) {
  const [lrCopied, setLrCopied] = useState(false)
  const uc = {
    CRITICAL: { color: 'var(--critical)', bg: 'var(--critical-bg)', border: '#fecaca' },
    TODAY:    { color: 'var(--today)',    bg: 'var(--today-bg)',    border: '#fed7aa' },
    PLAN:     { color: 'var(--plan)',     bg: 'var(--plan-bg)',     border: '#fde68a' },
    HOLD:     { color: 'var(--hold)',     bg: 'var(--hold-bg)',     border: '#bfdbfe' },
  }[liveUrgencyTier as string] || { color: 'var(--text3)', bg: 'var(--bg2)', border: 'var(--border)' }

  const rowBg: Record<PlanDecision, string> = { scheduled: '#f0fdf4', hold: '#eff6ff', unfulfillable: '#fef2f2', undecided: 'transparent' }

  return (
    <tr style={{ borderBottom: '1px solid var(--border)', background: selected ? '#fefce8' : updating ? 'var(--accent-bg)' : rowBg[order.plan_decision], transition: 'background 0.1s' }}>
      <td style={{ padding: '8px 12px' }}>
        <input type="checkbox" checked={selected} onChange={() => onSelect(order.id)} style={{ cursor: 'pointer', width: 14, height: 14, accentColor: 'var(--accent)' }} />
      </td>
      <td style={{ padding: '8px 12px', width: 36 }}>
        <button onClick={() => onPriority(order.id, order.is_priority)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: order.is_priority ? 'var(--accent)' : 'var(--border2)' }}>
          <Star size={14} fill={order.is_priority ? 'var(--accent)' : 'none'} />
        </button>
      </td>
      <td style={{ padding: '8px 12px' }}>
        {order.is_replacement && !order.is_dispatched && <Badge variant="today">Replacement</Badge>}
        {liveUrgencyTier ? <Badge variant={tierVariant(liveUrgencyTier)}>{liveUrgencyTier}</Badge> : <span style={{ color: 'var(--text3)', fontSize: 11 }}>—</span>}
        {order.dispatch_method === 'private' && <span title="Private transport" style={{ marginLeft: 4, display: 'inline-flex', alignItems: 'center', fontSize: 10, fontWeight: 800, padding: '2px 7px', borderRadius: 999, background: '#efe7f6', color: '#6b3fa0' }}>● Private</span>}
      </td>
      <td style={{ padding: '8px 12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2 }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)' }}>{order.order_id.length > 20 ? order.order_id.slice(0, 20) + '…' : order.order_id}</span>
          {order.plan_decision === 'undecided' && (() => {
            const ageDays = Math.floor((Date.now() - new Date(order.created_at).getTime()) / 86400000)
            if (ageDays < 1) return null
            return (
              <span style={{
                fontSize: 9, fontFamily: 'var(--font-mono)', fontWeight: 600,
                color: ageDays >= 3 ? '#dc2626' : ageDays >= 2 ? '#d97706' : 'var(--text3)',
                background: ageDays >= 3 ? '#fef2f2' : ageDays >= 2 ? '#fffbeb' : 'var(--bg2)',
                padding: '1px 5px', borderRadius: 3, alignSelf: 'flex-start',
              }}>
                {ageDays}d undecided
              </span>
            )
          })()}
        </div>
      </td>
      <td style={{ padding: '8px 12px', maxWidth: 160 }}><span style={{ fontSize: 13, color: 'var(--text)', whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', maxWidth: 150 }}>{order.customer_name}</span></td>
      <td style={{ padding: '8px 12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 3 }}>
          <span style={{ alignSelf: 'flex-start' as const }}><Badge variant="sku">{order.barcode_sku || order.sku}</Badge></span>
          {order.barcode_sku && stockCount !== null && stockCount !== undefined && (() => {
            const need = neededCount ?? 0
            const diff = stockCount - need
            const short = diff < 0
            return (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-mono)', fontSize: 11, whiteSpace: 'nowrap' as const }}>
                <span style={{ color: stockCount > 0 ? 'var(--ink-2)' : 'var(--red)', fontWeight: 600 }}>{stockCount} stock</span>
                <span style={{ color: 'var(--ink-3)' }}>· {need} needed</span>
                <Badge variant={short ? 'short' : 'surplus'}>{short ? `short ${Math.abs(diff)}` : `+${diff}`}</Badge>
              </span>
            )
          })()}
        </div>
      </td>
      <td style={{ padding: '8px 12px' }}>
        <div style={{ position: 'relative' as const, display: 'inline-flex' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'var(--panel-2)', border: '1px solid var(--line)', borderRadius: 6, padding: '3px 8px', pointerEvents: 'none' as const }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: order.courier === 'Bluedart' ? '#2563eb' : '#7c3aed', flexShrink: 0 }} />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', fontWeight: 600, color: 'var(--ink-2)' }}>{order.courier === 'Bluedart' ? 'BD' : 'DL'}</span>
            <ChevronDown size={11} style={{ color: 'var(--ink-3)' }} />
          </div>
          <select
            value={order.courier}
            onChange={e => onSaveCourier(order.id, e.target.value as Courier)}
            style={{ position: 'absolute' as const, inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', border: 'none' }}
          >
            <option value="Bluedart">BD</option>
            <option value="Delhivery">DL</option>
          </select>
        </div>
      </td>
      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' as const }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text)' }}>{order.pincode}</span>
        {order.city && <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 6 }}>{order.city}</span>}
      </td>
      <td style={{ padding: '8px 12px' }}>{order.oda === 'ODA' && <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--today)', background: 'var(--today-bg)', padding: '1px 5px', borderRadius: 3, border: '1px solid #fed7aa' }}>ODA</span>}</td>
      <td style={{ padding: '6px 12px' }}>
        {editingAwbId === order.id ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              autoFocus
              value={editingAwbValue}
              onChange={e => onEditAwb(order.id, e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') onSaveAwb(order.id); if (e.key === 'Escape') onCancelAwb() }}
              style={{ width: 130, padding: '3px 7px', borderRadius: 5, border: '1px solid var(--accent)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11, fontFamily: 'var(--font-mono)', outline: 'none' }}
            />
            <button onClick={() => onSaveAwb(order.id)} style={{ background: 'var(--dispatched)', border: 'none', borderRadius: 4, cursor: 'pointer', color: '#fff', fontSize: 10, padding: '3px 7px', fontWeight: 600 }}>✓</button>
            <button onClick={onCancelAwb} style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '3px 6px' }}>✕</button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {order.tracking_number
              ? <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--dispatched)', background: 'var(--dispatched-bg)', padding: '2px 6px', borderRadius: 4, border: '1px solid #bbf7d0' }}>{order.tracking_number}</span>
              : <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>—</span>
            }
            <button
              onClick={() => onEditAwb(order.id, order.tracking_number || '')}
              title="Edit tracking number"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2, opacity: 0.5, display: 'flex', alignItems: 'center' }}
              onMouseEnter={e => e.currentTarget.style.opacity = '1'}
              onMouseLeave={e => e.currentTarget.style.opacity = '0.5'}
            >
              <Pencil size={10} />
            </button>
          </div>
        )}
      </td>
      {/* LR / LTL — click to copy, pencil to edit */}
      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' as const }}>
        {editingLrId === order.id ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              autoFocus
              value={editingLrValue}
              onChange={e => onEditLr(order.id, e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') onSaveLr(order.id); if (e.key === 'Escape') onCancelLr() }}
              style={{ width: 110, padding: '3px 7px', borderRadius: 5, border: '1px solid var(--accent)', background: 'var(--bg)', color: 'var(--text)', fontSize: 11, fontFamily: 'var(--font-mono)', outline: 'none' }}
            />
            <button onClick={() => onSaveLr(order.id)} style={{ background: 'var(--dispatched)', border: 'none', borderRadius: 4, cursor: 'pointer', color: '#fff', fontSize: 10, padding: '3px 7px', fontWeight: 600 }}>✓</button>
            <button onClick={onCancelLr} style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', color: 'var(--text3)', fontSize: 10, padding: '3px 6px' }}>✕</button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {order.lr_number
              ? <span
                  onClick={() => { navigator.clipboard?.writeText(order.lr_number || ''); setLrCopied(true); setTimeout(() => setLrCopied(false), 1200) }}
                  title={lrCopied ? 'Copied' : 'Click to copy LR'}
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text2)', background: 'var(--bg2)', padding: '2px 6px', borderRadius: 4, cursor: 'pointer', border: lrCopied ? '1px solid var(--dispatched)' : '1px solid var(--border)' }}
                >{lrCopied ? '✓ copied' : order.lr_number}</span>
              : <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text3)' }}>—</span>
            }
            <button
              onClick={() => onEditLr(order.id, order.lr_number || '')}
              title="Edit LR number"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2, opacity: 0.5, display: 'flex', alignItems: 'center' }}
              onMouseEnter={e => e.currentTarget.style.opacity = '1'}
              onMouseLeave={e => e.currentTarget.style.opacity = '0.5'}
            >
              <Pencil size={10} />
            </button>
          </div>
        )}
      </td>
      <td style={{ padding: '8px 12px', textAlign: 'center' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text3)' }}>{order.transit_days}d</span></td>
      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text2)' }}>{order.promise_date ? new Date(order.promise_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}</span></td>
      <td style={{ padding: '8px 12px', whiteSpace: 'nowrap' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: order.dispatch_by_date ? 'var(--today)' : 'var(--text3)' }}>{order.dispatch_by_date ? new Date(order.dispatch_by_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—'}</span></td>
      <td style={{ padding: '8px 12px', textAlign: 'center' as const }}><span style={{ fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 600, color: uc.color }}>{daysLeftDisplay !== null ? daysLeftDisplay : '—'}</span></td>
      <td style={{ padding: '6px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap' as const }}>
          {/* Manual dispatch button */}
          <button onClick={() => onManualDispatch(order)} style={{
            padding: '4px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer',
            fontFamily: 'var(--font-sans)', fontWeight: 600,
            background: 'var(--dispatched-bg)',
            border: '1px solid #bbf7d0',
            color: 'var(--dispatched)',
            whiteSpace: 'nowrap' as const,
            display: 'flex', alignItems: 'center', gap: 3,
          }}>
            <CheckCircle size={11} /> Dispatch
          </button>
          {/* Date picker — sets scheduled */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="date"
              value={order.scheduled_date || ''}
              onChange={e => onSchedule(order.id, e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: 5, fontSize: 11,
                border: `1px solid ${order.plan_decision === 'scheduled' ? '#bbf7d0' : 'var(--border)'}`,
                background: order.plan_decision === 'scheduled' ? 'var(--dispatched-bg)' : 'var(--surface)',
                color: order.plan_decision === 'scheduled' ? 'var(--dispatched)' : 'var(--text3)',
                cursor: 'pointer', fontFamily: 'var(--font-mono)',
                width: 130,
              }}
            />
            {order.plan_decision === 'scheduled' && order.scheduled_date && (
              <button
                onClick={() => onSchedule(order.id, '')}
                title="Clear date"
                style={{ flexShrink: 0, width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', color: 'var(--text3)', fontSize: 11, lineHeight: 1 }}
              >✕</button>
            )}
          </div>
          {/* Hold */}
          <button onClick={() => onDecision(order.id, 'hold')} style={{
            padding: '4px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer',
            fontFamily: 'var(--font-sans)', fontWeight: 500,
            background: order.plan_decision === 'hold' ? 'var(--hold-bg)' : 'var(--surface)',
            border: `1px solid ${order.plan_decision === 'hold' ? '#bfdbfe' : 'var(--border)'}`,
            color: order.plan_decision === 'hold' ? 'var(--hold)' : 'var(--text3)',
            whiteSpace: 'nowrap' as const,
          }}>Hold</button>
          {/* Unfulfillable */}
          <button onClick={() => onDecision(order.id, 'unfulfillable')} style={{
            padding: '4px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer',
            fontFamily: 'var(--font-sans)', fontWeight: 500,
            background: order.plan_decision === 'unfulfillable' ? 'var(--critical-bg)' : 'var(--surface)',
            border: `1px solid ${order.plan_decision === 'unfulfillable' ? '#fecaca' : 'var(--border)'}`,
            color: order.plan_decision === 'unfulfillable' ? 'var(--critical)' : 'var(--text3)',
            whiteSpace: 'nowrap' as const,
          }}>Unfulfil.</button>
          {/* Private transport route (orthogonal to scheduling) */}
          <button onClick={() => onPrivate(order.id, order.dispatch_method === 'private')} title="Route to Private transport — dispatch it in the Private tab" style={{
            padding: '4px 8px', borderRadius: 5, fontSize: 11, cursor: 'pointer',
            fontFamily: 'var(--font-sans)', fontWeight: 600,
            background: order.dispatch_method === 'private' ? '#efe7f6' : 'var(--surface)',
            border: `1px solid ${order.dispatch_method === 'private' ? '#d6c3ee' : 'var(--border)'}`,
            color: order.dispatch_method === 'private' ? '#6b3fa0' : 'var(--text3)',
            whiteSpace: 'nowrap' as const,
          }}>Private</button>
        </div>
      </td>
      <td style={{ padding: '8px 12px' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          <button onClick={() => onCancel(order.id)} title="Cancel order" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2, display: 'flex', alignItems: 'center', borderRadius: 4, transition: 'color 0.15s' }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--critical)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--text3)'}
          >
            <Ban size={13} />
          </button>
          <button onClick={() => onHistory(order)} title="View history" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2, display: 'flex', alignItems: 'center', borderRadius: 4, transition: 'color 0.15s' }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--accent)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--text3)'}
          >
            <History size={13} />
          </button>
        </div>
      </td>
    </tr>
  )
}
