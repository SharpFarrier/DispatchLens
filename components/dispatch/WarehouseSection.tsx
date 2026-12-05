'use client'
import { useState } from 'react'
import { Package, ScanLine, PackagePlus, RotateCcw, FileSearch, Boxes, Paintbrush, Hand, Layers, Warehouse, Tag, Activity, MapPin, ListChecks, Grid3x3, Link2, History, ClipboardList } from 'lucide-react'
import InventoryTab from './InventoryTab'
import UnitsTab from './UnitsTab'
import ScanToStockTab from './ScanToStockTab'
import ColumnStockInTab from './ColumnStockInTab'
import ColumnPickTab from './ColumnPickTab'
import ColumnsManageTab from './ColumnsManageTab'
import FbaTab from './FbaTab'
import RtoTab from './RtoTab'
import RtoTreatmentTab from './RtoTreatmentTab'
import GenerateTab from './GenerateTab'
import StockTab from './StockTab'
import CoatingTab from './CoatingTab'
import CoatingOrdersTab from './CoatingOrdersTab'
import PicksTab from './PicksTab'
import InventoryProdTab from './InventoryProdTab'
import BarcodesTab from './BarcodesTab'
import LifecycleTab from './LifecycleTab'
import ProductMasterTab from './ProductMasterTab'
import PackMapTab from './PackMapTab'
import BatchesTab from './BatchesTab'

import { UserAccess } from '@/types'

type TopTab = 'stock' | 'coating' | 'coating-orders' | 'picking' | 'inventory' | 'barcodes' | 'products' | 'packing'
type PackingTab = 'generate' | 'packmap' | 'batches' | 'scan' | 'colstockin' | 'colpick' | 'columns' | 'fba' | 'inventory' | 'lifecycle' | 'rto' | 'treatment' | 'units'

const TOP_TABS: { key: TopTab; label: string; icon: React.ReactNode; perm: keyof UserAccess | 'packing' }[] = [
  { key: 'stock',   label: 'Stock',   icon: <Boxes size={14} />, perm: 'can_wh_stock' },
  { key: 'coating', label: 'Coating', icon: <Paintbrush size={14} />, perm: 'can_wh_coating' },
  { key: 'coating-orders', label: 'Coating Orders', icon: <ClipboardList size={14} />, perm: 'can_wh_coating_orders' },
  { key: 'picking', label: 'Pack Schedule', icon: <ListChecks size={14} />, perm: 'can_wh_picking' },
  { key: 'inventory', label: 'Inventory', icon: <Warehouse size={14} />, perm: 'can_wh_inventory' },
  { key: 'barcodes', label: 'Barcodes', icon: <Tag size={14} />, perm: 'can_wh_barcodes' },
  { key: 'products', label: 'Products', icon: <Package size={14} />, perm: 'can_wh_inventory' },
  { key: 'packing', label: 'Packing', icon: <Layers size={14} />, perm: 'packing' },
]

const PACKING_TABS: { key: PackingTab; label: string; icon: React.ReactNode; perm: keyof UserAccess }[] = [
  { key: 'generate',  label: 'Generate',      icon: <PackagePlus size={14} />, perm: 'can_wh_pack_generate' },
  { key: 'packmap',   label: 'Pack & Map',    icon: <Link2 size={14} />, perm: 'can_wh_pack_map' },
  { key: 'batches',   label: 'Batches',       icon: <History size={14} />, perm: 'can_users' },
  { key: 'scan',      label: 'Scan to Stock', icon: <ScanLine size={14} />, perm: 'can_wh_pack_scan' },
  { key: 'colstockin', label: 'Stock-in (cols)', icon: <MapPin size={14} />, perm: 'can_wh_pack_stockin' },
  { key: 'colpick',   label: 'Pick',          icon: <ListChecks size={14} />, perm: 'can_wh_pack_pick' },
  { key: 'columns',   label: 'Columns',       icon: <Grid3x3 size={14} />, perm: 'can_wh_pack_columns' },
  { key: 'fba',       label: 'FBA',           icon: <Boxes size={14} />, perm: 'can_wh_pack_fba' },
  { key: 'inventory', label: 'Inventory',     icon: <Package size={14} />, perm: 'can_wh_pack_inventory' },
  { key: 'lifecycle', label: 'Lifecycle',     icon: <Activity size={14} />, perm: 'can_wh_pack_lifecycle' },
  { key: 'rto',       label: 'RTO',           icon: <RotateCcw size={14} />, perm: 'can_wh_pack_rto' },
  { key: 'treatment', label: 'RTO Treatment', icon: <RotateCcw size={14} />, perm: 'can_wh_pack_treatment' },
  { key: 'units',     label: 'Units',         icon: <FileSearch size={14} />, perm: 'can_wh_pack_units' },
]

