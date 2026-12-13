import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand, TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb'
import type {
  BatchGetCommandOutput, GetCommandOutput, NativeAttributeValue, QueryCommandOutput, TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import type { AuditEvent, Batch, BatchJob, CertifyStore, DocumentRow, PendingDocument, Template } from './types.ts'

type Item = Record<string, NativeAttributeValue>
type TransactionItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number]
type PutItem = NonNullable<TransactionItem['Put']>
type DynamoCommand = BatchGetCommand | GetCommand | PutCommand | QueryCommand | UpdateCommand | TransactWriteCommand
type DynamoResult = Partial<Pick<GetCommandOutput, 'Item' | '$metadata'>> &
  Pick<QueryCommandOutput, 'Items' | 'LastEvaluatedKey'> & Pick<BatchGetCommandOutput, 'Responses' | 'UnprocessedKeys'>

interface DynamoTransport {
  send(command: DynamoCommand): Promise<DynamoResult>
}

interface ObjectTransport {
  send(command: GetObjectCommand): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }>
  send(command: PutObjectCommand): Promise<unknown>
}

interface Membership {
  status: string
  role: string
  organizationId?: string
}

interface Organization {
  name: string
  verified: boolean
}

type AwsStore = CertifyStore & {
  membership(sub: string): Promise<Membership | undefined>
  organization(id: string): Promise<Organization | undefined>
}

const absent = 'attribute_not_exists(pk)'
const versionKey = (version: number) => String(version).padStart(16, '0')
const headKey = (id: string) => 'HEAD#' + id
const docKey = (id: string) => ({ pk: 'DOC#' + id, sk: 'RECORD' })
const jobKey = (batchId: string, rowId: number) => ({ pk: 'BATCH#' + batchId, sk: 'JOB#' + String(rowId).padStart(2, '0') })
const batchKey = (id: string) => ({ pk: 'BATCH#' + id, sk: 'RECORD' })
const objectKey = (id: string) => `documents/${id}.pdf`
const orgKey = (org: string) => 'ORG#' + org
const templateKey = (id: string, version: number) => 'VERSION#' + id + '#' + versionKey(version)

