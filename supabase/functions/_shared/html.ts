// HTML email -> the text a reader would see. The result is untrusted data for matching only; it is never rendered.
// One pass over the input, so a hostile email can't make it slow.

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/
/** Never shown as text. */
const UNSEEN = /^(head|title|noscript|template|object|iframe|select|textarea|svg|math)$/
/** Elements whose closing tag may be left out: a new one ends the one before. */
const IMPLIED_END = /^(p|li|td|th|tr|option)$/
const LINE_END = /^(p|div|tr|h\d|li|table)$/

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ndash: '–', mdash: '—', middot: '·',
  bull: '•', copy: '©', zwnj: '', zwj: '', shy: '',
}
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '')
export const entities = (s: string) =>
  s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) =>
    hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : (ENTITIES[name.toLowerCase()] ?? m))

/** The end of the tag starting at `from` (index of ">"), honouring quoted attribute values; -1 if it never ends. */
function tagEnd(html: string, from: number) {
  let quote = ''
  for (let i = from; i < html.length; i++) {
    const c = html[i]
    if (quote) { if (c === quote) quote = '' }
    else if ((c === '"' || c === "'") && /=\s*$/.test(html.slice(Math.max(from, i - 5), i))) quote = c
    else if (c === '>') return i
  }
  return -1
}

const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  return m ? entities(m[1] ?? m[2] ?? m[3] ?? '') : null
}

/** What an element's own attributes say. `size`: font-size 0 hides its text, unless a child sets a size again. */
function look(tag: string): { hidden: boolean; size: 'zero' | 'set' | null } {
  const css: Record<string, string> = {}
  for (const part of (attribute(tag, 'style') ?? '').toLowerCase().replace(/\/\*.*?\*\//g, '').split(';')) {
    const at = part.indexOf(':')
    if (at > 0) css[part.slice(0, at).trim()] = part.slice(at + 1).replace('!important', '').trim()
  }
  const zero = (v?: string) => v !== undefined && /^0*(\.0+)?(px|pt|em|rem|%)?$/.test(v) && v !== ''
  const hidden = /\shidden(?=[\s=/>]|$)/i.test(tag.replace(/"[^"]*"|'[^']*'/g, '""'))
    || css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse' || zero(css.opacity)
    || css.color === 'transparent' || css['mso-hide'] === 'all'
    || ((zero(css['max-height']) || zero(css.height) || zero(css['max-width']) || zero(css.width)) && css.overflow === 'hidden')
  return { hidden, size: css['font-size'] === undefined ? null : zero(css['font-size']) ? 'zero' : 'set' }
}

/** Drops scripts, styles, comments and text hidden by inline styles or the `hidden` attribute. */
export function htmlToText(html: string) {
  const lower = html.toLowerCase()
  const open: { name: string; hidden: boolean; zero: boolean }[] = []
  let out = ''
  let i = 0
  const text = (s: string) => {
    const top = open[open.length - 1]
    if (!top?.hidden && !top?.zero) out += s.replace(/\s+/g, ' ')
  }
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) { text(html.slice(i)); break }
    text(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 2) // +2: "<!-->" is an empty comment
      if (end < 0) break
      i = end + 3
      continue
    }
    if (!/[a-z/!?]/.test(lower[lt + 1] ?? '')) { text('<'); i = lt + 1; continue }
    const end = tagEnd(html, lt + 1)
    if (end < 0) break
    i = end + 1
    const tag = html.slice(lt, end + 1)
    const [, slash, name] = /^<(\/?)([a-z][^\s/>]*)/.exec(lower.slice(lt, Math.min(end + 1, lt + 60))) ?? []
    if (!name) continue
    if (slash) {
      const at = open.findLastIndex((o) => o.name === name)
      const visible = !open[open.length - 1]?.hidden
      if (at >= 0) open.length = at
      if (visible) out += LINE_END.test(name) ? '\n' : ' '
      continue
    }
    if (name === 'script' || name === 'style') {
      const close = lower.indexOf(`</${name}`, i)
      if (close < 0) break
      i = close
      continue
    }
    if (name === 'body') open.length = 0
    if (IMPLIED_END.test(name) && open[open.length - 1]?.name === name) open.pop()
    const parent = open[open.length - 1]
    if (!parent?.hidden) out += name === 'br' ? '\n' : ' '
    if (VOID.test(name)) continue
    const { hidden, size } = look(tag)
    open.push({
      name,
      hidden: !!parent?.hidden || hidden || UNSEEN.test(name),
      zero: size === 'zero' || (size === null && !!parent?.zero),
    })
  }
  return entities(out)
}
