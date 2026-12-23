import { useState } from 'react'
import type { Platform } from '../lib/data'
import { Input, Select } from './ui'

const CUSTOM = '__custom__'

/**
 * "Applied through": the user's platforms (hidden ones left out) plus "Other: ___" for a name not in the list.
 * The value is always a platform name; a typed name is added to the list when the form is saved.
 */
export default function PlatformSelect({ platforms, value, onChange, label = 'Applied through' }: {
  platforms: Platform[]; value: string; onChange: (name: string) => void; label?: string
}) {
  const names = platforms.filter((p) => !p.hidden).map((p) => p.name)
  const known = names.some((n) => n.toLowerCase() === value.toLowerCase())
  const [custom, setCustom] = useState(!known && value !== '')
  const options = !known && value && !custom ? [value, ...names] : names
  return (
    <div className="flex gap-2">
      <Select aria-label={label} className={custom ? 'w-auto!' : ''} value={custom ? CUSTOM : value}
        onChange={(e) => {
          const v = e.target.value
          setCustom(v === CUSTOM)
          onChange(v === CUSTOM ? '' : v)
        }}>
        {options.map((n) => <option key={n} value={n}>{n}</option>)}
        <option value={CUSTOM}>Other: type a name…</option>
      </Select>
      {custom && (
        <Input aria-label="Platform name" required maxLength={50} placeholder="Platform name" autoFocus
          value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  )
}

/** True when the name is not one of the user's platforms yet (it was typed under "Other: ___"). */
export const isNewPlatform = (platforms: Platform[], name: string) =>
  name.trim() !== '' && !platforms.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())
