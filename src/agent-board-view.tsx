/**
 * The sidebar's Agent card right after New Session, with selectable status tiles and inline
 * Session details, ordered by durable task completion times. A row opens its Session; its trailing "…"
 * button opens the sidebar row's actions (pin, rename, fork, archive, copy ID). The host's own row
 * menu is a slot only its Workspace browser may render, so these call the same host operations.
 *
 * The sidebar shell declares no seat between New Session and its panel rows, so the card renders
 * through a portal into a host element placed right after that (phone-hidden by dsh-remote-control)
 * button, and is placed again whenever the shell rebuilds the column. It shows on every frame: the
 * computer's own sidebar and the remote phone drawer alike. Rows carry a pick attribute, so
 * dsh-remote-control folds its phone drawer on the same tap that opens the Session.
 *
 * Moved here from dsh-remote-control: the harness marks and the unreleased group are this plugin's own data.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MenuItem, StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  AGENT_STATES, filterBoard, agentRows, completedRows, residentRows,
  type AgentRow, type AgentState, type HarnessMark,
} from './agent-board.js'

/**
 * The host's primitives, read from its module loader when the card renders. A static import would pull their CSS
 * modules into every Node test that bundles the client; the build keeps the package external.
 */
const ui = (): typeof import('@deepseek-ai/dsh-client-ui-primitives') => require('@deepseek-ai/dsh-client-ui-primitives')

/** Attribute on the card's host element in the sidebar column. */
export const AGENTS_ATTRIBUTE = 'data-hp-agents'
/** Attribute on each Session row; dsh-remote-control folds its phone drawer on a tap there. */
export const AGENTS_PICK_ATTRIBUTE = 'data-hp-agents-pick'

/** The card's copy, merged into this plugin's `harness` locale. */
export const agentsZh = {
  'agents.close': '关闭',
  'agents.title': 'Agent 运行',
  'agents.overlap': '文件范围重叠',
  'agents.wait': '已观察等待 {n} 分钟',
  'agents.details': '详情',
  'agents.search': '搜索项目、会话、Harness 或待审队友',
  'agents.review': '审阅 {name}',
  'agents.team': '子任务',
  'agents.cancelled': '已中断',
  'agents.failed': '失败',
  'agents.noTeam': '暂无子任务',
  'agents.teamError': '读取失败',
  'agents.pending': '待确认',
  'agents.running': '运行中',
  'agents.done': '已完成',
  'agents.unread': '未读',
  'agents.resident': '未释放',
  'agents.completionsLoading': '正在读取任务完成记录…',
  'agents.completionsError': '任务完成记录读取失败',
  'agents.completionsRetry': '重试',
  'agents.pending.approval': '等待审批',
  'agents.pending.plan-review': '计划待审',
  'agents.pending.question': '等待回答',
  'agents.empty.pending': '暂无待确认的 Agent',
  'agents.empty.running': '暂无运行中的 Agent',
  'agents.empty.done': '暂无已完成会话',
  'agents.empty.resident': '暂无未释放进程的会话',
  'agents.menu.more': '“{title}”的更多操作',
  'agents.menu.pin': '置顶会话',
  'agents.menu.unpin': '取消置顶',
  'agents.menu.rename': '重命名',
  'agents.menu.fork': '分叉会话',
  'agents.menu.archive': '归档会话',
  'agents.menu.copyId': '复制 Session ID',
  'agents.rename.title': '重命名会话',
  'agents.rename.field': '会话名称',
  'agents.rename.confirm': '重命名',
  'agents.archive.title': '停止并归档此会话？',
  'agents.archive.desc': '“{title}”仍有正在进行的工作。归档会先停止这些工作，被停止的工作不会自动继续。',
  'agents.archive.confirm': '停止并归档',
  'agents.dialog.cancel': '取消',
  'agents.toast.archived': '会话已归档',
  'agents.toast.forked': '已分叉会话',
  'agents.toast.copied': 'Session ID 已复制',
  'agents.toast.copyFailed': '复制失败，请重试',
  'agents.toast.failed': '操作失败，请重试',
  'agents.time.now': '刚刚',
  'agents.time.minutes': '{n} 分钟',
  'agents.time.hours': '{n} 小时',
  'agents.time.days': '{n} 天',
  'agents.time.months': '{n} 个月',
  'agents.time.years': '{n} 年',
}
export const agentsEn: Record<keyof typeof agentsZh, string> = {
  'agents.close': 'Close',
  'agents.title': 'Agents',
  'agents.overlap': 'Overlapping files',
  'agents.wait': 'Waiting for at least {n} min',
  'agents.details': 'Details',
  'agents.search': 'Project, session, Harness or reviewer',
  'agents.review': 'Review {name}',
  'agents.team': 'Subtasks',
  'agents.cancelled': 'Interrupted',
  'agents.failed': 'Failed',
  'agents.noTeam': 'No subtasks',
  'agents.teamError': 'Load failed',
  'agents.pending': 'Waiting',
  'agents.running': 'Running',
  'agents.done': 'Finished',
  'agents.unread': 'Unread',
  'agents.resident': 'Resident',
  'agents.completionsLoading': 'Loading task completion records…',
  'agents.completionsError': 'Could not load completion records',
  'agents.completionsRetry': 'Retry',
  'agents.pending.approval': 'Waiting for approval',
  'agents.pending.plan-review': 'Plan awaiting review',
  'agents.pending.question': 'Waiting for answer',
  'agents.empty.pending': 'No agents waiting',
  'agents.empty.running': 'No agents running',
  'agents.empty.done': 'No completed sessions',
  'agents.empty.resident': 'No idle sessions holding a process',
  'agents.menu.more': 'More actions for “{title}”',
  'agents.menu.pin': 'Pin session',
  'agents.menu.unpin': 'Unpin session',
  'agents.menu.rename': 'Rename',
  'agents.menu.fork': 'Fork session',
  'agents.menu.archive': 'Archive session',
  'agents.menu.copyId': 'Copy Session ID',
  'agents.rename.title': 'Rename session',
  'agents.rename.field': 'Session name',
  'agents.rename.confirm': 'Rename',
  'agents.archive.title': 'Stop and archive this session?',
  'agents.archive.desc': '“{title}” still has work in progress. Archiving stops it first; stopped work does not resume on its own.',
  'agents.archive.confirm': 'Stop and archive',
  'agents.dialog.cancel': 'Cancel',
  'agents.toast.archived': 'Session archived',
  'agents.toast.forked': 'Session forked',
  'agents.toast.copied': 'Session ID copied',
  'agents.toast.copyFailed': 'Copy failed, try again',
  'agents.toast.failed': 'Action failed, try again',
  'agents.time.now': 'now',
  'agents.time.minutes': '{n}min',
  'agents.time.hours': '{n}h',
  'agents.time.days': '{n}d',
  'agents.time.months': '{n}mo',
  'agents.time.years': '{n}y',
}
type AgentKey = keyof typeof agentsZh

