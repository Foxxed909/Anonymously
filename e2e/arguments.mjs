// Checks that an agent installed with npm gets every word of a task, and that
// nothing in a task is run as a command. On Windows npm installs a .cmd script.
// Usage: node e2e/arguments.mjs [path to the anonymously binary]
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const windows = process.platform === 'win32'
const app = resolve(process.argv[2] ?? `target/release/anonymously${windows ? '.exe' : ''}`)
const home = mkdtempSync(join(tmpdir(), 'anonymously-arguments-'))
// npm puts "Program Files" and the like in these paths.
const [seen, prefix, repo, pack] = ['seen', 'npm prefix', 'repo', 'pack'].map(name => join(home, name))
for (const dir of [seen, prefix, repo, pack, join(home, 'data')]) mkdirSync(dir)

writeFileSync(join(pack, 'package.json'), JSON.stringify({ name: 'stand-in', version: '1.0.0', bin: { claude: 'claude.js' } }))
writeFileSync(join(pack, 'claude.js'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const file = path.join(process.env.SEEN, process.env.ANONYMOUSLY_THREAD)
fs.writeFileSync(file + '.part', JSON.stringify(process.argv.slice(2)))
fs.renameSync(file + '.part', file + '.json')
if (!process.env.LEAVE) setTimeout(() => {}, 60000)
`)
const npm = (...args) => execFileSync(windows ? 'npm.cmd' : 'npm', args, { cwd: home, shell: windows, stdio: 'pipe' })
npm('install', '--global', '--prefix', '"npm prefix"'.slice(windows ? 0 : 1, windows ? undefined : -1), './pack')
const bin = windows ? prefix : join(prefix, 'bin')
if (windows) console.log(readFileSync(join(bin, 'claude.cmd'), 'utf8'))

const PATH = `${bin}${delimiter}${process.env.PATH}`
writeFileSync(join(home, '.bash_profile'), `export PATH="${PATH}"\n`)
const env = { ...process.env, SEEN: seen, HOME: home, USERPROFILE: home, HEDDLE_DATA_DIR: join(home, 'data') }
for (const key of Object.keys(env)) if (/^path$/i.test(key)) delete env[key]
env.PATH = PATH
if (!windows) env.SHELL = '/bin/bash'
const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', ...args], { cwd: repo, env, stdio: 'pipe' })
git('init', '-q')
git('commit', '-q', '--allow-empty', '-m', 'start')

const attached = join(home, 'data', 'attachments', '1a2b3c4d-shot.png')
const cases = {
  'attached files after the text': { task: `Make it look like this\n\nAttached files:\n${attached}` },
  'quotes and a command': { task: 'Rename "a" & echo x>owned.txt & "b"' },
  'one word with an ampersand': { task: 'a&echo.>owned.txt' },
  'variables, carets and bars': { task: '100%PATH% ^caret^ | more > owned.txt !bang!' },
  'backslashes and letters': { task: 'C:\\some dir\\ grüße 你好' },
  'standing instructions': { task: 'go', role: 'You are the "reviewer".\nBe strict & echo x>owned.txt' },
}

// For the record: what cmd.exe makes of the same text, quoted the usual way.
if (windows) {
  for (const [i, { task }] of Object.values(cases).entries()) {
    const quoted = /[\s"]/.test(task) ? `"${task.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"` : task
    spawnSync('cmd.exe', ['/d', '/s', '/c', `""${join(bin, 'claude.cmd')}" ${quoted}"`], { cwd: home, env: { ...env, LEAVE: '1', ANONYMOUSLY_THREAD: `cmd${i}` }, windowsVerbatimArguments: true, timeout: 10000, stdio: 'ignore' })
    const got = existsSync(join(seen, `cmd${i}.json`)) ? readFileSync(join(seen, `cmd${i}.json`), 'utf8') : 'nothing'
    console.log(`cmd.exe, given ${JSON.stringify([task])}\n  passes on ${got}${existsSync(join(home, 'owned.txt')) ? '\n  and ran part of it as a command' : ''}`)
    rmSync(join(home, 'owned.txt'), { force: true })
  }
}

const address = new URL(execFileSync(app, ['serve'], { env, encoding: 'utf8' }).trim())
const socket = new WebSocket(`ws://${address.host}/_heddle/socket?${address.hash.slice(1)}`, { headers: { origin: address.origin } })
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = e => fail(new Error(`no connection: ${e.message}`)) })
const waiting = new Map()
const shown = new Map()
socket.binaryType = 'arraybuffer'
socket.onmessage = ({ data }) => {
  if (typeof data !== 'string') {
    const id = new DataView(data).getUint32(0)
    return shown.set(id, (shown.get(id) ?? '') + Buffer.from(data, 4).toString())
  }
  const m = JSON.parse(data)
  if (m.id) (m.error === undefined ? waiting.get(m.id).done(m.ok) : waiting.get(m.id).fail(new Error(m.error)))
}
let next = 0
const call = (cmd, args) => new Promise((done, fail) => { waiting.set(++next, { done, fail }); socket.send(JSON.stringify({ id: next, cmd, args })) })

let bad = 0
try {
  await call('project.open', { text: repo })
  for (const [name, { task, role = '' }] of Object.entries(cases)) {
    try {
      const t = await call('thread.create', { project: repo, task, role, agent: 'claude', isolate: false, options: {}, cols: 100, rows: 30 })
      const file = join(seen, `${t.id}.json`)
      for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise(r => setTimeout(r, 100))
      if (!existsSync(file)) {
        // Only now: an open terminal may be what gets the agent going.
        await call('heddle.attach', { id: t.pty })
        await new Promise(r => setTimeout(r, 1000))
        assert.fail(`the agent did not start${existsSync(file) ? ' until its terminal was opened' : ''}. Its terminal: ${JSON.stringify(shown.get(t.pty))}`)
      }
      const got = JSON.parse(readFileSync(file, 'utf8'))
      assert.equal(got.at(-1), task)
      if (role) assert.ok(got.includes(role), `instructions arrived as ${JSON.stringify(got)}`)
      assert.ok(!existsSync(join(repo, 'owned.txt')), 'part of the text was run as a command')
      console.log(`ok  ${name}`)
    } catch (e) {
      bad++
      const ran = existsSync(join(repo, 'owned.txt'))
      console.log(`BAD ${name}${ran ? ' (part of the text was run as a command)' : ''}\n${e.message}`)
    }
    rmSync(join(repo, 'owned.txt'), { force: true })
  }
} finally {
  socket.close()
  execFileSync(app, ['quit'], { env, stdio: 'inherit' })
  try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* Windows may still hold a file. */ }
}
if (bad) { console.log(`${bad} of ${Object.keys(cases).length} failed`); process.exit(1) }
console.log('all passed')
process.exit(0)
