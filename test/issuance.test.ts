import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { Server } from 'node:http'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import type { PDFPage } from 'pdf-lib'
import puppeteer from 'puppeteer-core'
import { createServer } from 'vite'
import viteConfig, { apiProxy } from '../vite.config.ts'
import { createApp } from '../server/app.ts'
import { startLocalWorker } from '../server/bulk.ts'
import { findBrowser, localKeys } from '../server/local.ts'
import { renderPdf } from '../server/pdf.ts'
import { openStore } from '../server/store.ts'

const jsQR: typeof import('jsqr').default = createRequire(import.meta.url)('jsqr')

function readEmbeddedQr(page: PDFPage) {
  const resources = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)
  if (!resources) return null
  for (const key of resources.keys()) {
    const stream = resources.lookup(key)
    if (!(stream instanceof PDFRawStream) || stream.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue
    const width = stream.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()
    const height = stream.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber()
    const pixels = decodePDFRawStream(stream).decode()
    const channels = pixels.length / (width * height)
    if (![1, 3].includes(channels)) continue
    const rgba = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      const offset = i * channels
      rgba.set([pixels[offset], pixels[offset + (channels === 3 ? 1 : 0)], pixels[offset + (channels === 3 ? 2 : 0)], 255], i * 4)
    }
    const code = jsQR(rgba, width, height)
    if (code) return code.data
  }
  return null
}