/** New Session in the sidebar column: the card takes the seat right after it. */
const ANCHOR = '[class*="_sidebarCol"] :is([class*="_newSessionRow"], button[class*="_newSession"])'

/** Frames a reveal keeps trying while the host opens the Session and unfolds its project (about two seconds). */
const REVEAL_FRAMES = 120
/** Frames the shown row must stay still before a reveal ends (about half a second). */
const CALM_FRAMES = 30
/** The latest reveal; a newer one stops the older loop. */
let reveals = 0

/**
 * The visible project a hidden one is tucked under. dsh-git-sidebar shows a Worktree's project right after its main
 * checkout's (flex `order`) and hides it while that project is folded, so the nearest visible project before it in
 * display order is the one to unfold.
 */
function tuckedUnder(hidden: HTMLElement): HTMLElement | null {
  const section = hidden.closest('[role="tree"] > *')
  if (section?.parentElement == null) return null
  const order = (element: Element): number => Number(getComputedStyle(element).order) || 0
  const sections = [...section.parentElement.children]
    .map((element, index) => ({ element, index }))
    .sort((a, b) => order(a.element) - order(b.element) || a.index - b.index)
  for (let at = sections.findIndex(entry => entry.element === section) - 1; at >= 0; at--) {
    const found = sections[at].element.querySelector<HTMLElement>('[role="treeitem"][data-row-key^="workspace:"]')
    if (found !== null && found.getClientRects().length > 0) return found
  }
  return null
}

/** Whether `row` lies fully within `list`'s visible box, allowing a pixel of rounding. */
const inside = (row: Element, list: Element): boolean => {
  const box = list.getBoundingClientRect(), at = row.getBoundingClientRect()
  return at.top >= box.top - 1 && at.bottom <= box.bottom + 1
}

/**
 * Show an opened Session in the host's Workspace browser, or toggle its project on a repeated card pick.
 * Opening a Session unfolds its project only while the
 * user never toggled it, and the browser's own reveal (search results) is private, so this drives the rows it
 * renders: a project header `[role="treeitem"][data-row-key="workspace:<id>"]` toggles on click and carries
 * `aria-expanded`; a Session row is `[data-row-key="session:<id>"]` inside the list scroller `[data-sidebar-list-area]`. Headers are clicked only while folded, once
 * each, so a click always unfolds. In the tree view a folded ancestor project hides the header, so the nearest
 * rendered ancestor is unfolded first; a project rendered but hidden (dsh-git-sidebar tucks Worktrees under their main
 * checkout) unfolds the project it is tucked under first. Without the browser (flat list, rail, another host build) it only scrolls
 * whatever is found, or does nothing.
 */
