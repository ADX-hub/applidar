import type { ComponentProps, ReactNode } from 'react'

const field = 'w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted'
export const Input = ({ className = '', ...p }: ComponentProps<'input'>) => <input className={`${field} ${className}`} {...p} />
export const Select = ({ className = '', ...p }: ComponentProps<'select'>) => <select className={`${field} ${className}`} {...p} />
export const Textarea = ({ className = '', ...p }: ComponentProps<'textarea'>) => <textarea className={`${field} ${className}`} {...p} />

const variants = {
  primary: 'bg-accent text-white hover:opacity-90',
  outline: 'border border-line bg-surface hover:bg-bg',
  danger: 'border border-red-600 text-red-700 dark:text-red-400 hover:bg-red-600/10',
}
export const Button = ({ variant = 'primary', className = '', ...p }: ComponentProps<'button'> & { variant?: keyof typeof variants }) => (
  <button type="button" className={`rounded-md px-3 py-2 text-sm font-medium transition duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`} {...p} />
)

export const Card = ({ title, children, className = '' }: { title?: string; children: ReactNode; className?: string }) => (
  <section className={`rounded-lg border border-line bg-surface p-4 ${className}`}>
    {title && <h2 className="mb-3 font-semibold">{title}</h2>}
    {children}
  </section>
)

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block space-y-1 text-sm"><span className="text-muted">{label}</span>{children}</label>
)

export const Alert = ({ tone = 'error', children }: { tone?: 'error' | 'warn' | 'ok'; children: ReactNode }) => {
  const c = { error: 'border-red-600 bg-red-600/10', warn: 'border-amber-500 bg-amber-500/10', ok: 'border-green-600 bg-green-600/10' }[tone]
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2 text-sm ${c}`}>{children}</div>
}

/** Grey blocks in the size of what is loading, so nothing jumps when it arrives. */
export const Skeleton = ({ className = '' }: { className?: string }) => (
  <div aria-hidden className={`animate-pulse rounded-md bg-line/60 ${className}`} />
)
export const ListSkeleton = ({ rows = 8 }: { rows?: number }) => (
  <div role="status" aria-label="Loading" className="space-y-3">
    {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-8" />)}
  </div>
)
