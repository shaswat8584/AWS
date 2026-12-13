import { randomUUID, sign, verify } from 'node:crypto'
import express from 'express'
import multer from 'multer'
import { createIssuer, hash, issuanceData, maxPdfBytes, selectTemplate, validKey } from './issuance.js'
import { createBulk, startLocalWorker } from './bulk.js'
import { gallery, InvalidInput, validateTemplate } from './templates.js'
import { prepareHtml } from './pdf.js'

const upload = multer({ limits: { fileSize: maxPdfBytes, files: 1, fields: 1, parts: 3 } })
const status = row => row.revoked_at ? 'revoked' : 'active'
const lookup = row => {
  const { documentId, issuer, issuedAt, documentType = 'Certificate of Achievement' } = JSON.parse(row.body)
  return { documentId, issuer, issuedAt, documentType, status: status(row) }
}
const privateRecord = row => {
  const { recipientName, eventName } = JSON.parse(row.body)
  return { ...lookup(row), recipientName, eventName, revokedAt: row.revoked_at }
}
const fail = (res, code, message) => res.status(code).json({ error: message })

export function createApp({ store, actors, keys, render, publicOrigin, resolveActor, publish,
  generateTemplate, localWorker = false, singleIssuance = true,
  signPdf = pdf => ({ signature: sign('sha256', pdf, keys.privateKey).toString('base64') }),
  verifyPdf = (pdf, document) => verify('sha256', pdf, keys.publicKey, Buffer.from(document.signature, 'base64')),
}) {
  const app = express()
  const issue = createIssuer({ store, render, publicOrigin, signPdf })
  const bulk = createBulk({ store, issue, publish: publish ?? (() => {}) })
  app.locals.bulk = bulk
  if (localWorker) app.locals.stopWorker = startLocalWorker(store, bulk)
  app.disable('x-powered-by')
  app.use(express.json({ limit: '210kb' }))
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  async function authenticate(req, res, next) {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    const actor = token && (resolveActor ? await resolveActor(token) : actors.get(token))
    if (!actor) return fail(res, 401, 'Sign in as an authorized issuer.')
    req.actor = actor
    next()
  }

  const authorize = [authenticate, (req, res, next) => {
    if (req.actor.role === 'platform-admin') return fail(res, 403, 'Issuer access is required.')
    next()
  }]

  async function owned(req, res, next) {
    const row = await store.get(req.params.id)
    if (!row || row.organization_id !== req.actor.organizationId) return fail(res, 404, 'Certificate not found.')
    req.document = row
    next()
  }

  app.get('/session', authenticate, (req, res) => res.json({ issuer: req.actor.issuer, role: req.actor.role ?? 'issuer' }))
  app.post('/admin/issuers', authenticate, async (req, res) => {
    if (req.actor.role !== 'platform-admin') return fail(res, 403, 'Platform administrator access is required.')
    const { organizationId, name, subject } = req.body ?? {}
    if (typeof organizationId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(organizationId) ||
      typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
      typeof subject !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(subject)) {
      throw new InvalidInput('Enter an organization slug, display name, and Cognito user subject.')
    }
    if (!await store.approveIssuer(organizationId, name.trim(), subject, req.actor.id)) {
      return fail(res, 409, 'That subject or organization already has different approval details.')
    }
    return res.status(201).json({ organizationId, name: name.trim(), subject })
  })
  app.get('/templates', authorize, async (req, res) => {
    res.json([...gallery, ...await store.templates(req.actor.organizationId)])
  })
  app.post('/templates/preview', authorize, async (req, res) => {
    const template = validateTemplate(req.body)
    const document = {
      recipientName: 'Avery Chen', eventName: 'Design Fundamentals Workshop', issuer: req.actor.issuer,
      issuedAt: new Date().toISOString(), documentId: 'SAMPLE-CERTIFICATE',
      fields: Object.fromEntries(template.fields.map(field => [field, 'Sample ' + field.replaceAll('_', ' ')])),
    }
    res.json({ html: await prepareHtml(template, document, new URL('/verify/', publicOrigin).href) })
  })
  app.post('/templates/generate', authorize, async (req, res) => {
    if (!generateTemplate) return fail(res, 503, 'AI drafting is unavailable. You can edit a gallery template.')
    const prompt = req.body?.prompt
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1500) {
      return fail(res, 400, 'Enter a design prompt of up to 1,500 characters.')
    }
    res.json(validateTemplate(await generateTemplate(prompt.trim())))
  })
  app.get('/templates/:id', authorize, async (req, res) => {
    const { id } = req.params
    const template = gallery.find(item => item.templateId === id) ?? await store.template(req.actor.organizationId, id)
    return template ? res.json(template) : fail(res, 404, 'Template not found.')
  })
  app.post('/templates', authorize, async (req, res) => {
    const template = { ...validateTemplate(req.body), templateId: randomUUID() }
    res.status(201).json(await store.saveTemplate(req.actor.organizationId, template, 0))
  })
  app.post('/templates/:id/versions', authorize, async (req, res) => {
    const base = req.body?.baseVersion
    if (!Number.isSafeInteger(base) || base < 1) throw new InvalidInput('Select a valid base version.')
    const org = req.actor.organizationId
    const previous = await store.template(org, req.params.id, base)
    if (!previous) return fail(res, 404, 'Template version not found.')
    const template = { ...validateTemplate(req.body), templateId: previous.templateId }
    const saved = await store.saveTemplate(org, template, base)
    return saved ? res.status(201).json(saved) : fail(res, 409, 'A newer version exists. Select it and try again.')
  })
  app.get('/documents', authorize, async (req, res) => {
    res.json((await store.list(req.actor.organizationId)).map(privateRecord))
  })
  app.post('/documents', authorize, async (req, res) => {
    if (!singleIssuance) return fail(res, 404, 'Route not found.')
    const key = req.get('Idempotency-Key')
    if (!validKey(key) || key.startsWith('bulk_')) throw new InvalidInput('A valid idempotency key is required.')
    const template = await selectTemplate(store, req.actor.organizationId, req.body)
    const { row, created } = await issue(req.actor, key, issuanceData(req.body, template), template)
    res.status(created ? 201 : 200).json(privateRecord(row))
  })
  app.post('/documents/bulk', authorize, async (req, res) => {
    const batchId = await bulk.submit(req.actor, req.get('Idempotency-Key'), req.body ?? {})
    res.status(202).json({ batchId })
  })
  app.get('/batches/:id', authorize, async (req, res) => {
    const progress = await bulk.progress(req.actor, req.params.id)
    return progress ? res.json(progress) : fail(res, 404, 'Batch not found.')
  })

  app.get('/documents/:id', authorize, owned, (req, res) => res.json(privateRecord(req.document)))
  app.get('/documents/:id/download', authorize, owned, async (req, res) => {
    const pdf = store.readPdf ? await store.readPdf(req.document) : req.document.pdf
    res.attachment(`certify-${req.document.id}.pdf`).send(Buffer.from(pdf))
  })
  app.patch('/documents/:id/revoke', authorize, owned, async (req, res) => {
    res.json(privateRecord(await store.revoke(req.document.id, req.actor, new Date().toISOString())))
  })
  app.get('/documents/:id/audit', authorize, owned, async (req, res) => res.json(await store.audit(req.document.id)))

  app.get('/verify/:id', async (req, res) => {
    const row = await store.get(req.params.id)
    return row ? res.json(lookup(row)) : fail(res, 404, 'Certificate not found.')
  })
  app.post('/verify/file', upload.single('pdf'), async (req, res) => {
    if (typeof req.body?.documentId !== 'string' || !req.file ||
      req.file.buffer.subarray(0, 5).toString() !== '%PDF-') return fail(res, 400, 'Provide a certificate ID and PDF.')
    const row = await store.get(req.body.documentId)
    if (!row) return fail(res, 404, 'Certificate not found.')
    const document = JSON.parse(row.body)
    if (hash(req.file.buffer) !== document.digestHex) return res.json({ ...lookup(row), integrity: 'mismatch' })
    if (!await verifyPdf(req.file.buffer, document)) {
      return fail(res, 503, 'Signature verification is unavailable.')
    }
    return res.json({ ...lookup(row), integrity: 'authentic' })
  })
  app.use((req, res) => fail(res, 404, 'Route not found.'))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof multer.MulterError || error.status === 413) {
      return fail(res, error.code === 'LIMIT_FILE_SIZE' || error.status === 413 ? 413 : 400, 'Invalid or oversized upload.')
    }
    if (error instanceof InvalidInput || error.status === 409 || error.status === 422) return fail(res, error.status, error.message)
    if (error.status === 400) return fail(res, 400, 'Invalid request.')
    console.error('Certify API request failed', error.name, error.code ?? '')
    return fail(res, 503, 'The service is temporarily unavailable.')
  })
  return app
}