export function revealInSidebar(sessionId: string, items: readonly { workspaceId: string; path: string; sessionIds: readonly string[] }[], toggle = false): void {
  const owner = items.find(item => item.sessionIds.includes(sessionId))
  const folder = (path: string): string => path.replace(/\/+$/, '')
  // Nearest first, like the host's owningParentFolder: registered projects whose directory contains the owner's.
  const ancestors = owner === undefined ? [] : items
    .filter(item => folder(owner.path).startsWith(`${folder(item.path)}/`))
    .sort((a, b) => b.path.length - a.path.length)
  const header = (key: string): HTMLElement | null =>
    document.querySelector(`[role="treeitem"][data-row-key="workspace:${CSS.escape(key)}"]`)
  const clicked = new Set<string>()
  const token = ++reveals
  const own = header(owner?.workspaceId ?? '')
  if (toggle && own?.getAttribute('aria-expanded') === 'true' && own.getClientRects().length > 0) {
    own.click()
    return
  }
  let settled: number | undefined
  let calm = 0
  const step = (left: number): void => {
    if (token !== reveals) return
    const own = header(owner?.workspaceId ?? '')
    const blocking = own === null
      ? ancestors.map(item => header(item.workspaceId)).find(found => found !== null) ?? null
      : own.getClientRects().length === 0 ? tuckedUnder(own) : own
    const key = blocking?.getAttribute('data-row-key')
    if (blocking && key && blocking.getAttribute('aria-expanded') === 'false' && !clicked.has(key)) {
      clicked.add(key)
      blocking.click()
    } else {
      const row = document.querySelector(`[data-row-key="session:${CSS.escape(sessionId)}"]`)
      if (row !== null) {
        // Unfolding animates the rows in, the browser's scroll can land on a stale layout, and the host updates the list
        // again a moment after opening: put the row back whenever it leaves the list, until it stays shown and still.
        const list = row.closest('[data-sidebar-list-area]')
        if (settled === undefined || (list !== null && !inside(row, list))) {
          row.scrollIntoView({ block: 'nearest' })
          if (list !== null) {
            const box = list.getBoundingClientRect(), at = row.getBoundingClientRect()
            if (at.top < box.top) list.scrollTop -= box.top - at.top
            else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom
          }
          calm = 0
        } else if (row.getBoundingClientRect().top !== settled) calm = 0
        else if (++calm >= CALM_FRAMES) return
        settled = row.getBoundingClientRect().top
      // ponytail: a Session past the host's automatic 50-row watermark never renders; land on its project instead.
      } else if (left === 0) own?.scrollIntoView({ block: 'nearest' })
    }
    if (left > 0) requestAnimationFrame(() => { step(left - 1) })
  }
  requestAnimationFrame(() => { step(REVEAL_FRAMES) })
}

/** Host commands passed through the slot injection face. */
type Member = { name: string; id: string; parentId: string | null; status: 'running' | 'completed' | 'failed' | 'cancelled'; entries: Array<{ kind: string; title?: string }> }
export interface AgentBoardInjected {
  loadTeam: (sessionId: SessionId) => Promise<Member[]>
  openSession: (sessionId: SessionId) => void
  /** Last own task end of each cold Session, in one call; a Session left out has none to show. */
  loadCompletions: (sessionIds: SessionId[]) => Promise<Readonly<Record<string, number | null>>>
  /** Each Session's harness (dsh, codex, claude-code…) and liveness; empty where harness-provider is absent. */
  harnesses: (sessionIds: SessionId[]) => Promise<Readonly<Record<string, HarnessMark>>>
  pinSession: (sessionId: SessionId) => Promise<void>
  unpinSession: (sessionId: SessionId) => Promise<void>
  renameSession: (sessionId: SessionId, title: string) => Promise<void>
  forkSession: (sessionId: SessionId) => Promise<unknown>
  /** Rejects with the host's `WorkspaceArchiveError` while the Session still has work running. */
  archiveSession: (sessionId: SessionId, options?: { stopActivity: true }) => Promise<void>
}

/** The harness-provider Remote call the board reads harnesses from. */
export interface HarnessRemote {
  harnesses: (request: { sessionIds: string[] }) => Promise<
    { ok: true; value: Record<string, HarnessMark> } | { ok: false; error: { message: string } }>
}

/** Overlay props supplied by the slot renderer. */
type Translate = (key: AgentKey, params?: Record<string, unknown>) => string

export type AgentBoardProps = PropsRuntime<'shell.overlay'> & { t: Translate } & InjectFace<AgentBoardInjected>

const DOT: Record<AgentState, StateDotState> = { pending: 'warning', running: 'ongoing', done: 'done', resident: 'idle' }

/** Row menu actions, in the host row menu's order. */
type RowAction = 'pin' | 'unpin' | 'rename' | 'fork' | 'archive' | 'copyId'

