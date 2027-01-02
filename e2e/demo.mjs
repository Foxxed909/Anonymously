// Plays through the web page with simulated agents, the way a visitor would.
// Usage: node e2e/demo.mjs [ui/demo] [folder for the pictures in the README]
// Needs Playwright with Chromium, and `npm run demo` in ui first.
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)('playwright')
const [root = 'ui/demo', shots] = process.argv.slice(2)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
// In a folder of its own, as on GitHub Pages, so that a path from the root would be noticed.
const server = createServer((ask, answer) => {
  const file = join(root, ask.url.replace(/^\/app\/?/, '') || 'index.html')
  if (ask.url === '/frame') return answer.writeHead(200, { 'content-type': 'text/html' }).end('<body style="margin:0"><iframe src="/app/" sandbox="allow-scripts allow-forms" style="border:0;width:100vw;height:100vh;display:block"></iframe>')
  if (!ask.url.startsWith('/app/') || !existsSync(file)) return answer.writeHead(404).end()
  answer.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' }).end(readFileSync(file))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 1.5 : 1 })
page.setDefaultTimeout(9000)
const problems = []
page.on('pageerror', e => problems.push(e.message))
// Chrome mentions that a frame may not take the focus by itself. That is fine.
page.on('console', m => m.type() === 'error' && !m.text().includes('focus-without-user-activation') && problems.push(m.text()))
page.on('request', r => ![`${origin}/app/`, `${origin}/frame`, 'data:'].some(x => r.url().startsWith(x)) && problems.push(`asked for ${r.url()}`))
const shot = async name => {
  if (!shots) return
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(shots, `${name}.jpg`), type: 'jpeg', quality: 86 })
}
const go = name => page.locator('.places').getByRole('button', { name }).click()
const thread = title => page.locator('.thread', { hasText: title }).first()

try {
  await page.goto(`${origin}/app/`)
  await page.getByRole('heading', { name: /^Good/ }).waitFor()
  await page.getByRole('link', { name: 'Get the app' }).waitFor()
  if (shots) await page.addStyleTag({ content: '.demo-sign { display: none !important }' })
  await shot('home')

  await go('Agents')
  await page.getByRole('button', { name: /^Compare 3 answers/ }).click()
  await page.getByRole('button', { name: 'Check them all' }).click()
  await page.locator('.crown', { hasText: 'Passes with the smallest change' }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: 'src/search.tsx' }).click()
  await page.locator('.beside .diff').nth(2).waitFor()
  await shot('face-off')
  await page.locator('tfoot .primary').click()
  await page.locator('.confirm').getByRole('button', { name: 'Merge into main' }).click()
  await page.locator('.crown', { hasText: 'Merged' }).waitFor()
  assert.equal(await page.locator('.side .thread', { hasText: 'Show matching cities' }).count(), 1)

  await thread('Clean up the release').click()
  await shot('thread')
  await page.getByRole('button', { name: 'Allow once' }).click()
  await page.getByText('the dry run is clean').waitFor({ timeout: 15000 })

  await go('Loom')
  await shot('loom')
  await page.getByRole('button', { name: 'Cloth', exact: true }).click()
  await page.getByRole('img', { name: /^Cloth woven from 12 threads, 6 of them merged/ }).waitFor()
  await shot('cloth')

  // Something of your own, from the first word to the merge.
  await go('Home')
  await page.getByPlaceholder(/^Describe a change/).fill('Say good night')
  await page.getByRole('button', { name: 'Start thread' }).click()
  await page.getByText('This is a simulated agent').waitFor({ timeout: 20000 })
  await page.locator('.changes .file').first().waitFor()
  await go('Usage')
  await page.getByRole('img', { name: /^Cost per day/ }).waitFor()

  // On a phone, in a frame where the page may not store or save anything.
  await page.setViewportSize({ width: 390, height: 780 })
  await page.goto(`${origin}/frame`)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('heading', { name: /^Good/ }).waitFor()
  const { wide, theme } = await frame.locator(':root').evaluate(async root => {
    root.dataset.theme = 'dark'
    await new Promise(done => setTimeout(done, 50))
    return { wide: root.scrollWidth, theme: root.dataset.theme }
  })
  assert.deepEqual({ wide, theme }, { wide: 390, theme: 'mercury' })
  await frame.getByPlaceholder(/^Describe a change/).fill('Say good night')
  const [start, card, sign] = await Promise.all([frame.getByRole('button', { name: 'Start thread' }), frame.locator('.compose'), frame.locator('.demo-sign')].map(x => x.boundingBox()))
  assert.ok(start.x + start.width <= card.x + card.width, 'the button sticks out of its card')
  assert.ok(card.y > 0 && sign.y >= 780 - 42, 'the sign is not in its own strip')
  await shot('phone')
  await frame.getByRole('button', { name: 'Start thread' }).click()
  await frame.getByText('This is a simulated agent').waitFor({ timeout: 20000 })
  assert.deepEqual(problems, [])
  console.log('the demo works')
} catch (e) {
  console.error(e.message, problems)
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
