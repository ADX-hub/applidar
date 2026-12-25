// Stops real employer names from getting into git. The list itself is private and lives outside the repo:
//   ~/.jobtrail/employer-names.txt   one name per line, # for comments, = in front for "exact capitals only"
// Installed as .git/hooks/commit-msg: node scripts/check-names.mjs "$1"   (checks added lines, file names and the message)
// Whole tree: node scripts/check-names.mjs --tree      All history: node scripts/check-names.mjs --history
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const LIST = join(homedir(), '.jobtrail', 'employer-names.txt')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 })

if (!existsSync(LIST)) {
  console.error(`Commit stopped: the private list of employer names is missing (${LIST}).`)
  process.exit(1)
}
const names = readFileSync(LIST, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_-]*')
const pattern = (list, flags) => list.length ? new RegExp(`(?<![A-Za-z0-9])(?:${list.map(escape).join('|')})(?![A-Za-z0-9])`, flags) : /(?!)/
// Short names and ordinary words only count with the same capitals.
const exact = names.filter((n) => n.startsWith('=') || n.length <= 4).map((n) => n.replace(/^=/, ''))
const loose = names.filter((n) => !n.startsWith('=') && n.length > 4)
const tests = [pattern(exact, ''), pattern(loose, 'i')]
const hit = (line) => tests.map((t) => t.exec(line)?.[0]).find(Boolean)

const found = []
const scan = (where, text) => text.split('\n').forEach((line, i) => {
  const name = hit(line)
  if (name) found.push(`${where}:${i + 1}  "${name}"`)
})
const scanDiff = (diff) => {
  let file = ''
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { file = line.slice(6); const n = hit(file); if (n) found.push(`file name ${file}`) }
    else if (line.startsWith('commit ')) file = line
    else if (line.startsWith('+')) { const n = hit(line.slice(1)); if (n) found.push(`${file}  "${n}"`) }
  }
}

const arg = process.argv[2]
if (arg === '--tree') {
  for (const f of git('ls-files', '-z').split('\0').filter(Boolean)) {
    const text = existsSync(f) ? readFileSync(f, 'utf8') : ''
    if (!text.includes('\0')) scan(f, text)
  }
} else if (arg === '--history') {
  scan('commit messages', git('log', '--all', '--format=%B'))
  scanDiff(git('log', '--all', '-p', '--no-color', '--format='))
} else {
  scanDiff(git('diff', '--cached', '--no-color', '-U0'))
  if (arg) scan('commit message', readFileSync(arg, 'utf8').replace(/^#.*$/gm, ''))
}
if (found.length) {
  console.error(`Real employer names found (use made-up ones):\n  ${[...new Set(found)].join('\n  ')}`)
  process.exit(1)
}