export function createAwsStore({
  table, bucket, db = DynamoDBDocumentClient.from(new DynamoDBClient({})), s3 = new S3Client({}),
}: {
  table: string; bucket: string; db?: DynamoTransport; s3?: ObjectTransport
}): AwsStore {
  // Each key and prefix is owned by this adapter and selects rows with its corresponding stored shape.
  async function get<T>(pk: string, sk: string): Promise<T | undefined> {
    const response = await db.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))
    return response.Item as T | undefined
  }

  async function query<T>(pk: string, prefix: string, limit: number, descending = false): Promise<T[]> {
    const rows: T[] = []
    let cursor: QueryCommandOutput['LastEvaluatedKey']
    do {
      const page = await db.send(new QueryCommand({
        TableName: table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix }, ConsistentRead: true,
        ScanIndexForward: !descending, Limit: limit - rows.length, ExclusiveStartKey: cursor,
      }))
      rows.push(...((page.Items ?? []) as T[]))
      cursor = page.LastEvaluatedKey
    } while (cursor && rows.length < limit)
    return rows
  }
  const put = (item: Item, condition = absent): { Put: PutItem } =>
    ({ Put: { TableName: table, Item: item, ConditionExpression: condition } })
  const transact = (items: TransactionItem[]) => db.send(new TransactWriteCommand({ TransactItems: items }))
  const loadDoc = (id: string) => {
    const { pk, sk } = docKey(id)
    return get<DocumentRow>(pk, sk)
  }
  const findRequest = async (org: string, key: string) => {
    const record = await get<{ id: string }>(orgKey(org), 'ISSUE#' + key)
    return record && loadDoc(record.id)
  }
  const readObject = async (key: string) => {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!response.Body) throw new Error('Stored PDF is missing')
    return response.Body.transformToByteArray()
  }
  return {
    get: loadDoc,
    findRequest,
    membership: sub => get<Membership>('USER#' + sub, 'MEMBERSHIP'),
    organization: id => get<Organization>(orgKey(id), 'PROFILE'),
    async approveIssuer(organizationId, name, subject, actorId) {
      const org = { pk: orgKey(organizationId), sk: 'PROFILE' }
      const member = { pk: 'USER#' + subject, sk: 'MEMBERSHIP' }
      const timestamp = new Date().toISOString()
      try {
        await transact([
          { Update: {
            TableName: table, Key: org,
            UpdateExpression: 'SET #name = :name, verified = :verified, approvedBy = if_not_exists(approvedBy, :actor)',
            ConditionExpression: 'attribute_not_exists(pk) OR (#name = :name AND verified = :verified)',
            ExpressionAttributeNames: { '#name': 'name' },
            ExpressionAttributeValues: { ':name': name, ':verified': true, ':actor': actorId },
          } },
          put({ ...member, organizationId, role: 'issuer', status: 'active', approvedBy: actorId, approvedAt: timestamp }),
          put({ pk: 'ADMIN#' + actorId, sk: 'ISSUER#' + subject, organizationId, name, subject, status: 'active', approvedAt: timestamp }),
        ])
        return true
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') throw error
        const [priorOrg, priorMember] = await Promise.all([
          get<Organization>(org.pk, org.sk), get<Membership>(member.pk, member.sk),
        ])
        if (priorOrg?.verified && priorOrg.name === name && priorMember?.organizationId === organizationId &&
          priorMember.role === 'issuer' && priorMember.status === 'active') return true
        if (priorOrg || priorMember) return false
        throw error
      }
    },
    async listIssuers(actorId) {
      const rows = await query<import('./types.ts').ApprovedIssuer>('ADMIN#' + actorId, 'ISSUER#', 100)
      return rows.map(({ organizationId, name, subject, status, approvedAt }) => ({
        organizationId, name, subject, status, approvedAt,
      }))
    },
    async setIssuerStatus(subject, status, actorId) {
      try {
        await transact([
          { Update: {
            TableName: table, Key: { pk: 'USER#' + subject, sk: 'MEMBERSHIP' },
            UpdateExpression: 'SET #status = :status',
            ConditionExpression: 'attribute_exists(pk) AND #role = :issuer',
            ExpressionAttributeNames: { '#status': 'status', '#role': 'role' },
            ExpressionAttributeValues: { ':status': status, ':issuer': 'issuer' },
          } },
          { Update: {
            TableName: table, Key: { pk: 'ADMIN#' + actorId, sk: 'ISSUER#' + subject },
            UpdateExpression: 'SET #status = :status',
            ConditionExpression: 'attribute_exists(pk)',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status },
          } },
        ])
      } catch (error) {
        if (error instanceof Error && error.name === 'TransactionCanceledException') return undefined
        throw error
      }
      const row = await get<import('./types.ts').ApprovedIssuer>('ADMIN#' + actorId, 'ISSUER#' + subject)
      return row && {
        organizationId: row.organizationId,
        name: row.name,
        subject: row.subject,
        status: row.status,
        approvedAt: row.approvedAt,
      }
    },
    async list(org) {
      const references = await query<{ id: string }>(orgKey(org), 'DOC#', 100, true)
      if (!references.length) return []
      const result = new Map<string, DocumentRow>()
      let keys: Item[] = references.map(item => docKey(item.id))
      for (let retry = 0; keys.length && retry < 5; retry++) {
        if (retry) await new Promise(resolve => setTimeout(resolve, 30 * 2 ** retry))
        const batch = await db.send(new BatchGetCommand({
          RequestItems: { [table]: { Keys: keys, ConsistentRead: true } },
        }))
        for (const row of (batch.Responses?.[table] ?? []) as DocumentRow[]) result.set(row.id, row)
        keys = batch.UnprocessedKeys?.[table]?.Keys ?? []
      }
      if (keys.length) throw new Error('Unable to retrieve all documents')
      return references.map(item => result.get(item.id)).filter(row => row !== undefined)
    },
    async audit(id) {
      return (await query<{ event: AuditEvent }>('DOC#' + id, 'AUDIT#', 100)).map(item => item.event)
    },
    async readPdf(document) {
      if (!document.s3Key) throw new Error('Document storage key is missing')
      return readObject(document.s3Key)
    },
    async reserveIssue(actor, key, document) {
      const pk = orgKey(actor.organizationId)
      const sk = 'RESERVE#' + key
      try {
        await db.send(new PutCommand({ TableName: table, Item: { pk, sk, document }, ConditionExpression: absent }))
        return document
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error
        const existing = await get<{ document: PendingDocument }>(pk, sk)
        if (!existing) throw error
        return existing.document
      }
    },
    async saveArtifact(id, pdf, digestHex) {
      const key = objectKey(id)
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: pdf, IfNoneMatch: '*', ContentType: 'application/pdf',
          ChecksumSHA256: Buffer.from(digestHex, 'hex').toString('base64'),
        }))
        return pdf
      } catch (error) {
        const metadata = error instanceof Error && '$metadata' in error ? error.$metadata : undefined
        if (!metadata || typeof metadata !== 'object' || !('httpStatusCode' in metadata) ||
          metadata.httpStatusCode !== 412) throw error
        return readObject(key)
      }
    },
    async issue(document, _pdf, actor, key) {
      const { documentId: id, issuedAt } = document
      const org = orgKey(actor.organizationId)
      const row = {
        ...docKey(id), id, organization_id: actor.organizationId, issued_at: issuedAt,
        s3Key: objectKey(id), body: JSON.stringify(document),
      }
      try {
        await transact([
          put(row),
          put({ pk: org, sk: 'ISSUE#' + key, id }),
          put({ pk: org, sk: `DOC#${issuedAt}#${id}`, id }),
          put({ pk: row.pk, sk: 'AUDIT#0', event: { actorId: actor.id, action: 'issued', timestamp: issuedAt } }),
        ])
        return { row, created: true }
      } catch (error) {
        const existing = await findRequest(actor.organizationId, key)
        if (!existing) throw error
        return { row: existing, created: false }
      }
    },
    async revoke(id, actor, timestamp) {
      const key = docKey(id)
      try {
        await transact([
          { Update: {
            TableName: table, Key: key, UpdateExpression: 'SET revoked_at = :now',
            ConditionExpression: 'attribute_not_exists(revoked_at) AND organization_id = :org',
            ExpressionAttributeValues: { ':now': timestamp, ':org': actor.organizationId },
          } },
          put({ pk: key.pk, sk: 'AUDIT#1', event: { actorId: actor.id, action: 'revoked', timestamp } }),
        ])
      } catch (error) {
        const existing = await loadDoc(id)
        if (!existing?.revoked_at) throw error
        return existing
      }
      const document = await loadDoc(id)
      if (!document) throw new Error('Revoked document is missing')
      return document
    },
    async templates(org) {
      return (await query<{ template: Template }>(orgKey(org), 'VERSION#', 100, true)).map(item => item.template)
    },
    async template(org, id, version) {
      const pk = orgKey(org)
      const target = version ?? (await get<{ version: number }>(pk, headKey(id)))?.version
      return target === undefined ? undefined : (await get<{ template: Template }>(pk, templateKey(id, target)))?.template
    },
    async saveTemplate(org, template, baseVersion) {
      const version = baseVersion + 1
      const pk = orgKey(org)
      const sk = headKey(template.templateId)
      const saved = { ...template, version }
      const head = put({ pk, sk, version }, baseVersion === 0 ? absent : 'version = :version')
      if (baseVersion) head.Put.ExpressionAttributeValues = { ':version': baseVersion }
      try {
        await transact([head, put({ pk, sk: templateKey(template.templateId, version), template: saved })])
        return saved
      } catch (error) {
        if (error instanceof Error && error.name === 'TransactionCanceledException' &&
          (await get<{ version: number }>(pk, sk))?.version !== baseVersion) return null
        throw error
      }
    },
    async createBatch(batch, jobs) {
      const pk = orgKey(batch.organizationId)
      const sk = 'BATCH#' + batch.requestKey
      try {
        await transact([
          put({ pk, sk, batchId: batch.batchId }),
          put({ ...batchKey(batch.batchId), batch }),
          ...jobs.map(job => put({ ...jobKey(batch.batchId, job.rowId), job, state: 'queued' })),
        ])
        return batch
      } catch (error) {
        const existing = await get<{ batchId: string }>(pk, sk)
        if (!existing) throw error
        const key = batchKey(existing.batchId)
        const record = await get<{ batch: Batch }>(key.pk, key.sk)
        if (!record) throw error
        return record.batch
      }
    },
    async batch(id) {
      const { pk, sk } = batchKey(id)
      return (await get<{ batch: Batch }>(pk, sk))?.batch
    },
    async jobs(batchId) {
      return (await query<{ job: Omit<BatchJob, 'state'>; state: BatchJob['state'] }>('BATCH#' + batchId, 'JOB#', 20))
        .map(item => ({ ...item.job, state: item.state }))
    },
    async finishJob(batchId, rowId, state, result) {
      try {
        const values = { ':queued': 'queued', ':state': state, ':value': result.documentId ?? result.errorCode }
        const name = result.documentId ? 'documentId' : 'errorCode'
        await db.send(new UpdateCommand({
          TableName: table, Key: jobKey(batchId, rowId),
          UpdateExpression: 'SET #state = :state, job.#result = :value',
          ConditionExpression: '#state = :queued',
          ExpressionAttributeNames: { '#state': 'state', '#result': name }, ExpressionAttributeValues: values,
        }))
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error
      }
    },
  }
}
