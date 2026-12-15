const dot: Record<string, string> = {
  applied: 'bg-blue-500', assessment: 'bg-violet-500', interview: 'bg-amber-500',
  offer: 'bg-green-600', rejected: 'bg-red-600', withdrawn: 'bg-neutral-500',
}
export default function StatusBadge({ status }: { status: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs capitalize whitespace-nowrap">
      <span aria-hidden className={`size-2 rounded-full ${dot[status] ?? 'bg-neutral-400'}`} />{status}
    </span>
  )
}
