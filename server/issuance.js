import { createHash, randomUUID } from 'node:crypto'
import { gallery, InvalidInput } from './templates.js'
import { LayoutError } from './layout-error.js'

export const maxPdfBytes = 4 * 1024 * 1024
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
export const validKey = key => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(key)

export async function selectTemplate(store, organizationId, input = {}) {
  const templateId = input?.templateId ?? gallery[0].templateId
  const version = input?.templateVersion ?? 1
  if (typeof templateId !== 'string' || !validKey(templateId) || !Number.isSafeInteger(version) || version < 1) {
    throw new InvalidInput('Select a valid template version.')
  }
  const template = gallery.find(item => item.templateId === templateId && item.version === version) ??
    await store.template(organizationId, templateId, version)
  if (!template) throw new InvalidInput('Template version is unavailable.')
  return template
}

export function issuanceData(input, template) {
  const readField = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : ''
  const recipientName = readField(input?.recipientName, 100)
  const eventName = readField(input?.eventName, 120)
  if (!recipientName || !eventName) throw new InvalidInput('Enter a recipient (up to 100 characters) and event (up to 120 characters).')
  const fields = Object.fromEntries(template.fields.map(field => {
    const value = readField(input?.fields?.[field], 120)
    if (!value) throw new InvalidInput(`Enter a value for ${field} (up to 120 characters).`)
    return [field, value]
  }))
  return { recipientName, eventName, fields, templateId: template.templateId, templateVersion: template.version }
}

export function createIssuer({ store, render, publicOrigin, signPdf }) {
  return async function issue(actor, key, data, template) {
    const fingerprint = hash(JSON.stringify(data))
    const conflict = () => Object.assign(new Error('That request key was already used with different certificate details.'), { status: 409 })
    const outcome = (row, created) => {
      const existing = JSON.parse(row.body)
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
    const candidate = {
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
    document.digestHex = hash(pdf)
    Object.assign(document, await signPdf(pdf, document.digestHex))
    const { row, created } = await store.issue(document, pdf, actor, key)
    return outcome(row, created)
  }
}
