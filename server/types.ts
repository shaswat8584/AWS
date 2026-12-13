export type Awaitable<T> = T | Promise<T>
export type Missing<T> = T | null | undefined

export function inputRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export interface Issuer {
  id: string
  organizationId: string
  issuer: string
  role?: 'issuer'
}

export type Actor = Issuer | { id: string; role: 'platform-admin' }
export type ActorResolver = (token: string) => Awaitable<Missing<Actor>>

export interface TemplateDraft {
  name: string
  html: string
  css: string
  fields: string[]
}

export interface Template extends TemplateDraft {
  templateId: string
  version: number
}

export interface CertificateData {
  recipientName: string
  eventName: string
  fields: Record<string, string>
  templateId: string
  templateVersion: number
}

export interface CertificateContent {
  recipientName: string
  eventName: string
  fields: Record<string, string>
  issuer: string
  issuedAt: string
  documentId: string
  achievement?: string
}

export interface PendingDocument extends CertificateContent, CertificateData {
  fingerprint: string
  documentType: string
}

export interface Signature {
  signature: string
  keyArn?: string
  algorithm?: string
}

export interface SignedDocument extends PendingDocument, Signature {
  digestHex: string
}

export interface DocumentRow {
  id: string
  organization_id: string
  issued_at: string
  body: string
  revoked_at?: string | null
  pdf?: Uint8Array
  s3Key?: string
}

export interface AuditEvent {
  actorId: string
  action: 'issued' | 'revoked'
  timestamp: string
}

export interface Batch {
  batchId: string
  organizationId: string
  requestKey: string
  actor: Issuer
  fingerprint: string
  createdAt: string
}

export interface JobRef {
  batchId: string
  rowId: number
}

export type JobState = 'queued' | 'completed' | 'failed'
export type JobResult = { documentId: string; errorCode?: never } |
  { errorCode: 'ISSUANCE_RETRIES_EXHAUSTED' | 'ISSUER_INACTIVE'; documentId?: never }

export interface BatchJob {
  rowId: number
  data: CertificateData
  state: JobState
  documentId?: string
  errorCode?: Extract<JobResult, { errorCode: string }>['errorCode']
}

export interface IssueResult {
  row: DocumentRow
  created: boolean
}

export interface ApprovedIssuer {
  organizationId: string
  name: string
  subject: string
  status: 'active' | 'inactive'
  approvedAt?: string
}

export interface CertifyStore {
  get(id: string): Awaitable<Missing<DocumentRow>>
  list(org: string): Awaitable<DocumentRow[]>
  audit(id: string): Awaitable<AuditEvent[]>
  findRequest(org: string, key: string): Awaitable<Missing<DocumentRow>>
  approveIssuer(organizationId: string, name: string, subject: string, actorId: string): Awaitable<boolean>
  listIssuers(actorId: string): Awaitable<ApprovedIssuer[]>
  setIssuerStatus(subject: string, status: 'active' | 'inactive', actorId: string): Awaitable<ApprovedIssuer | undefined>
  templates(org: string): Awaitable<Template[]>
  template(org: string, id: string, version?: number): Awaitable<Missing<Template>>
  saveTemplate(org: string, template: Omit<Template, 'version'>, baseVersion: number): Awaitable<Missing<Template>>
  createBatch(batch: Batch, jobs: Pick<BatchJob, 'rowId' | 'data'>[]): Awaitable<Batch>
  batch(id: string): Awaitable<Missing<Batch>>
  jobs(batchId: string): Awaitable<BatchJob[]>
  pendingJobs?(): Awaitable<JobRef[]>
  finishJob(batchId: string, rowId: number, state: Exclude<JobState, 'queued'>, result: JobResult): Awaitable<void>
  issue(document: SignedDocument, pdf: Uint8Array, actor: Issuer, key: string): Awaitable<IssueResult>
  revoke(id: string, actor: Issuer, timestamp: string): Awaitable<DocumentRow>
  readPdf?(document: DocumentRow): Awaitable<Uint8Array>
  reserveIssue?(actor: Issuer, key: string, document: PendingDocument): Awaitable<PendingDocument>
  saveArtifact?(id: string, pdf: Uint8Array, digestHex: string): Awaitable<Uint8Array>
}

export type SignPdf = (pdf: Uint8Array, digestHex: string) => Awaitable<Signature>
export type VerifyPdf = (pdf: Uint8Array, document: SignedDocument) => Awaitable<boolean>
export type RenderPdf = (document: PendingDocument, verifyUrl: string, template: Template) => Awaitable<Uint8Array>
export type PublishJobs = (jobs: JobRef[]) => Awaitable<void>
export type IssueCertificate = (actor: Issuer, key: string, data: CertificateData, template: Template) => Promise<IssueResult>
