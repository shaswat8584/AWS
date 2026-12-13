import type { ApprovedIssuer, AuditEvent, BatchJob, Template } from '../server/types.ts'
export type { ApprovedIssuer, Template, TemplateDraft } from '../server/types.ts'

export function templateKey(template: Template) {
  return `${template.templateId}:${template.version}`
}

export type Actor = { role: 'issuer'; issuer: string } | { role: 'platform-admin' }
export type Session = Actor & { token: string }
export type CertificateStatus = 'active' | 'revoked'
export type FileIntegrity = 'authentic' | 'mismatch'

export interface PublicCertificate {
  documentId: string
  issuer: string
  issuedAt: string
  documentType: string
  status: CertificateStatus
}

export interface IssuedCertificate extends PublicCertificate {
  recipientName: string
  eventName: string
  revokedAt?: string | null
}

export type AuditRow = AuditEvent

export interface BatchProgress {
  batchId: string
  total: number
  completed: number
  failed: number
  status: 'processing' | 'complete'
  rows: Array<Pick<BatchJob, 'state' | 'documentId' | 'errorCode'> & { row: number }>
}
