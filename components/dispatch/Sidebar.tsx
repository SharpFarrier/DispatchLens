'use client'
import { useState, useEffect } from 'react'
import { LogOut, LayoutGrid, Warehouse as WarehouseIcon, Settings as SettingsIcon, ChevronDown, ChevronRight, LayoutDashboard, Archive, Factory, PackageCheck, Truck, Undo2, BarChart3 } from 'lucide-react'

export interface NavItem { key: string; label: string; count?: number; hot?: boolean; section: 'orders' | 'make' | 'pack' | 'warehouse' | 'store' | 'dispatch' | 'returns' | 'money' | 'settings'; show: boolean }

const SECTIONS: { key: NavItem['section']; label: string; icon: React.ReactNode }[] = [
  { key: 'orders', label: 'Orders', icon: <LayoutGrid size={18} /> },
  { key: 'make', label: 'Make', icon: <Factory size={18} /> },
  { key: 'pack', label: 'Pack', icon: <PackageCheck size={18} /> },
  { key: 'warehouse', label: 'Warehouse', icon: <WarehouseIcon size={18} /> },
  { key: 'store', label: 'Store', icon: <Archive size={18} /> },
  { key: 'dispatch', label: 'Dispatch', icon: <Truck size={18} /> },
  { key: 'returns', label: 'Returns', icon: <Undo2 size={18} /> },
  { key: 'money', label: 'Money & reports', icon: <BarChart3 size={18} /> },
  { key: 'settings', label: 'Settings', icon: <SettingsIcon size={18} /> },
]

