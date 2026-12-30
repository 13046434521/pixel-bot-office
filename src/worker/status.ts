// Status bar text/tone policy. Kept pure so tests can assert the <= 64-char limit and tone tiers.
import type { OfficeSnapshot } from '../protocol'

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

export function buildStatusBarUpdate(snapshot: OfficeSnapshot): StatusBarUpdate {
  const { totals, rooms, warnings } = snapshot
  const focus =
    rooms.find((room) => room.needsYouCount > 0) ??
    rooms.find((room) => room.workingCount > 0) ??
    rooms[0] ??
    null

  let text: string
  if (focus) {
    const waiting = focus.needsYouCount + focus.waitingCount
    text = `${shortTitle(focus.title)}:${focus.workingCount}干活 ${waiting}等`
    if (totals.needsYou > 0) text += ` · 待拍板${totals.needsYou}`
    else if (totals.waiting > 0) text += ` · 等待${totals.waiting}`
    else if (totals.working === 0) text += ' · 全员待命'
  } else {
    text = totals.bots > 0 ? `像素办公室 · ${totals.bots} 位 Bot` : '像素办公室 · 暂无数据'
  }
  if (warnings.length > 0) text += ` · ⚠${warnings.length}`

  let tone: StatusBarTone = 'success'
  if (warnings.length > 0) tone = 'neutral'
  else if (totals.needsYou > 0) tone = 'warning'
  else if (totals.working > 0) tone = 'accent'

  let tooltip = `像素办公室 · ${totals.rooms} 房间 / ${totals.bots} Bot · ${totals.working} 干活 · 待拍板 ${totals.needsYou} · 等待 ${totals.waiting}`
  if (warnings.length > 0) {
    tooltip += ` · ⚠ 异常(${warnings.length})：${warnings.join('；')}`
  }

  return {
    id: 'office-status',
    text: clamp(text, STATUS_TEXT_MAX),
    tone,
    tooltip: clamp(tooltip, STATUS_TOOLTIP_MAX)
  }
}