function actionIcon(action: RowAction): React.JSX.Element {
  const { IconArchiveOutlineRegular, IconBranchOutlineRegular, IconCopyOutlineRegular, IconEditOutlineRegular,
    IconPinFillRegular, IconPinOutlineRegular } = ui()
  switch (action) {
    case 'pin': return <IconPinOutlineRegular />
    case 'unpin': return <IconPinFillRegular />
    case 'rename': return <IconEditOutlineRegular />
    case 'fork': return <IconBranchOutlineRegular />
    case 'archive': return <IconArchiveOutlineRegular size={14} />
    case 'copyId': return <IconCopyOutlineRegular />
  }
}

/** Whether the host refused an archive because the Session still has work running (ui-workspace's own test). */
function activeRefusal(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'WorkspaceArchiveError'
    && (reason as Error & { rpcError?: { code?: string } }).rpcError?.code === 'workspace/session-active'
}

/** Most Session ids one harness-provider `harnesses` call accepts. */
const MARK_BATCH = 1000

const STYLE = ''
  + `[${AGENTS_ATTRIBUTE}] button{font:inherit;color:inherit;background:none;border:0;padding:0;text-align:left;`
  + 'cursor:pointer;-webkit-tap-highlight-color:transparent}'
  + '.hp-agents-card{margin:4px 0 8px;padding:8px;border-radius:16px;container-type:inline-size;'
  + 'box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l3);display:flex;flex-direction:column;gap:6px}'
  + '.hp-agents-head{height:32px;display:flex;align-items:center;padding:0 6px}'
  + '.hp-agents-head button,.hp-agents-detail button,.hp-agents-search{color:inherit;background:none;border:0;font:inherit;min-height:32px;cursor:pointer}'
  + '.hp-agents-head button{margin-left:auto}.hp-agents-head button[aria-expanded=true]{color:var(--dsw-alias-state-business-primary)}'
  + '.hp-agents-search{width:100%;box-sizing:border-box;border-bottom:1px solid var(--dsw-alias-border-l3);cursor:text;padding:4px}'
  + '.hp-agents-detail{padding:0 10px 6px;overflow-wrap:anywhere}.hp-agents-detail div{margin:4px 0 4px 8px}'
  + '@media(pointer:coarse){.hp-agents-search,.hp-agents-detail button,.hp-agents-head button{min-height:44px}.hp-agents-search{font-size:16px}.hp-agents-card .hp-agents-head{height:44px}}'
  + '.hp-agents-head b{font-size:15px;font-weight:600}'
  + '.hp-agents-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}'
  + '.hp-agents-tile{height:60px;border-radius:12px;padding:8px 10px !important;box-sizing:border-box;display:flex;'
  + 'flex-direction:column;justify-content:space-between;background:var(--dsw-alias-interactive-bg-hover) !important}'
  // A desktop sidebar (264px and up) leaves a quarter too narrow for a tile's label: two rows of two there.
  + '@container (max-width:308px){.hp-agents-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}'
  + '.hp-agents-tile[aria-pressed="true"]{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-label-tertiary)}'
  + '.hp-agents-tile[data-state="pending"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 16%,transparent) !important}'
  + '.hp-agents-tile[data-state="done"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent) !important}'
  + '.hp-agents-tile span{display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap;color:var(--dsw-alias-label-secondary)}'
  + '.hp-agents-tile b{font-size:20px;font-weight:700;line-height:24px}'
  + '.hp-agents-item{height:48px;min-height:48px;border-radius:10px;display:flex;align-items:center}'
  + '.hp-agents-item:has(.hp-agents-row:active){background:var(--dsw-alias-interactive-bg-active)}'
  + '.hp-agents-row{flex:1;min-width:0;height:100%;padding:6px 0 6px 8px !important;box-sizing:border-box;'
  + 'display:flex;align-items:center;gap:10px}'
  + '.hp-agents-more{width:36px;height:40px;flex:none;display:flex !important;align-items:center;justify-content:center;'
  + 'color:var(--dsw-alias-label-secondary) !important}'
  + '.hp-agents-input{width:100%;box-sizing:border-box;height:40px;padding:0 12px;border-radius:10px;font:inherit;font-size:16px;'
  + 'color:var(--dsw-alias-label-primary);background:var(--dsw-specific-input-major,transparent);'
  + 'border:0.5px solid var(--dsw-alias-border-l3);outline:none}'
  + '.hp-agents-error{margin-top:8px;font-size:13px;color:var(--dsw-alias-state-error-primary)}'
  + '.hp-agents-completion-error{display:flex;flex-wrap:wrap;align-items:center;column-gap:8px;padding:0 6px;'
  + 'font-size:13px;color:var(--dsw-alias-label-secondary)}'
  + `[${AGENTS_ATTRIBUTE}] .hp-agents-completion-error button{min-height:28px;color:var(--dsw-alias-label-primary);text-decoration:underline}`
  + `@media (pointer:coarse){[${AGENTS_ATTRIBUTE}] .hp-agents-completion-error button{min-height:44px;min-width:44px;text-align:center}}`
  + '.hp-agents-lead{width:16px;flex:none;display:flex;justify-content:center}'
  + '.hp-agents-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}'
  + '.hp-agents-heading{display:flex;align-items:center;gap:6px;min-width:0}'
  + '.hp-agents-unread{flex:none;padding:0 5px;border-radius:4px;font-size:11px;line-height:18px;'
  + 'color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent)}'
  + '.hp-agents-title{min-width:0;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.hp-agents-meta{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.hp-agents-meta[data-state="pending"]{color:var(--dsw-alias-state-warn-primary)}'
  + '.hp-agents-time{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}'
  + '.hp-agents-empty{margin:0;padding:10px 6px;font-size:13px;color:var(--dsw-alias-label-secondary)}'
  + '.hp-agents-list{max-height:40dvh;overflow:auto;display:flex;flex-direction:column;gap:12px}'
  + '.hp-agents-group h3{margin:0 0 6px;padding:0 6px;font-size:13px;font-weight:500;display:flex;align-items:center;gap:6px;'
  + 'color:var(--dsw-alias-label-secondary)}'
  // Five 48px rows plus the card's padding; further rows stay reachable by native scrolling.
  + '.hp-agents-group > div{padding:4px;max-height:248px;box-sizing:border-box;overflow-y:auto;'
  + 'overscroll-behavior-y:contain;scrollbar-width:thin;border-radius:16px;box-shadow:inset 0 0 0 0.5px var(--dsw-alias-border-l3)}'

