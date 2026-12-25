import { DoubleLeftOutlined, DoubleRightOutlined } from '@ant-design/icons'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

/** 设计器左右两栏：左侧商品库、右侧属性栏。 */
export type SidePanel = 'library' | 'inspector'
type CollapsedPanels = Readonly<Record<SidePanel, boolean>>

/** 收起状态只记在这台浏览器里，不跟账号走。 */
const STORAGE_KEY = 'hbweb.planogram.designer.collapsedPanels'

function readCollapsed(): CollapsedPanels {
  // 浏览器禁用存储、或内容被改坏时会抛错：当作没记过，两栏照常展开
  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<CollapsedPanels> | null
    return { library: stored?.library === true, inspector: stored?.inspector === true }
  } catch {
    return { library: false, inspector: false }
  }
}

/** 左右栏的收起状态；toggle 之后焦点落到对应的展开 / 收起按钮上，键盘操作不会断在消失的按钮上。 */
export function useCollapsedPanels(): { collapsed: CollapsedPanels; toggle: (panel: SidePanel) => void } {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const toggle = useCallback((panel: SidePanel) => {
    const next = { ...collapsed, [panel]: !collapsed[panel] }
    setCollapsed(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // 存不进去只影响下次打开时的默认状态
    }
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-planogram-panel="${panel}-${next[panel] ? 'expand' : 'collapse'}"]`)?.focus({ preventScroll: true })
    })
  }, [collapsed])
  return { collapsed, toggle }
}

/** 面板标题行右端的收起按钮。 */
export function CollapseButton({ panel, onToggle }: { panel: SidePanel; onToggle: (panel: SidePanel) => void }) {
  const { t } = useTranslation()
  const label = t(`planogram.designer.panels.collapse.${panel}`)
  return (
    <button type="button" className="planogram-designer-collapse" data-planogram-panel={`${panel}-collapse`} aria-label={label} title={label} onClick={() => onToggle(panel)}>
      {panel === 'library' ? <DoubleLeftOutlined aria-hidden="true" /> : <DoubleRightOutlined aria-hidden="true" />}
    </button>
  )
}

/** 面板收起后留下的窄条，整条都能点开。 */
export function CollapsedRail({ panel, onToggle }: { panel: SidePanel; onToggle: (panel: SidePanel) => void }) {
  const { t } = useTranslation()
  const label = t(`planogram.designer.panels.expand.${panel}`)
  return (
    <button type="button" className="planogram-designer-rail" data-planogram-panel={`${panel}-expand`} aria-label={label} title={label} onClick={() => onToggle(panel)}>
      {panel === 'library' ? <DoubleRightOutlined aria-hidden="true" /> : <DoubleLeftOutlined aria-hidden="true" />}
      <span aria-hidden="true">{t(`planogram.designer.panels.name.${panel}`)}</span>
    </button>
  )
}