test('single issuance, PDF verification, and revocation', { timeout: 100_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'certify-test-'))
  const path = join(folder, 'test.sqlite')
  const keyPath = join(folder, 'key.pem')
  const pdfPath = join(folder, 'certificate.pdf')
  const csvPath = join(folder, 'recipients.csv')
  const store = openStore(path)
  let server: Server | undefined
  t.after(async () => {
    const listener = server
    if (listener?.listening) {
      await new Promise(resolve => {
        listener.close(resolve)
        listener.closeAllConnections()
      })
    }
    store.close()
    for (const file of [path, path + '-wal', path + '-shm', keyPath, pdfPath, csvPath]) {
      if (existsSync(file)) rmSync(file)
    }
    rmdirSync(folder)
  })
  const browser = findBrowser()
  const keys = localKeys(keyPath)
  assert.equal(localKeys(keyPath).publicKey.export({ type: 'spki', format: 'pem' }),
    keys.publicKey.export({ type: 'spki', format: 'pem' }))
  const actors: NonNullable<Parameters<typeof createApp>[0]['actors']> = new Map([
    ['north', { id: 'issuer-1', organizationId: 'north', issuer: 'Northlight Learning' }],
    ['south', { id: 'issuer-2', organizationId: 'south', issuer: 'Southlight Learning' }],
    ['administrator', { id: 'admin-1', role: 'platform-admin' }],
  ])
  const app = createApp({
    store, actors, keys, publicOrigin: 'http://localhost:5173',
    render: (doc, url, template) => doc.eventName === 'Force renderer failure'
      ? Promise.reject(new Error('Synthetic renderer failure')) : renderPdf(doc, url, browser, template),
    generateTemplate: async () => ({ name: 'Invalid model output', html: '<script></script>', css: '' }),
    createIssuerUser: async (email) => {
      assert.equal(email, 'issuer@southwind.example')
      return 'f1111111-2222-4333-8444-555555555555'
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port

  const call = (path: string, options?: RequestInit) => fetch(base + path, options)
  const issue = (token: string, details: object, key = 'issue-test') => call('/documents', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(details),
  })
  const authorized = (token: string, method = 'GET') => ({ method, headers: { Authorization: 'Bearer ' + token } })
  const post = (path: string, token: string, body: object, key?: string) => call(path, {
    method: 'POST', headers: {
      ...authorized(token).headers, 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }),
    }, body: JSON.stringify(body),
  })
  const check = (id: string, pdf: Uint8Array) => {
    const body = new FormData()
    body.set('documentId', id)
    body.set('pdf', new Blob([Uint8Array.from(pdf)], { type: 'application/pdf' }), 'certificate.pdf')
    return call('/verify/file', { method: 'POST', body })
  }
  const details = { recipientName: 'Avery Chen & Riley Stone '.repeat(4).trim(), eventName: 'Design Fundamentals Workshop' }
  assert.equal((await call('/session', authorized('north'))).status, 200)
  assert.equal((await issue('invalid', details)).status, 401)
  assert.equal((await issue('north', { ...details, recipientName: '' })).status, 400)
  const issued = await issue('north', details)
  assert.equal(issued.status, 201)
  const document = await issued.json()
  const id = document.documentId
  const route = '/documents/' + id
  assert.equal(document.status, 'active')
  assert.equal((await (await issue('north', details)).json()).documentId, id)
  assert.equal((await issue('north', { ...details, eventName: 'Different Event' })).status, 409)
  assert.deepEqual(await (await call('/documents', authorized('south'))).json(), [])
  for (const suffix of ['', '/download', '/audit', '/revoke']) {
    assert.equal((await call(route + suffix, authorized('south', suffix === '/revoke' ? 'PATCH' : 'GET'))).status, 404)
  }
  assert.equal((await call(route + '/download')).status, 401)

  const download = await call(route + '/download', authorized('north'))
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-type'), 'application/pdf')
  const pdf = await download.bytes()
  const editable = await PDFDocument.load(pdf)
  assert.equal(editable.getPageCount(), 1)
  const [page] = editable.getPages()
  assert.ok(page.getWidth() > page.getHeight())
  assert.equal(readEmbeddedQr(page), 'http://localhost:5173/verify/' + id)
  page.drawText('Edited copy', { x: 40, y: 40 })
  const altered = await editable.save()
  assert.equal(readEmbeddedQr((await PDFDocument.load(altered)).getPages()[0]), 'http://localhost:5173/verify/' + id)
  const publicResponse = await call('/verify/' + id)
  assert.equal(publicResponse.status, 200)
  const summary = await publicResponse.json()
  assert.deepEqual(Object.keys(summary).sort(), ['documentId', 'documentType', 'issuedAt', 'issuer', 'status'])
  assert.equal(summary.status, 'active')
  assert.equal((await (await check(id, pdf)).json()).integrity, 'authentic')
  const modified = await (await check(id, altered)).json()
  assert.equal(modified.integrity, 'mismatch')
  assert.equal(modified.status, 'active')
  assert.equal((await check('unknown', pdf)).status, 404)
  assert.equal((await call('/verify/unknown')).status, 404)
  assert.equal((await check(id, Buffer.from('bad file'))).status, 400)
  assert.equal((await check(id, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413)

  for (let attempt = 0; attempt < 2; attempt++) {
    const revoked = await call(route + '/revoke', authorized('north', 'PATCH'))
    assert.equal(revoked.status, 200)
    assert.equal((await revoked.json()).status, 'revoked')
  }
  assert.equal((await (await call('/verify/' + id)).json()).status, 'revoked')
  const revokedFile = await (await check(id, pdf)).json()
  assert.equal(revokedFile.status, 'revoked')
  assert.equal(revokedFile.integrity, 'authentic')
  const audit = await (await call(route + '/audit', authorized('north'))).json()
  assert.deepEqual(audit.map((entry: { action: string }) => entry.action), ['issued', 'revoked'])
  const reopened = openStore(path)
  try {
    assert.ok(reopened.get(id)?.revoked_at)
  } finally {
    reopened.close()
  }

  await t.test('admin approvals require a platform administrator', async () => {
    const approval = {
      organizationId: 'northlight', name: 'Northlight Learning', subject: 'e887c151-1016-4129-9251-c421bab64223',
    }
    assert.equal((await post('/admin/issuers', 'north', approval)).status, 403)
    assert.equal((await call('/admin/issuers', authorized('north'))).status, 403)
    assert.equal((await call('/documents', authorized('administrator'))).status, 403)
    assert.equal((await post('/admin/issuers', 'administrator', approval)).status, 201)
    const listed = await call('/admin/issuers', authorized('administrator'))
    assert.equal(listed.status, 200)
    assert.deepEqual(await listed.json(), [{ ...approval, status: 'active' }])
    const disabled = await call('/admin/issuers/' + approval.subject, {
      ...authorized('administrator'), method: 'PATCH',
      headers: { ...authorized('administrator').headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'inactive' }),
    })
    assert.equal(disabled.status, 200)
    assert.equal((await disabled.json()).status, 'inactive')
    const restored = await call('/admin/issuers/' + approval.subject, {
      ...authorized('administrator'), method: 'PATCH',
      headers: { ...authorized('administrator').headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    })
    assert.equal(restored.status, 200)
    assert.equal((await restored.json()).status, 'active')
    assert.equal((await call('/admin/issuers/' + approval.subject, {
      ...authorized('north'), method: 'PATCH',
      headers: { ...authorized('north').headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'inactive' }),
    })).status, 403)
    assert.equal((await post('/admin/issuers', 'administrator', { ...approval, organizationId: 'other-org' })).status, 409)
    assert.equal((await post('/admin/issuers', 'administrator', {
      organizationId: 'southwind', name: 'Southwind Academy', email: 'issuer@southwind.example', password: 'short',
    })).status, 400)
    const emailRes = await post('/admin/issuers', 'administrator', {
      organizationId: 'southwind', name: 'Southwind Academy', email: 'Issuer@Southwind.Example', password: 'ValidPassword123!',
    })
    assert.equal(emailRes.status, 201)
    assert.equal((await emailRes.json()).subject, 'f1111111-2222-4333-8444-555555555555')
  })

  await t.test('template versions, preview validation, and CSV job retries', async () => {
    const [gallery] = await (await call('/templates', authorized('north'))).json()
    const draft = { ...gallery, name: 'Workshop completion', fields: ['course_code'],
      html: gallery.html.replace('<h2>', '<p>{{course_code}}</p><h2>') }
    const invalid = [
      { ...draft, html: draft.html.replace('<h2>', '<h2 onclick="alert(1)">') },
      { ...draft, css: "article{background-image:url('https://example.test/a.png')}" },
      { ...draft, css: '@import "https://example.test/b.css";' },
      { ...draft, html: draft.html.replace('{{qr_code}}', 'https://example.test/qr.png') },
      { ...draft, html: draft.html.replace('{{course_code}}', '{{unknown}}') },
    ]
    for (const payload of invalid) assert.equal((await post('/templates/preview', 'north', payload)).status, 400)
    const preview = await post('/templates/preview', 'north', draft)
    assert.equal(preview.status, 200)
    assert.match((await preview.json()).html, /Sample course code/)
    assert.equal((await post('/templates/generate', 'north', { prompt: 'Use teal typography' })).status, 400)

    const create = await post('/templates', 'north', draft)
    assert.equal(create.status, 201)
    const saved = await create.json()
    const route = '/templates/' + saved.templateId
    assert.equal((await call(route, authorized('south'))).status, 404)
    const second = await post(route + '/versions', 'north', { ...draft, name: 'Updated layout', baseVersion: 1 })
    assert.equal(second.status, 201)
    assert.equal((await second.json()).version, 2)
    assert.equal((await post(route + '/versions', 'north', { ...draft, baseVersion: 1 })).status, 409)
    assert.equal(store.template('north', saved.templateId, 1)?.name, saved.name)
    const invalidLayout = await (await post('/templates', 'north', {
      ...gallery, name: 'Oversized certificate', css: 'article { height: 9999px; }',
    })).json()
    const layoutResponse = await issue('north', { ...details, templateId: invalidLayout.templateId }, 'layout-check')
    assert.equal(layoutResponse.status, 422)
    assert.match((await layoutResponse.json()).error, /printable area/)

    const bulkInput = {
      csv: 'full_name,workshop,course\n"River, Alex",Workshop,RD-100\nSky Reed,Force renderer failure,RD-101',
      mapping: { recipientName: 'full_name', eventName: 'workshop', course_code: 'course' },
      templateId: saved.templateId, templateVersion: 1,
    }
    assert.equal((await post('/documents/bulk', 'north', { ...bulkInput, mapping: {} }, 'invalid')).status, 400)
    const created = await post('/documents/bulk', 'north', bulkInput, 'batch-1')
    assert.equal(created.status, 202)
    const { batchId } = await created.json()
    const batchPath = '/batches/' + batchId
    assert.equal((await call(batchPath, authorized('south'))).status, 404)
    assert.equal((await (await call(batchPath, authorized('north'))).json()).status, 'processing')
    assert.equal((await (await post('/documents/bulk', 'north', bulkInput, 'batch-1')).json()).batchId, batchId)
    assert.equal((await post('/documents/bulk', 'north', { ...bulkInput, csv: bulkInput.csv.replace('Sky', 'Jamie') }, 'batch-1')).status, 409)

    await Promise.all([0, 0].map(rowId => app.locals.bulk.process({ batchId, rowId })))
    await app.locals.bulk.process({ batchId, rowId: 0 })
    await assert.rejects(app.locals.bulk.process({ batchId, rowId: 1 }), /Synthetic renderer failure/)
    await app.locals.bulk.process({ batchId, rowId: 1 }, { exhausted: true })
    const progress = await (await call(batchPath, authorized('north'))).json()
    assert.equal(progress.status, 'complete')
    assert.equal(progress.completed, 1)
    assert.equal(progress.failed, 1)
    assert.equal((await (await call('/documents', authorized('north'))).json())
      .filter((doc: { recipientName: string }) => doc.recipientName === 'River, Alex').length, 1)
  })

  await t.test('issuer and public verifier screens work in Chromium', async t => {
    writeFileSync(pdfPath, pdf)
    writeFileSync(csvPath, '\nrecipientName,eventName\nJordan Example,CSV Workshop')
    t.after(startLocalWorker(store, app.locals.bulk))
    const vite = await createServer({
      ...viteConfig,
      configFile: false,
      server: {
        host: '127.0.0.1', port: 0, ws: false,
        proxy: { '/api': { ...apiProxy, target: base } },
      },
    })
    t.after(() => vite.close())
    await vite.listen()
    const chromium = await puppeteer.launch({ executablePath: browser, headless: true })
    t.after(() => chromium.close())
    const page = await chromium.newPage()
    const origin = vite.resolvedUrls?.local[0]
    assert.ok(origin)
    await page.goto(new URL('/workspace', origin).href)
    await page.locator('input[name="token"]').fill('north')
    await page.locator('button ::-p-text(Sign in)').click()
    await page.locator('button ::-p-text(Template studio)').click()
    await page.waitForSelector('.monaco-editor')
    const sandbox = await page.waitForSelector('iframe[title="Certificate preview"]')
    assert.ok(sandbox)
    assert.equal(await sandbox.evaluate(frame => frame.getAttribute('sandbox')), '')
    await page.locator('button ::-p-text(Save as new template)').click()
    await page.waitForFunction(() => [...document.querySelectorAll('main p[role="status"]')].some(node => node.textContent.includes('Saved Classic achievement')))
    await page.locator('button ::-p-text(Single issuance)').click()
    await page.locator('input[name="recipientName"]').fill('Morgan Avery')
    await page.locator('input[name="eventName"]').fill('Illustration Workshop')
    await page.locator('button ::-p-text(Issue certificate)').click()
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('Certificate issued.'))
    await page.locator('input[name="certificateId"]').fill(id)
    await page.locator('button ::-p-text(Find certificate)').click()
    const lookup = await page.waitForSelector('ul[aria-label="Certificate lookup result"]')
    assert.ok(lookup)
    assert.match(await lookup.evaluate(element => element.textContent), /Avery Chen/)
    await page.locator('button ::-p-text(Clear result)').click()
    await page.locator('button ::-p-text(Bulk issuance)').click()
    const csvInput = await page.waitForSelector('input[type="file"]')
    assert.ok(csvInput)
    await csvInput.uploadFile(csvPath)
    await page.waitForFunction(() => document.querySelector('select[required]')?.value === 'recipientName')
    await page.locator('button ::-p-text(Queue certificates)').click()
    await page.waitForFunction(() => [...document.querySelectorAll('main p[role="status"]')]
      .some(node => node.textContent.includes('1 issued, 0 failed, 1 total')))
    await page.locator('a ::-p-text(Verification page)').click()
    await page.waitForSelector('input[type="file"]')
    assert.match(await page.$eval('main dl', element => element.textContent), /Active/)

    await page.goto(new URL('/verify/' + id, origin).href)
    const upload = await page.waitForSelector('input[type="file"]')
    assert.ok(upload)
    await upload.uploadFile(pdfPath)
    assert.deepEqual(await upload.evaluate(element => Array.from(element.files ?? [], file => file.name)), ['certificate.pdf'])
    await page.locator('button ::-p-text(Check PDF integrity)').click()
    const outcome = await page.waitForFunction(() =>
      [...document.querySelectorAll('main p[role="alert"], main p[role="status"]')]
        .map(element => element.textContent.trim())
        .find(text => text && text !== 'Checking certificate…'), { timeout: 8000 })
    assert.equal(await outcome.jsonValue(), 'Authentic PDF · revoked')
  })
})
