import { createHash, randomUUID } from 'node:crypto'
import { gallery, InvalidInput } from './templates.ts'
import { LayoutError } from './layout-error.ts'
import { inputRecord } from './types.ts'
import type { CertificateData, CertifyStore, DocumentRow, IssueCertificate, PendingDocument,
  RenderPdf, SignedDocument, SignPdf, Template } from './types.ts'

export const maxPdfBytes = 4 * 1024 * 1024
export const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const validKey = (key: unknown): key is string => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(key)

export async function selectTemplate(store: Pick<CertifyStore, 'template'>, organizationId: string, input?: unknown) {
  const body = inputRecord(input)
  const templateId = body.templateId ?? gallery[0].templateId
  const version = body.templateVersion ?? 1
  if (!validKey(templateId) || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new InvalidInput('Select a valid template version.')
  }
  const template = gallery.find(item => item.templateId === templateId && item.version === version) ??
    await store.template(organizationId, templateId, version)
  if (!template) throw new InvalidInput('Template version is unavailable.')
  return template
}

export function issuanceData(input: unknown, template: Template): CertificateData {
  const body = inputRecord(input)
  const customFields = inputRecord(body.fields)
  const readField = (value: unknown, max: number) => typeof value === 'string' && value.trim().length <= max ? value.trim() : ''
  const recipientName = readField(body.recipientName, 100)
  const eventName = readField(body.eventName, 120)
  if (!recipientName || !eventName) throw new InvalidInput('Enter a recipient (up to 100 characters) and event (up to 120 characters).')
  const fields = Object.fromEntries(template.fields.map(field => {
    const value = readField(customFields[field], 120)
    if (!value) throw new InvalidInput(`Enter a value for ${field} (up to 120 characters).`)
    return [field, value]
  }))
  return { recipientName, eventName, fields, templateId: template.templateId, templateVersion: template.version }
}

interface IssuerOptions {
  store: Pick<CertifyStore, 'findRequest' | 'reserveIssue' | 'saveArtifact' | 'issue'>
  render: RenderPdf
  publicOrigin: string | URL
  signPdf: SignPdf
}

export function createIssuer({ store, render, publicOrigin, signPdf }: IssuerOptions): IssueCertificate {
  return async function issue(actor, key, data, template) {
    const fingerprint = hash(JSON.stringify(data))
    const conflict = () => Object.assign(new Error('That request key was already used with different certificate details.'), { status: 409 })
    const outcome = (row: DocumentRow, created: boolean) => {
      const existing = JSON.parse(row.body) as Pick<SignedDocument, 'recipientName' | 'eventName'> &
        Partial<Pick<SignedDocument, 'fingerprint'>>
      const previousFingerprint = existing.fingerprint ?? hash(JSON.stringify({
        recipientName: existing.recipientName, eventName: existing.eventName, fields: {},
        templateId: gallery[0].templateId, templateVersion: 1,
      }))
      if (previousFingerprint !== fingerprint) {
        throw conflict()
      }
      return { row, created }
    }
    const previous = await store.findRequest(actor.organizationId, key)
    if (previous) return outcome(previous, false)
    const candidate: PendingDocument = {
      ...data, documentId: randomUUID(), fingerprint, issuer: actor.issuer, issuedAt: new Date().toISOString(),
      documentType: data.templateId === 'achievement' ? 'Certificate of Achievement' :
        data.templateId === 'recognition' ? 'Certificate of Recognition' : 'Certificate',
    }
    const document = store.reserveIssue ? await store.reserveIssue(actor, key, candidate) : candidate
    if (document.fingerprint !== fingerprint) throw conflict()
    const { documentId } = document
    const rendered = await render(document, new URL('/verify/' + documentId, publicOrigin).href, template)
    if (rendered.length > maxPdfBytes) throw new LayoutError('Certificate exceeds the verification upload limit.')
    const pdf = store.saveArtifact ? await store.saveArtifact(documentId, rendered, hash(rendered)) : rendered
    const digestHex = hash(pdf)
    const signedDocument = { ...document, digestHex, ...await signPdf(pdf, digestHex) }
    const { row, created } = await store.issue(signedDocument, pdf, actor, key)
    return outcome(row, created)
  }
}
