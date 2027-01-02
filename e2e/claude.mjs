#!/usr/bin/env node
// A stand-in for Claude Code in tests: takes the same arguments, writes the
// same kind of transcript and calls the hooks and status line it is given.
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const given = {}
let task = ''
const fork = args.includes('--fork-session')
if (fork) args.splice(args.indexOf('--fork-session'), 1)
for (let i = 0; i < args.length; i++) args[i].startsWith('--') ? (given[args[i].slice(2)] = args[++i]) : (task = args[i])
const settings = JSON.parse(readFileSync(given.settings, 'utf8'))
const session = given['session-id'] ?? given.resume
const folder = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
const transcript = join(folder, `${session}.jsonl`)
mkdirSync(folder, { recursive: true })
// A fork starts as a copy of the conversation.
if (fork) copyFileSync(join(folder, `${given.resume}.jsonl`), transcript)

const write = (type, content) => appendFileSync(transcript, `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`)
const hook = (name, more = {}) => {
  for (const h of (settings.hooks[name] ?? []).flatMap(g => g.hooks)) {
    spawnSync(h.command, h.args, { input: JSON.stringify({ hook_event_name: name, session_id: session, ...more }) })
  }
}
const status = () => execSync(settings.statusLine.command, {
  input: JSON.stringify({
    session_id: session, transcript_path: transcript, model: { id: 'stand-in', display_name: 'Stand-in' }, effort: { level: 'medium' },
    context_window: { total_input_tokens: 42000, context_window_size: 200000 }, cost: { total_cost_usd: 0.42 },
  }),
})
const say = text => {
  write('assistant', [{ type: 'text', text }])
  console.log(`\r\n● ${text}\r`)
}
const done = () => {
  hook('Stop')
  status()
}
const use = (name, input) => write('assistant', [{ type: 'tool_use', id: `t${Date.now()}`, name, input }])

let asked = false
const answer = pasted => {
  // Like the real one, it understands bracketed paste.
  const text = pasted.replace(/\x1b\[20[01]~/g, '')
  write('user', text)
  if (text === 'limit') return hook('StopFailure', { error: 'rate_limit' })
  if (text.startsWith('ask:')) {
    const input = { command: 'rm notes.txt' }
    use('Bash', input)
    asked = true
    console.log('\r\nDo you want to run this?\r\n❯ 1. Yes\r\n  2. No\r')
    return hook('PermissionRequest', { tool_name: 'Bash', tool_input: input })
  }
  if (text.startsWith('conduct:')) {
    say(`The app said: ${execFileSync('anonymously', ['ctl', 'start', '--agent', 'demo', 'helper: one part'], { encoding: 'utf8' }).trim()}`)
  } else say(`Heard: ${text}`)
  done()
}

process.stdin.setRawMode(true)
let line = ''
process.stdin.on('data', chunk => {
  const text = chunk.toString()
  if (asked) {
    if (!text.startsWith('1') && !text.startsWith('\x1b')) return
    asked = false
    hook('PostToolUse')
    say(text.startsWith('1') ? 'Allowed' : 'Denied')
    return done()
  }
  line += text
  if (!line.endsWith('\r')) return
  const said = line.replace(/\r/g, '').trim()
  line = ''
  if (said) answer(said)
})
console.log('Stand-in agent\r')
status()
if (task) answer(task)
