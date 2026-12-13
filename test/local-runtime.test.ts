import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseBulk } from '../server/bulk.ts'
import { gallery } from '../server/templates.ts'

const recipients = (count: number) => [
  '', 'recipientName,eventName',
  ...Array.from({ length: count }, (_, index) => `\nAvery ${index + 1},Design Workshop`),
].join('\n')

test('CSV row limits apply to every data row after blank lines are removed', () => {
  const rows = parseBulk({ csv: recipients(20) }, gallery[0])
  assert.deepEqual(rows.map(row => row.recipientName), Array.from({ length: 20 }, (_, index) => `Avery ${index + 1}`))
  assert.throws(() => parseBulk({ csv: recipients(21) }, gallery[0]), /1–20 data rows/)
})

test('local API exits with an error and withholds its issuer token if the port is occupied', { timeout: 10_000 }, async t => {
  const occupied = createServer()
  try {
    occupied.listen(4310, '127.0.0.1')
    await once(occupied, 'listening')
    t.after(() => new Promise(resolve => occupied.close(resolve)))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error) || error.code !== 'EADDRINUSE') throw error
  }

  const dataDir = mkdtempSync(join(tmpdir(), 'certify-bind-test-'))
  t.after(() => {
    for (const file of ['signing-key.pem', 'certify.sqlite', 'certify.sqlite-wal', 'certify.sqlite-shm']) {
      rmSync(join(dataDir, file), { force: true })
    }
    rmdirSync(dataDir)
  })
  const child = spawn(process.execPath, ['server/index.ts'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, CERTIFY_DATA_DIR: dataDir, CERTIFY_PUBLIC_ORIGIN: 'http://localhost:5173' },
    signal: AbortSignal.timeout(7000),
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const [code] = await once(child, 'close')
  assert.equal(code, 1)
  assert.match(stderr, /EADDRINUSE/)
  assert.equal(stdout.includes('Local issuer token'), false)
})