/**
 * Keep a host element right after New Session in the sidebar column.
 * @returns the placed host, or null before the column exists.
 */
function useCardHost(): HTMLElement | null {
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.setAttribute(AGENTS_ATTRIBUTE, '')
    return element
  })
  const [placed, setPlaced] = useState(false)
  useEffect(() => {
    const place = (): void => {
      if (host.isConnected && host.previousElementSibling?.matches(ANCHOR) === true) return
      const anchor = document.querySelector(ANCHOR)
      if (anchor === null) host.remove()
      else anchor.after(host)
      setPlaced(anchor !== null)
    }
    place()
    const observer = new MutationObserver(place)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      host.remove()
      setPlaced(false)
    }
  }, [host])
  return placed ? host : null
}

/**
 * Read harness-provider's marks for the listed Sessions, and again every 30 seconds so a reclaimed
 * process leaves the unreleased group; a failed batch waits for the next round.
 * @returns mark by Session identity, as far as known.
 */
function useMarks(ids: readonly string[], lookup: AgentBoardInjected['harnesses']): ReadonlyMap<string, HarnessMark> {
  const [marks, setMarks] = useState<ReadonlyMap<string, HarnessMark>>(() => new Map())
  const latest = useRef(lookup)
  latest.current = lookup
  const key = ids.join('\n')
  useEffect(() => {
    if (key === '') return
    const all = key.split('\n') as SessionId[]
    const ask = (): void => {
      for (let start = 0; start < all.length; start += MARK_BATCH) {
        latest.current(all.slice(start, start + MARK_BATCH)).then((batch) => {
          setMarks((previous) => {
            const next = new Map(previous)
            for (const [id, mark] of Object.entries(batch)) next.set(id, mark)
            return next
          })
        }, () => {})
      }
    }
    ask()
    const timer = window.setInterval(ask, 30_000)
    return () => { window.clearInterval(timer) }
  }, [key])
  return marks
}