export default function Sidebar({ items, tab, setTab, username, onSignOut }: {
  items: NavItem[]; tab: string; setTab: (k: string) => void; username: string; onSignOut: () => void
}) {
  const visible = items.filter(i => i.show)
  const bySection = (s: NavItem['section']) => visible.filter(i => i.section === s)
  const sectionOf = (k: string): NavItem['section'] => visible.find(i => i.key === k)?.section ?? 'orders'

  // Accordion: one section open at a time; default = the section holding the current tab.
  const [openSection, setOpenSection] = useState<NavItem['section']>(sectionOf(tab))
  // If the tab changes to one in a different section (e.g. via mobile / search), open that section.
  useEffect(() => { setOpenSection(sectionOf(tab)) /* eslint-disable-next-line */ }, [tab])

  const [mobileSection, setMobileSection] = useState<NavItem['section']>(sectionOf(tab))

  const itemBtn = (i: NavItem) => {
    const active = tab === i.key
    const reviewRed = (i.key === 'review' || !!i.hot) && (i.count ?? 0) > 0
    return (
      <button key={i.key} onClick={() => setTab(i.key)} style={{
        display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left' as const,
        padding: '7px 12px 7px 34px', borderRadius: 8, border: 'none', cursor: 'pointer',
        background: active ? 'var(--accent-solid)' : 'transparent',
        color: active ? '#fff' : 'var(--sidebar-muted)',
        fontSize: 13, fontWeight: active ? 600 : 500, fontFamily: 'var(--font-sans)',
        transition: 'background 0.12s, color 0.12s',
      }}
        onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--sidebar-hover)' }}
        onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}>
        <span style={{ flex: 1, whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' }}>{i.label}</span>
        {i.count != null && i.count > 0 && (
          <span style={{ fontSize: 11, fontWeight: 600, fontFamily: 'var(--font-mono)', padding: '0 6px', borderRadius: 10, minWidth: 18, textAlign: 'center' as const,
            background: reviewRed ? 'var(--red)' : (active ? 'rgba(255,255,255,0.2)' : 'var(--sidebar-hover)'),
            color: reviewRed ? '#fff' : (active ? '#fff' : 'var(--sidebar-muted)') }}>{i.count}</span>
        )}
      </button>
    )
  }

  // Owner Overview is a standalone top item (desktop), not inside the Orders accordion.
  const overviewItem = visible.find(i => i.key === 'overview')

  const sectionHeader = (sec: typeof SECTIONS[number]) => {
    const list = bySection(sec.key).filter(i => !(sec.key === 'orders' && i.key === 'overview'))
    if (list.length === 0) return null
    const isOpen = openSection === sec.key
    const hasActive = list.some(i => i.key === tab)
    return (
      <div key={sec.key}>
        <button onClick={() => setOpenSection(isOpen ? ('' as NavItem['section']) : sec.key)} style={{
          display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left' as const,
          padding: '9px 12px', borderRadius: 8, border: 'none', cursor: 'pointer',
          background: 'transparent', color: hasActive && !isOpen ? '#fff' : 'var(--sidebar-muted)',
          fontSize: 13.5, fontWeight: 600, fontFamily: 'var(--font-sans)',
        }}
          onMouseEnter={e => { e.currentTarget.style.background = 'var(--sidebar-hover)' }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
          <span style={{ display: 'flex', color: hasActive ? 'var(--accent)' : 'var(--sidebar-muted)' }}>{sec.icon}</span>
          <span style={{ flex: 1 }}>{sec.label}</span>
          {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        {isOpen && <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 2, marginTop: 2, marginBottom: 4 }}>{list.map(itemBtn)}</div>}
      </div>
    )
  }

  return (
    <>
      {/* ── Desktop rail (accordion) ── */}
      <aside className="dl-sidebar" style={{
        width: 210, flexShrink: 0, background: 'var(--sidebar)', borderRight: '1px solid var(--sidebar-border)',
        display: 'flex', flexDirection: 'column' as const, height: '100vh', position: 'sticky' as const, top: 0,
        padding: '14px 12px', gap: 4,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '2px 8px 12px', marginBottom: 4 }}>
          <div style={{ width: 28, height: 28, borderRadius: 8, background: 'var(--accent-solid)', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: 14, fontFamily: 'var(--font-mono)' }}>D</div>
          <span style={{ fontSize: 15, fontWeight: 600, color: '#fff' }}>DispatchLens</span>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' as const, display: 'flex', flexDirection: 'column' as const, gap: 2 }} className="no-scrollbar">
          {overviewItem && (
            <button onClick={() => setTab('overview')} style={{
              display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left' as const,
              padding: '9px 12px', borderRadius: 8, border: 'none', cursor: 'pointer',
              background: tab === 'overview' ? 'var(--accent-solid)' : 'transparent',
              color: tab === 'overview' ? '#fff' : 'var(--sidebar-muted)',
              fontSize: 13.5, fontWeight: 600, fontFamily: 'var(--font-sans)', marginBottom: 2,
            }}
              onMouseEnter={e => { if (tab !== 'overview') e.currentTarget.style.background = 'var(--sidebar-hover)' }}
              onMouseLeave={e => { if (tab !== 'overview') e.currentTarget.style.background = 'transparent' }}>
              <span style={{ display: 'flex', color: tab === 'overview' ? '#fff' : 'var(--accent)' }}><LayoutDashboard size={18} /></span>
              <span style={{ flex: 1 }}>{overviewItem.label}</span>
            </button>
          )}
          {sectionHeader(SECTIONS[0])}
          {sectionHeader(SECTIONS[1])}
          {sectionHeader(SECTIONS[2])}
          {sectionHeader(SECTIONS[3])}
          {sectionHeader(SECTIONS[4])}
          {sectionHeader(SECTIONS[5])}
          {sectionHeader(SECTIONS[6])}
          {sectionHeader(SECTIONS[7])}
        </div>

        {/* Settings + account pinned bottom */}
        <div style={{ borderTop: '1px solid var(--sidebar-border)', paddingTop: 8, marginTop: 6 }}>
          {sectionHeader(SECTIONS[8])}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px 2px' }}>
            <span style={{ flex: 1, fontSize: 12.5, color: 'var(--sidebar-muted)', whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis' }}>{username}</span>
            <button onClick={onSignOut} title="Sign out" style={{ background: 'none', border: '1px solid var(--sidebar-border)', borderRadius: 6, color: 'var(--sidebar-muted)', cursor: 'pointer', padding: '5px 7px', display: 'flex' }}><LogOut size={13} /></button>
          </div>
        </div>
      </aside>

      {/* ── Mobile: section bottom bar + sub-view strip (unchanged) ── */}
      <div className="dl-mobile-substrip" style={{ display: 'none', gap: 6, overflowX: 'auto' as const, padding: '8px 12px', background: 'var(--panel)', borderBottom: '1px solid var(--line)', position: 'sticky' as const, top: 0, zIndex: 40 }}>
        {bySection(mobileSection).map(i => {
          const active = tab === i.key
          return (
            <button key={i.key} onClick={() => setTab(i.key)} style={{ whiteSpace: 'nowrap' as const, padding: '7px 13px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 13.5, fontWeight: active ? 600 : 500,
              background: active ? 'var(--accent-solid)' : 'var(--panel-2)', color: active ? '#fff' : 'var(--ink-2)' }}>{i.label}</button>
          )
        })}
      </div>
      <nav className="dl-mobile-bottombar" style={{ display: 'none', position: 'fixed' as const, bottom: 0, left: 0, right: 0, zIndex: 60, background: 'var(--sidebar)', borderTop: '1px solid var(--sidebar-border)', padding: '6px 0', justifyContent: 'space-around' }}>
        {SECTIONS.filter(s => bySection(s.key).length > 0).map(s => {
          const active = mobileSection === s.key
          return (
            <button key={s.key} onClick={() => { setMobileSection(s.key); const first = bySection(s.key)[0]; if (first) setTab(first.key) }}
              style={{ display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 3, background: 'none', border: 'none', cursor: 'pointer', color: active ? '#fff' : 'var(--sidebar-muted)', fontSize: 10.5, fontWeight: 600, flex: 1 }}>
              {s.icon}{s.label}
            </button>
          )
        })}
      </nav>
    </>
  )
}
