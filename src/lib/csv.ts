type Cell = string | number | boolean | null

/** Email-derived text could start with = + - @ and run as a formula in Excel, so such cells get a leading '. */
function cell(v: Cell) {
  let s = v === null ? '' : String(v)
  if (/^\s*[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const toCsv = (header: string[], rows: Cell[][]) =>
  [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