/** A clock for relative times that ticks while the board is shown. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => { setNow(Date.now()) }, 30_000)
    return () => { window.clearInterval(timer) }
  }, [active])
  return now
}

function timeLabel(at: number, now: number, t: Translate): string {
  const { unit, n } = ui().relativeTime(at, now)
  return unit === 'now' ? t('agents.time.now') : t(`agents.time.${unit}`, { n })
}

function stateLabel(row: AgentRow<SessionId>, t: Translate): string {
  return row.pending === undefined ? t(`agents.${row.state}`) : t(`agents.pending.${row.pending}`)
}

function TeamDetails({ id, load, t }: { id: SessionId; load: AgentBoardInjected['loadTeam']; t: Translate }) {
  const [members, setMembers] = useState<Member[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    let timer: number
    async function refresh() {
      try {
        const next = await load(id)
        if (active) { setMembers(next); setError(false) }
      } catch { if (active) setError(true) }
      if (active) timer = window.setTimeout(refresh, 10000)
    }
    void refresh()
    return () => { active = false; window.clearTimeout(timer) }
  }, [id, load])
  return <div className="hp-agents-detail">
    {error ? t('agents.teamError') : members === undefined ? t('agents.completionsLoading') : !members.length ? t('agents.noTeam') : members.map(member => {
      const parent = members.find(other => other.id === member.parentId)
      const last = member.entries.at(-1)
      return <div key={member.id}>{parent && parent.name + ' → '}{member.name} · {t(`agents.${member.status === 'completed' ? 'done' : member.status}`)}
        {last?.kind === 'tool' && <div>{last.title?.split(' · ')[0]}</div>}
      </div>
    })}
  </div>
}

function Row({ row, mark, pinned, unread, now, t, open, act }: {
  row: AgentRow<SessionId>; mark: HarnessMark | undefined; pinned: boolean; unread: boolean; now: number; t: Translate
  open: (id: SessionId) => void; act: (action: RowAction, row: AgentRow<SessionId>) => void
}) {
  const { Menu, StateDot, IconEllipsisOutlineRegular } = ui()
  const [menuOpen, setMenuOpen] = useState(false)
  const harness = mark?.harness
  const meta = [mark?.review && row.state === 'pending' ? t('agents.review', { name: mark.review }) : stateLabel(row, t), row.workspace].filter(Boolean).join(' · ')
  const actions: RowAction[] = [pinned ? 'unpin' : 'pin', 'rename', 'fork', 'archive', 'copyId']
  const items: MenuItem[] = actions.map(id => ({ id, icon: actionIcon(id), label: t(`agents.menu.${id}`) }))
  return (
    <div className="hp-agents-item">
      <button
        type="button"
        className="hp-agents-row"
        // This plugin's sidebar mark sheet draws the logo into the first span, breathing while it runs,
        // with a corner badge on delegated Sessions.
        data-hp-harness={harness}
        data-hp-delegated={mark?.delegated === true ? '' : undefined}
        data-hp-running={harness !== undefined && row.state === 'running' ? '' : undefined}
        {...{ [AGENTS_PICK_ATTRIBUTE]: '' }}
        onClick={() => { open(row.id) }}
      >
        <span className="hp-agents-lead">{harness === undefined && <StateDot state={DOT[row.state]} />}</span>
        <span className="hp-agents-text">
          <span className="hp-agents-heading">
            <span className="hp-agents-title">{row.title}</span>
            {unread && <span className="hp-agents-unread">{t('agents.unread')}</span>}
          </span>
          <span className="hp-agents-meta" data-state={row.state}>{meta}</span>
        </span>
        <span className="hp-agents-time">{timeLabel(row.updatedAt, now, t)}</span>
      </button>
      <Menu
        open={menuOpen}
        onClose={() => { setMenuOpen(false) }}
        portal
        align="end"
        items={items}
        onSelect={(id) => { setMenuOpen(false); act(id as RowAction, row) }}
        anchor={(
          <button
            type="button"
            className="hp-agents-more"
            aria-label={t('agents.menu.more', { title: row.title })}
            onClick={() => { setMenuOpen(value => !value) }}
          >
            <IconEllipsisOutlineRegular />
          </button>
        )}
      />
    </div>
  )
}

/** A rename or stop-and-archive request; `draft` is present for rename. */
export interface ActionDialog {
  title: string
  description?: string
  draft?: string
  confirm: string
  run: (value: string) => Promise<void>
}

/** One request's dialog: the draft, in-flight and error state die with it. */
export function ActionDialogView({ dialog, t, close }: { dialog: ActionDialog; t: Translate; close: () => void }) {
  const { Button, Modal } = ui()
  const [draft, setDraft] = useState(dialog.draft ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const composing = useRef(false)
  const value = draft.trim()
  const blocked = busy || (dialog.draft !== undefined && value === '')
  const dismiss = (): void => { if (!busy) close() }
  const confirm = (): void => {
    if (blocked) return
    setBusy(true)
    setError(null)
    dialog.run(value).then(close, (reason: unknown) => {
      setBusy(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }
  return (
    <Modal
      open
      onClose={dismiss}
      closeLabel={t('agents.close')}
      title={dialog.title}
      {...(dialog.description === undefined ? {} : { description: dialog.description })}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={dismiss}>{t('agents.dialog.cancel')}</Button>
          <Button variant="primary" disabled={blocked} onClick={confirm}>{dialog.confirm}</Button>
        </>
      )}
    >
      {dialog.draft !== undefined && (
        <input
          className="hp-agents-input"
          value={draft}
          aria-label={t('agents.rename.field')}
          data-modal-autofocus
          disabled={busy}
          onChange={(event) => { setDraft(event.target.value); setError(null) }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !composing.current) { event.preventDefault(); confirm() }
          }}
        />
      )}
      {error !== null && <div className="hp-agents-error" role="alert">{error}</div>}
    </Modal>
  )
}

function Tile({ state, count, selected, t, pick }: {
  state: AgentState; count: number; selected: boolean; t: Translate; pick: () => void
}) {
  const { StateDot } = ui()
  // The running spinner only turns while something runs; an empty tile rests on the idle dot.
  const dot = state === 'running' && count === 0 ? 'idle' : DOT[state]
  return (
    <button
      type="button"
      className="hp-agents-tile"
      data-state={state}
      aria-pressed={selected}
      onClick={pick}
    >
      <span><StateDot state={dot} size={dot === 'ongoing' ? 12 : 10} />{t(`agents.${state}`)}</span>
      <b>{count}</b>
    </button>
  )
}

