import { Download, Globe, LayoutGrid, Library, MessagesSquare, Settings as SettingsIcon, type LucideIcon } from 'lucide-react'
import { NAV_ITEMS, type NavItem, type Settings } from '@shared/types'

export const NAV: Record<NavItem, { path: string; label: string; icon: LucideIcon }> = {
  store: { path: '/', label: 'Store', icon: LayoutGrid },
  library: { path: '/library', label: 'Library', icon: Library },
  forums: { path: '/forums', label: 'Forum search', icon: MessagesSquare },
  downloads: { path: '/downloads', label: 'Downloads', icon: Download },
  browser: { path: '/browser', label: 'Browser', icon: Globe },
  settings: { path: '/settings', label: 'Settings', icon: SettingsIcon }
}

/** Every sidebar item in the user's order. Items the saved order lacks go back to their default place. */
export function navOrder(settings: Settings): NavItem[] {
  const saved = (Array.isArray(settings.navOrder) ? settings.navOrder : []).filter((item) => NAV_ITEMS.includes(item))
  const order = [...new Set(saved)]
  NAV_ITEMS.forEach((item, index) => {
    if (order.includes(item)) return
    // Insert after the nearest item that comes before it by default.
    const before = NAV_ITEMS.slice(0, index).findLast((prev) => order.includes(prev))
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, item)
  })
  return order
}

export function navHidden(settings: Settings, item: NavItem): boolean {
  return item !== 'settings' && Array.isArray(settings.navHidden) && settings.navHidden.includes(item)
}
