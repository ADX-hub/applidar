import { statusLabel } from '../lib/data'

const dot: Record<string, string> = {
  applied: 'bg-blue-500', shortlisted: 'bg-cyan-500', assessment: 'bg-violet-500', interview: 'bg-amber-500',
  offer: 'bg-green-600', rejected: 'bg-red-600', position_closed: 'bg-neutral-500', withdrawn: 'bg-neutral-400', no_response: 'bg-neutral-400',
}
export default function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border border-line px-2 transition-colors duration-200 py-0.5 text-xs whitespace-nowrap ${status === 'no_response' ? 'bg-neutral-500/15 text-muted' : ''}`}>
      <span aria-hidden className={`size-2 rounded-full transition-colors duration-200 ${dot[status] ?? 'bg-neutral-400'}`} />{statusLabel(status)}
    </span>
  )
}
