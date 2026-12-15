// Run in your own terminal: npm run secrets:google
// Asks for the Google OAuth client ID and secret (hidden), and stores them as Supabase Edge Function secrets.
// Nothing is printed, logged or left in shell history.
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { setSecrets } from './lib.mjs'

if (!process.stdin.isTTY) {
  console.error('Run this in a normal terminal window, not through another program.')
  process.exit(1)
}

function ask(question, hidden) {
  let muted = false
  const output = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb() } })
  const rl = createInterface({ input: process.stdin, output, terminal: true })
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()) })
    muted = hidden
  })
}

const id = await ask('Google OAuth client ID: ', false)
if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
  console.error('That does not look like a client ID (it should end in .apps.googleusercontent.com).')
  process.exit(1)
}
const secret = await ask('Google OAuth client secret (hidden): ', true)
if (!/^[\w-]{10,}$/.test(secret)) {
  console.error('That does not look like a client secret.')
  process.exit(1)
}
setSecrets({ GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret })
console.log('Saved GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Supabase.')
