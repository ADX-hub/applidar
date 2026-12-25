import type { Application, Deadline } from './data'

const HOUR = 3_600_000
const CLOSED = ['rejected', 'position_closed', 'withdrawn']
export const TODO: Record<Deadline['kind'], string> = {
  assessment: 'Complete the assessment', interview: 'Attend the interview', reply: 'Reply or take the next step',
}

export interface Item { deadline: Deadline; app: Application; left: number }
/** Open deadlines of applications that are still running: soonest first, and apart from them those that have passed. */
export function actionItems(deadlines: Deadline[], apps: Application[], now: number) {
  const byId = new Map(apps.map((a) => [a.id, a]))
  const items = deadlines.flatMap((deadline): Item[] => {
    const app = byId.get(deadline.application_id)
    return deadline.state !== 'open' || !app || CLOSED.includes(app.status) ? [] : [{ deadline, app, left: Date.parse(deadline.due_at) - now }]
  }).sort((a, b) => a.left - b.left)
  return { next: items.filter((i) => i.left > 0), passed: items.filter((i) => i.left <= 0).reverse() }
}

export const urgent = (left: number) => left < 24 * HOUR
/** "2 days 5 h", "5 h 10 min", "8 min". */
export function duration(ms: number) {
  const min = Math.max(1, Math.floor(Math.abs(ms) / 60_000))
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60]
  if (d) return `${d} day${d === 1 ? '' : 's'}${h ? ` ${h} h` : ''}`
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}
