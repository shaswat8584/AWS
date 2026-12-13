import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { findBrowser, localKeys } from './local.ts'
import { renderPdf } from './pdf.ts'
import { openStore } from './store.ts'

const browser = findBrowser()
const dataDir = process.env.CERTIFY_DATA_DIR || '.certify'
const origin = new URL(process.env.CERTIFY_PUBLIC_ORIGIN || 'http://localhost:5173')
if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.href !== origin.origin + '/') {
  throw new Error('CERTIFY_PUBLIC_ORIGIN must be an HTTP(S) origin without a path or credentials.')
}
mkdirSync(dataDir, { recursive: true })
const keys = localKeys(join(dataDir, 'signing-key.pem'))
const store = openStore(join(dataDir, 'certify.sqlite'))
const token = randomBytes(24).toString('base64url')
const actors = new Map([[token, { id: 'local-issuer', organizationId: 'northlight', issuer: 'Northlight Learning' }]])
const app = createApp({
  store, actors, keys, publicOrigin: origin, localWorker: true,
  render: (doc, url, template) => renderPdf(doc, url, browser, template),
})
app.listen(4310, '127.0.0.1', error => {
  if (error) {
    app.locals.stopWorker()
    store.close()
    console.error('Certify could not start the local API:', error.message)
    process.exitCode = 1
    return
  }
  console.log('Certify local API listening on http://127.0.0.1:4310')
  console.log('Local issuer token:', token)
})
