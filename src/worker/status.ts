// Status bar text/tone policy. Kept pure so tests can assert the <= 64-char limit and tone tiers.
import type { OfficeSnapshot, UiLanguage } from '../protocol'
import { msg } from './i18n'

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning'

export interface StatusBarUpdate {
  id: 'office-status'
  text: string
  tone: StatusBarTone
  tooltip: string
}

export const STATUS_TEXT_MAX = 64
export const STATUS_TOOLTIP_MAX = 256

function clamp(text: string, max: number): string {
  if (max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

function shortTitle(title: string): string {
  return title.length > 14 ? `${title.slice(0, 13)}…` : title
}

export function buildStatusBarUpdate(snapshot: OfficeSnapshot, language?: UiLanguage): StatusBarUpdate {
  const lang: UiLanguage = language ?? snapshot.language ?? 'zh-CN'
  const { totals, rooms, warnings } = snapshot
  const focus =
    rooms.find((room) => room.needsYouCount > 0) ??
    rooms.find((room) => room.workingCount > 0) ??
    rooms[0] ??
    null

  let text: string
  if (focus) {
    const waiting = focus.needsYouCount + focus.waitingCount
    text = msg(lang, 'statusBar.focus', {
      title: shortTitle(focus.title),
      working: focus.workingCount,
      waiting
    })
    if (totals.needsYou > 0) text += msg(lang, 'statusBar.focusNeedsYou', { count: totals.needsYou })
    else if (totals.waiting > 0) text += msg(lang, 'statusBar.focusWaiting', { count: totals.waiting })
    else if (totals.working === 0) text += msg(lang, 'statusBar.focusAllIdle')
  } else {
    text =
      totals.bots > 0
        ? msg(lang, 'statusBar.officeBots', { bots: totals.bots })
        : msg(lang, 'statusBar.officeEmpty')
  }
  if (warnings.length > 0) text += msg(lang, 'statusBar.warnCount', { count: warnings.length })

  let tone: StatusBarTone = 'success'
  if (warnings.length > 0) tone = 'neutral'
  else if (totals.needsYou > 0) tone = 'warning'
  else if (totals.working > 0) tone = 'accent'

  let tooltip = msg(lang, 'statusBar.tooltip', {
    rooms: totals.rooms,
    bots: totals.bots,
    working: totals.working,
    needsYou: totals.needsYou,
    waiting: totals.waiting
  })
  if (warnings.length > 0) {
    tooltip += msg(lang, 'statusBar.issues', {
      count: warnings.length,
      details: warnings.join(msg(lang, 'statusBar.issueJoin'))
    })
  }

  return {
    id: 'office-status',
    text: clamp(text, STATUS_TEXT_MAX),
    tone,
    tooltip: clamp(tooltip, STATUS_TOOLTIP_MAX)
  }
}
