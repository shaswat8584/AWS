import { randomUUID, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import express from 'express'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import multer from 'multer'
import { createIssuer, hash, issuanceData, maxPdfBytes, selectTemplate, validKey } from './issuance.ts'
import { createBulk, startLocalWorker } from './bulk.ts'
import { gallery, InvalidInput, validateTemplate } from './templates.ts'
import { prepareHtml } from './pdf.ts'
import { inputRecord } from './types.ts'
import type { Actor, ActorResolver, Awaitable, CertifyStore, DocumentRow, PublishJobs, RenderPdf,
  SignedDocument, SignPdf, VerifyPdf } from './types.ts'

const upload = multer({ limits: { fileSize: maxPdfBytes, files: 1, fields: 1, parts: 3 } })
const status = (row: DocumentRow) => row.revoked_at ? 'revoked' : 'active'
const lookup = (row: DocumentRow) => {
  const { documentId, issuer, issuedAt, documentType = 'Certificate of Achievement' } = JSON.parse(row.body) as SignedDocument
  return { documentId, issuer, issuedAt, documentType, status: status(row) }
}
const privateRecord = (row: DocumentRow) => {
  const { recipientName, eventName } = JSON.parse(row.body) as SignedDocument
  return { ...lookup(row), recipientName, eventName, revokedAt: row.revoked_at }
}
const fail = (res: Response, code: number, message: string) => res.status(code).json({ error: message })

declare global {
  namespace Express {
    interface Request {
      actor?: Actor
      document?: DocumentRow
    }
  }
}

function currentActor(req: Request) {
  if (!req.actor) throw new Error('Authentication middleware did not resolve an actor.')
  return req.actor
}

function currentIssuer(req: Request) {
  const actor = currentActor(req)
  if (actor.role === 'platform-admin') throw new Error('Issuer authorization middleware did not reject the administrator.')
  return actor
}

function currentDocument(req: Request) {
  if (!req.document) throw new Error('Ownership middleware did not resolve a certificate.')
  return req.document
}

interface AppOptions {
  store: CertifyStore
  actors?: ReadonlyMap<string, Actor>
  keys?: { privateKey: KeyObject; publicKey: KeyObject }
  render: RenderPdf
  publicOrigin: string | URL
  resolveActor?: ActorResolver
  publish?: PublishJobs
  generateTemplate?: (prompt: string) => Awaitable<unknown>
  createIssuerUser?: (email: string, password: string) => Promise<string>
  localWorker?: boolean
  singleIssuance?: boolean
  signPdf?: SignPdf
  verifyPdf?: VerifyPdf
}

export function createApp({ store, actors, keys, render, publicOrigin, resolveActor, publish,
  generateTemplate, createIssuerUser, localWorker = false, singleIssuance = true,
  signPdf = pdf => {
    if (!keys) throw new Error('Missing local signing key.')
    return { signature: sign('sha256', pdf, keys.privateKey).toString('base64') }
  },
  verifyPdf = (pdf, document) => {
    if (!keys) throw new Error('Missing local verification key.')
    return verify('sha256', pdf, keys.publicKey, Buffer.from(document.signature, 'base64'))
  },
}: AppOptions) {
  const app = express()
  const issue = createIssuer({ store, render, publicOrigin, signPdf })
  const bulk = createBulk({ store, issue, publish })
  app.locals.bulk = bulk
  if (localWorker) app.locals.stopWorker = startLocalWorker(store, bulk)
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS' && req.get('Origin') && req.get('Access-Control-Request-Method')) {
      return res.status(204).end()
    }
    next()
  })
  app.use(express.json({ limit: '210kb' }))
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  const authenticate: RequestHandler = async (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    const actor = token && (resolveActor ? await resolveActor(token) : actors?.get(token))
    if (!actor) return fail(res, 401, 'Sign in as an authorized issuer.')
    req.actor = actor
    next()
  }

  const authorize: RequestHandler[] = [authenticate, (req, res, next) => {
    if (currentActor(req).role === 'platform-admin') return fail(res, 403, 'Issuer access is required.')
    next()
  }]

  const owned: RequestHandler<{ id: string }> = async (req, res, next) => {
    const row = await store.get(req.params.id)
    if (!row || row.organization_id !== currentIssuer(req).organizationId) return fail(res, 404, 'Certificate not found.')
    req.document = row
    next()
  }

  app.get('/session', authenticate, (req, res) => {
    const actor = currentActor(req)
    res.json(actor.role === 'platform-admin' ? { role: actor.role } : { issuer: actor.issuer, role: actor.role ?? 'issuer' })
  })
  app.get('/admin/issuers', authenticate, async (req, res) => {
    const actor = currentActor(req)
    if (actor.role !== 'platform-admin') return fail(res, 403, 'Platform administrator access is required.')
    res.json(await store.listIssuers(actor.id))
  })
  app.post('/admin/issuers', authenticate, async (req, res) => {
    const actor = currentActor(req)
    if (actor.role !== 'platform-admin') return fail(res, 403, 'Platform administrator access is required.')
    const { organizationId, name, subject, email, password } = inputRecord(req.body)
    if (typeof organizationId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(organizationId) ||
      typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
      throw new InvalidInput('Enter an organization slug and display name.')
    }
    let resolvedSubject: string
    if (typeof subject === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(subject)) {
      resolvedSubject = subject
    } else if (typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) &&
      typeof password === 'string' && password.length >= 12 && password.length <= 128) {
      if (!createIssuerUser) return fail(res, 503, 'Cognito user creation is unavailable in local mode.')
      resolvedSubject = await createIssuerUser(email.trim().toLowerCase(), password)
    } else {
      throw new InvalidInput('Enter an issuer email and password (12+ characters), or a Cognito user subject.')
    }
    if (!await store.approveIssuer(organizationId, name.trim(), resolvedSubject, actor.id)) {
      return fail(res, 409, 'That subject or organization already has different approval details.')
    }
    return res.status(201).json({ organizationId, name: name.trim(), subject: resolvedSubject, status: 'active' })
  })
  app.patch('/admin/issuers/:subject', authenticate, async (req, res) => {
    const actor = currentActor(req)
    if (actor.role !== 'platform-admin') return fail(res, 403, 'Platform administrator access is required.')
    const { subject } = req.params
    const { status } = inputRecord(req.body)
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(subject) || (status !== 'active' && status !== 'inactive')) {
      throw new InvalidInput('Enter a valid Cognito user subject and status.')
    }
    const updated = await store.setIssuerStatus(subject, status, actor.id)
    return updated ? res.json(updated) : fail(res, 404, 'Issuer approval not found.')
  })
  app.get('/templates', authorize, async (req: Request, res: Response) => {
    res.json([...gallery, ...await store.templates(currentIssuer(req).organizationId)])
  })
  app.post('/templates/preview', authorize, async (req: Request, res: Response) => {
    const template = validateTemplate(req.body)
    const document = {
      recipientName: 'Avery Chen', eventName: 'Design Fundamentals Workshop', issuer: currentIssuer(req).issuer,
      issuedAt: new Date().toISOString(), documentId: 'SAMPLE-CERTIFICATE',
      fields: Object.fromEntries(template.fields.map(field => [field, 'Sample ' + field.replaceAll('_', ' ')])),
    }
    res.json({ html: await prepareHtml(template, document, new URL('/verify/', publicOrigin).href) })
  })
  app.post('/templates/generate', authorize, async (req: Request, res: Response) => {
    if (!generateTemplate) return fail(res, 503, 'AI drafting is unavailable. You can edit a gallery template.')
    const { prompt } = inputRecord(req.body)
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1500) {
      return fail(res, 400, 'Enter a design prompt of up to 1,500 characters.')
    }
    res.json(validateTemplate(await generateTemplate(prompt.trim())))
  })
  app.get('/templates/:id', authorize, async (req: Request<{ id: string }>, res: Response) => {
    const { id } = req.params
    const template = gallery.find(item => item.templateId === id) ?? await store.template(currentIssuer(req).organizationId, id)
    return template ? res.json(template) : fail(res, 404, 'Template not found.')
  })
  app.post('/templates', authorize, async (req: Request, res: Response) => {
    const template = { ...validateTemplate(req.body), templateId: randomUUID() }
    res.status(201).json(await store.saveTemplate(currentIssuer(req).organizationId, template, 0))
  })
  app.post('/templates/:id/versions', authorize, async (req: Request<{ id: string }>, res: Response) => {
    const { baseVersion: base } = inputRecord(req.body)
    if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 1) throw new InvalidInput('Select a valid base version.')
    const org = currentIssuer(req).organizationId
    const previous = await store.template(org, req.params.id, base)
    if (!previous) return fail(res, 404, 'Template version not found.')
    const template = { ...validateTemplate(req.body), templateId: previous.templateId }
    const saved = await store.saveTemplate(org, template, base)
    return saved ? res.status(201).json(saved) : fail(res, 409, 'A newer version exists. Select it and try again.')
  })
  app.get('/documents', authorize, async (req: Request, res: Response) => {
    res.json((await store.list(currentIssuer(req).organizationId)).map(privateRecord))
  })
  app.post('/documents', authorize, async (req: Request, res: Response) => {
    if (!singleIssuance) return fail(res, 404, 'Route not found.')
    const key = req.get('Idempotency-Key')
    if (!validKey(key) || key.startsWith('bulk_')) throw new InvalidInput('A valid idempotency key is required.')
    const actor = currentIssuer(req)
    const template = await selectTemplate(store, actor.organizationId, req.body)
    const { row, created } = await issue(actor, key, issuanceData(req.body, template), template)
    res.status(created ? 201 : 200).json(privateRecord(row))
  })
  app.post('/documents/bulk', authorize, async (req: Request, res: Response) => {
    const batchId = await bulk.submit(currentIssuer(req), req.get('Idempotency-Key'), req.body)
    res.status(202).json({ batchId })
  })
  app.get('/batches/:id', authorize, async (req: Request<{ id: string }>, res: Response) => {
    const progress = await bulk.progress(currentIssuer(req), req.params.id)
    return progress ? res.json(progress) : fail(res, 404, 'Batch not found.')
  })

  app.get('/documents/:id', authorize, owned, (req: Request, res: Response) => res.json(privateRecord(currentDocument(req))))
  app.get('/documents/:id/download', authorize, owned, async (req: Request, res: Response) => {
    const row = currentDocument(req)
    const pdf = store.readPdf ? await store.readPdf(row) : row.pdf
    if (!pdf) throw new Error('Missing certificate file.')
    res.attachment(`certify-${row.id}.pdf`).send(Buffer.from(pdf))
  })
  app.patch('/documents/:id/revoke', authorize, owned, async (req: Request, res: Response) => {
    res.json(privateRecord(await store.revoke(currentDocument(req).id, currentIssuer(req), new Date().toISOString())))
  })
  app.get('/documents/:id/audit', authorize, owned, async (req: Request, res: Response) => res.json(await store.audit(currentDocument(req).id)))

  app.get('/verify/:id', async (req, res) => {
    const row = await store.get(req.params.id)
    return row ? res.json(lookup(row)) : fail(res, 404, 'Certificate not found.')
  })
  app.post('/verify/file', upload.single('pdf'), async (req, res) => {
    const { documentId } = inputRecord(req.body)
    if (typeof documentId !== 'string' || !req.file ||
      req.file.buffer.subarray(0, 5).toString() !== '%PDF-') return fail(res, 400, 'Provide a certificate ID and PDF.')
    const row = await store.get(documentId)
    if (!row) return fail(res, 404, 'Certificate not found.')
    const document = JSON.parse(row.body) as SignedDocument
    if (hash(req.file.buffer) !== document.digestHex) return res.json({ ...lookup(row), integrity: 'mismatch' })
    if (!await verifyPdf(req.file.buffer, document)) {
      return fail(res, 503, 'Signature verification is unavailable.')
    }
    return res.json({ ...lookup(row), integrity: 'authentic' })
  })
  app.use((req, res) => fail(res, 404, 'Route not found.'))
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    const status = inputRecord(error).status
    if (error instanceof multer.MulterError || status === 413) {
      return fail(res, (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') || status === 413 ? 413 : 400,
        'Invalid or oversized upload.')
    }
    if (error instanceof InvalidInput) return fail(res, error.status, error.message)
    if (error instanceof Error && (status === 409 || status === 422)) return fail(res, status, error.message)
    if (status === 400) return fail(res, 400, 'Invalid request.')
    console.error('Certify API request failed', error instanceof Error ? error.name : 'Unknown error', inputRecord(error).code ?? '')
    return fail(res, 503, 'The service is temporarily unavailable.')
  })
  return app
}