/**
 * Render the Agent card and inline details into the sidebar column.
 * @returns the portal, or null before the column exists.
 */
export function AgentBoard(props: AgentBoardProps): React.JSX.Element | null {
  const { t, useSessions, useSessionStatus, useWorkspaces, openSession } = props
  const host = useCardHost()
  const now = useNow(host !== null)
  const sessions = useSessions(value => value)
  const workspaces = useWorkspaces(value => value)
  const list = useMemo(() => ({
    ...sessions,
    ids: sessions.ids.filter(id => !workspaces.archivedSessionIds.includes(id)),
  }), [sessions, workspaces.archivedSessionIds])
  // Whoever opens a Session (this card, another plugin's panel such as dsh-superagent's, a shortcut), its project is
  // shown in the Workspace browser. The Session current at mount keeps the view the user left.
  const mainSession = sessions.ids
    .find(id => sessions.byId[id]?.blank === false && (sessions.byId[id].retainedBy?.mainView ?? 0) > 0)
  const revealed = useRef(mainSession)
  const picked = useRef<SessionId | undefined>(undefined)
  useEffect(() => {
    if (mainSession === undefined || mainSession === revealed.current) return
    revealed.current = mainSession
    picked.current = undefined
    revealInSidebar(mainSession, workspaces.items)
  }, [mainSession])
  const statuses = useSessionStatus(value => value)
  const rows = useMemo(() => agentRows(list, statuses), [list, statuses])
  const candidates = useMemo(() => host === null ? []
    : list.ids.filter(id => list.byId[id]?.blank === false && list.byId[id]?.origin !== 'subagent'), [host, list])
  const marks = useMarks(candidates, props.harnesses)
  const resident = useMemo(() => residentRows(list, statuses, marks), [list, statuses, marks])
  const [waiting, setWaiting] = useState(new Map<SessionId, { key: string; since: number }>())
  useEffect(() => {
    setWaiting(previous => {
      const next = new Map<SessionId, { key: string; since: number }>()
      for (const row of rows) {
        const key = statuses.get(row.id)?.pendingInteraction?.key
        if (!key || row.state !== 'pending') continue
        const old = previous.get(row.id)
        next.set(row.id, old?.key === key ? old : { key, since: Date.now() })
      }
      if (next.size === previous.size && [...next].every(([id, item]) => previous.get(id) === item)) return previous
      return next
    })
  }, [rows, statuses])
  const [details, setDetails] = useState(false)
  const [query, setQuery] = useState('')
  const [team, setTeam] = useState<SessionId>()
  const [filter, setFilter] = useState<AgentState>('running')
  const [completionLoading, setCompletionLoading] = useState(false)
  const [completionError, setCompletionError] = useState(false)
  const [completionAttempt, retryCompletions] = useState(0)
  // Task ends read for cold Sessions; the list's own value, once it has one, is newer.
  const [loaded, setLoaded] = useState<Readonly<Record<string, number | null>>>({})
  const completed = useMemo(() => completedRows({ ids: list.ids, byId: Object.fromEntries(list.ids.map(id => {
    const row = list.byId[id]
    const at = row.projectionValues?.harnessTaskCompletedAt
    return [id, at !== undefined || loaded[id] === undefined ? row
      : { ...row, projectionValues: { ...row.projectionValues, harnessTaskCompletedAt: loaded[id] } }]
  })) as typeof list.byId }, statuses), [list, statuses, loaded])
  const completionIds = JSON.stringify(candidates)
  const loadCompletions = props.loadCompletions
  useEffect(() => {
    if (list.phase !== 'ready' || workspaces.phase !== 'ready') return
    let active = true
    const missing = candidates.filter(id => list.byId[id].projectionValues?.harnessTaskCompletedAt === undefined && loaded[id] === undefined)
    setCompletionError(false)
    setCompletionLoading(missing.length > 0)
    if (missing.length === 0) return
    // The computer reads every cold Session at once: a slow link cannot afford a round trip per Session.
    const batches = []
    for (let start = 0; start < missing.length; start += MARK_BATCH) batches.push(loadCompletions(missing.slice(start, start + MARK_BATCH)))
    Promise.all(batches).then((batches) => {
      const found: Readonly<Record<string, number | null>> = Object.assign({}, ...batches)
      // Kept even if the list changed meanwhile: a slow link should not pay twice for the same answers.
      setLoaded(previous => ({ ...previous, ...Object.fromEntries(missing.map(id => [id, found[id] ?? null])) }))
    }, () => { if (active) setCompletionError(true) })
      .finally(() => { if (active) setCompletionLoading(false) })
    return () => { active = false }
  }, [completionIds, completionAttempt, loadCompletions, list.phase, workspaces.phase])

  const [dialog, setDialog] = useState<ActionDialog | null>(null)
  const [toast, setToast] = useState<{ text: string; seq: number } | null>(null)
  if (host === null) return null

  const { StateDot, Toast, writeClipboard } = ui()
  const pinned = new Set<string>(workspaces.pinnedSessionIds)
  const say = (key: Parameters<Translate>[0]): void => {
    setToast(previous => ({ text: t(key), seq: (previous?.seq ?? 0) + 1 }))
  }
  const failed = (): void => { say('agents.toast.failed') }
  const open = (id: SessionId): void => {
    revealed.current = id
    openSession(id)
    revealInSidebar(id, workspaces.items, picked.current === id)
    picked.current = id
  }
  const act = (action: RowAction, row: AgentRow<SessionId>): void => {
    switch (action) {
      case 'pin': props.pinSession(row.id).catch(failed); break
      case 'unpin': props.unpinSession(row.id).catch(failed); break
      case 'fork': props.forkSession(row.id).then(() => { say('agents.toast.forked') }, failed); break
      case 'copyId':
        void writeClipboard(row.id).then((copied) => { say(copied ? 'agents.toast.copied' : 'agents.toast.copyFailed') })
        break
      case 'rename':
        setDialog({ title: t('agents.rename.title'), draft: row.title, confirm: t('agents.rename.confirm'),
          run: title => props.renameSession(row.id, title) })
        break
      case 'archive':
        props.archiveSession(row.id).then(() => { say('agents.toast.archived') }, (reason: unknown) => {
          if (!activeRefusal(reason)) { failed(); return }
          setDialog({ title: t('agents.archive.title'), description: t('agents.archive.desc', { title: row.title }),
            confirm: t('agents.archive.confirm'),
            run: () => props.archiveSession(row.id, { stopActivity: true }).then(() => { say('agents.toast.archived') }) })
        })
        break
    }
  }

  const all = [...rows, ...resident]
  const counts = { pending: 0, running: 0, done: 0, resident: 0 }
  // The done tile counts unread completions (agentRows); its list also keeps read ones.
  for (const row of all) counts[row.state] += 1
  const shown = filterBoard(filter === 'done' ? completed : all.filter(row => row.state === filter), marks, details ? query : '')

  return createPortal(
    <>
      <style>{STYLE}</style>
      <section className="hp-agents-card" aria-label={t('agents.title')}>
        <div className="hp-agents-head"><b>{t('agents.title')}</b>
          <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>{t('agents.details')}</button></div>
        {details && <input type="search" className="hp-agents-search" placeholder={t('agents.search')} aria-label={t('agents.search')} value={query} onChange={event => setQuery(event.target.value)} />}
        <div className="hp-agents-tiles">
          {AGENT_STATES.map(state => (
            <Tile key={state} state={state} count={counts[state]} selected={filter === state} t={t}
              pick={() => { setFilter(state) }} />
          ))}
        </div>
        <div className="hp-agents-list" role="region" aria-label={t(`agents.${filter}`)}>
          {filter === 'done' && completionLoading && shown.length === 0 && <p role="status">{t('agents.completionsLoading')}</p>}
          {filter === 'done' && completionError && <div className="hp-agents-completion-error">
            <span role="alert">{t('agents.completionsError')}</span>
            <button type="button" onClick={() => { retryCompletions(value => value + 1) }}>{t('agents.completionsRetry')}</button>
          </div>}
          {shown.length === 0 && !(filter === 'done' && (completionLoading || completionError)) && <p className="hp-agents-empty">{t(`agents.empty.${filter}`)}</p>}
          {shown.length > 0 && (
            <section className="hp-agents-group">
              <h3><StateDot state={DOT[filter]} size={filter === 'running' ? 12 : 10} />{t(`agents.${filter}`)}</h3>
              <div>{shown.map(row => <div key={row.id}><Row row={row} mark={marks.get(row.id)} pinned={pinned.has(row.id)} unread={row.state === 'done' && statuses.get(row.id)?.completionUnread === true} now={now} t={t} open={open} act={act} />
                {marks.get(row.id)?.overlap && <div className="hp-agents-detail">{t('agents.overlap')}</div>}
                {details && waiting.has(row.id) && <div className="hp-agents-detail">{t('agents.wait', { n: Math.max(0, Math.floor((now - waiting.get(row.id)!.since) / 60000)) })}</div>}
                {details && <><div className="hp-agents-detail">{marks.get(row.id)?.harness} · <button type="button" aria-expanded={team === row.id} onClick={() => setTeam(team === row.id ? undefined : row.id)}>{t('agents.team')}</button></div>
                  {team === row.id && <TeamDetails id={row.id} load={props.loadTeam} t={t} />}</>}
                </div>)}</div>
            </section>
          )}
        </div>
      </section>
      {dialog !== null && <ActionDialogView dialog={dialog} t={t} close={() => { setDialog(null) }} />}
      {toast !== null && <Toast key={toast.seq} text={toast.text} onDone={() => { setToast(null) }} />}
    </>,
    host,
  )
}
