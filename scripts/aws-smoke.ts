import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { PDFDocument } from 'pdf-lib'

const { CERTIFY_LIVE_API_URL, CERTIFY_LIVE_TOKEN } = process.env
if (!CERTIFY_LIVE_API_URL || !CERTIFY_LIVE_TOKEN) {
  throw new Error('Set CERTIFY_LIVE_API_URL and CERTIFY_LIVE_TOKEN for an approved test deployment.')
}
const origin = new URL(CERTIFY_LIVE_API_URL)
if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw new Error('Use an HTTPS API origin.')
const authorization = { Authorization: 'Bearer ' + CERTIFY_LIVE_TOKEN }

interface SmokeRequest extends Omit<RequestInit, 'headers'> {
  authorized?: boolean
  expected?: number
  headers?: Record<string, string>
}

async function request(path: string, { authorized = true, expected = 200, ...options }: SmokeRequest = {}) {
  const response = await fetch(new URL(path, origin), {
    ...options, headers: { ...(authorized ? authorization : {}), ...options.headers },
    signal: AbortSignal.timeout(35_000),
  })
  assert.equal(response.status, expected, `${options.method ?? 'GET'} ${path}`)
  return response
}

const post = (path: string, body: object, expected: number) => request(path, {
  method: 'POST', expected, body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
})

async function verifyPdf(documentId: string, bytes: Uint8Array) {
  const body = new FormData()
  body.append('documentId', documentId)
  body.append('pdf', new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), 'sample.pdf')
  return (await request('/verify/file', { authorized: false, method: 'POST', body })).json()
}

const issued = await (await post('/documents', {
  recipientName: 'Avery Example', eventName: 'Certify AWS smoke test',
}, 201)).json()
const path = '/documents/' + issued.documentId
const pdf = await (await request(path + '/download')).bytes()
const lookup = await request('/verify/' + issued.documentId, { authorized: false })
assert.equal((await lookup.json()).status, 'active')
assert.equal((await verifyPdf(issued.documentId, pdf)).integrity, 'authentic')
const edited = await PDFDocument.load(pdf)
edited.getPage(0).drawText('Modified for smoke test', { x: 20, y: 20 })
assert.equal((await verifyPdf(issued.documentId, await edited.save())).integrity, 'mismatch')
await request(path + '/revoke', { method: 'PATCH' })
const result = await verifyPdf(issued.documentId, pdf)
assert.equal(result.status, 'revoked')
assert.equal(result.integrity, 'authentic')
assert.deepEqual((await (await request(path + '/audit')).json()).map((row: { action: string }) => row.action), ['issued', 'revoked'])

const batch = await (await post('/documents/bulk', { csv: 'recipientName,eventName\nRiley Example,Certify AWS batch smoke test' }, 202)).json()
let progress: { status: string, completed: number, rows: { documentId: string }[] } | undefined
for (let attempt = 0; attempt < 40; attempt++) {
  progress = await (await request('/batches/' + batch.batchId)).json()
  if (progress?.status === 'complete') break
  await setTimeout(3000)
}
assert.ok(progress, 'Expected a batch status response')
assert.equal(progress.completed, 1, 'Expected the SQS worker to issue the batch certificate')
await request('/documents/' + progress.rows[0].documentId + '/revoke', { method: 'PATCH' })
console.log('AWS smoke passed. The two fictional certificates were revoked.')