function tabBtn(active: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 6,
    flex: '0 0 auto', whiteSpace: 'nowrap',
    padding: '8px 16px', border: 'none', cursor: 'pointer', background: 'transparent',
    color: active ? 'var(--accent)' : 'var(--text2)',
    fontFamily: 'var(--font-sans)', fontWeight: active ? 600 : 400, fontSize: 14,
    borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
    marginBottom: -1, transition: 'all 0.15s',
  }
}

export default function WarehouseSection({ userId, access, isOwner = false, userEmail, topTab: topTabProp, onTopTabChange }: { userId: string; access: UserAccess; isOwner?: boolean; userEmail?: string; topTab?: TopTab; onTopTabChange?: (t: TopTab) => void }) {
  // Only show sub-tabs the user is permitted to see.
  const packingTabs = PACKING_TABS.filter(t => access[t.perm])
  const topTabs = TOP_TABS.filter(t => t.perm === 'packing' ? packingTabs.length > 0 : access[t.perm as keyof UserAccess])

  const [internalTopTab, setInternalTopTab] = useState<TopTab>(topTabs[0]?.key ?? 'stock')
  const controlledTop = onTopTabChange !== undefined
  const rawTop = controlledTop ? topTabProp : internalTopTab
  const topTab: TopTab = (rawTop && topTabs.some(t => t.key === rawTop)) ? rawTop : (topTabs[0]?.key ?? 'stock')
  const setTopTab = (k: TopTab) => { if (controlledTop) onTopTabChange!(k); else setInternalTopTab(k) }
  // Another tab (e.g. Returns) can ask to open a specific packing sub-tab once.
  const [packingTab, setPackingTab] = useState<PackingTab>(() => {
    try {
      const want = typeof window !== 'undefined' ? sessionStorage.getItem('dl_packing_tab') : null
      if (want) { sessionStorage.removeItem('dl_packing_tab'); if (packingTabs.some(t => t.key === want)) return want as PackingTab }
    } catch { /* ignore */ }
    return packingTabs[0]?.key ?? 'generate'
  })

  if (topTabs.length === 0) {
    return <div style={{ padding: 48, textAlign: 'center', color: 'var(--text3)' }}>You don&apos;t have access to any warehouse sections.</div>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top-level tabs — shown only when NOT driven by the sidebar */}
      {!controlledTop && (
        <div className="no-scrollbar" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)', overflowX: 'auto', flexWrap: 'nowrap' as const }}>
          {topTabs.map(({ key, label, icon }) => (
            <button key={key} onClick={() => setTopTab(key)} style={tabBtn(topTab === key)}>
              {icon}{label}
            </button>
          ))}
        </div>
      )}

      {topTab === 'stock' && <StockTab userId={userId} />}
      {topTab === 'coating' && <CoatingTab userId={userId} />}
      {topTab === 'coating-orders' && <CoatingOrdersTab userId={userId} />}
      {topTab === 'picking' && <PicksTab userId={userId} />}
      {topTab === 'inventory' && <InventoryProdTab />}
      {topTab === 'barcodes' && <BarcodesTab />}
      {topTab === 'products' && <ProductMasterTab />}

      {topTab === 'packing' && packingTabs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Inner row (only permitted ones) */}
          <div className="no-scrollbar" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)', overflowX: 'auto', flexWrap: 'nowrap' as const }}>
            {packingTabs.map(({ key, label, icon }) => (
              <button key={key} onClick={() => setPackingTab(key)} style={tabBtn(packingTab === key)}>
                {icon}{label}
              </button>
            ))}
          </div>

          {packingTab === 'generate' && <GenerateTab userId={userId} />}
          {packingTab === 'packmap' && <PackMapTab userId={userId} userEmail={userEmail} />}
          {packingTab === 'batches' && <BatchesTab />}
          {packingTab === 'scan' && <ScanToStockTab />}
          {packingTab === 'colstockin' && <ColumnStockInTab userEmail={userEmail} />}
          {packingTab === 'colpick' && <ColumnPickTab userEmail={userEmail} />}
          {packingTab === 'columns' && <ColumnsManageTab userEmail={userEmail} canManage={isOwner || !!access.can_wh_manage_columns} />}
          {packingTab === 'fba' && <FbaTab />}
          {packingTab === 'inventory' && <InventoryTab />}
          {packingTab === 'lifecycle' && <LifecycleTab userId={userId} isOwner={isOwner} />}
          {packingTab === 'rto' && <RtoTab />}
          {packingTab === 'treatment' && <RtoTreatmentTab />}
          {packingTab === 'units' && <UnitsTab />}
        </div>
      )}
    </div>
  )
}
