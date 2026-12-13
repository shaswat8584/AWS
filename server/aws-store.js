import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand, TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb'
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const absent = 'attribute_not_exists(pk)'
const versionKey = version => String(version).padStart(16, '0')
const headKey = id => 'HEAD#' + id
const docKey = id => ({ pk: 'DOC#' + id, sk: 'RECORD' })
const jobKey = (batchId, rowId) => ({ pk: 'BATCH#' + batchId, sk: 'JOB#' + String(rowId).padStart(2, '0') })
const batchKey = id => ({ pk: 'BATCH#' + id, sk: 'RECORD' })
const objectKey = id => `documents/${id}.pdf`
const orgKey = org => 'ORG#' + org
const templateKey = (id, version) => 'VERSION#' + id + '#' + versionKey(version)

export function createAwsStore({
  table, bucket, db = DynamoDBDocumentClient.from(new DynamoDBClient({})), s3 = new S3Client({}),
}) {
  const get = async (pk, sk) => (await db.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }))).Item
  async function query(pk, prefix, limit, descending = false) {
    const rows = []
    let cursor
    do {
      const page = await db.send(new QueryCommand({
        TableName: table, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix }, ConsistentRead: true,
        ScanIndexForward: !descending, Limit: limit - rows.length, ExclusiveStartKey: cursor,
      }))
      rows.push(...(page.Items ?? []))
      cursor = page.LastEvaluatedKey
    } while (cursor && rows.length < limit)
    return rows
  }
  const put = (item, condition = absent) => ({ Put: { TableName: table, Item: item, ConditionExpression: condition } })
  const transact = items => db.send(new TransactWriteCommand({ TransactItems: items }))
  const loadDoc = id => {
    const { pk, sk } = docKey(id)
    return get(pk, sk)
  }
  const findRequest = async (org, key) => {
    const record = await get(orgKey(org), 'ISSUE#' + key)
    return record && loadDoc(record.id)
  }
  const readObject = async key => {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    return response.Body.transformToByteArray()
  }
  return {
    get: loadDoc,
    findRequest,
    membership: sub => get('USER#' + sub, 'MEMBERSHIP'),
    organization: id => get(orgKey(id), 'PROFILE'),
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
        ])
        return true
      } catch (error) {
        if (error.name !== 'TransactionCanceledException') throw error
        const [priorOrg, priorMember] = await Promise.all([get(org.pk, org.sk), get(member.pk, member.sk)])
        if (priorOrg?.verified && priorOrg.name === name && priorMember?.organizationId === organizationId &&
          priorMember.role === 'issuer' && priorMember.status === 'active') return true
        if (priorOrg || priorMember) return false
        throw error
      }
    },
    async list(org) {
      const references = await query(orgKey(org), 'DOC#', 100, true)
      if (!references.length) return []
      const result = new Map()
      let keys = references.map(item => docKey(item.id))
      for (let retry = 0; keys.length && retry < 5; retry++) {
        if (retry) await new Promise(resolve => setTimeout(resolve, 30 * 2 ** retry))
        const batch = await db.send(new BatchGetCommand({
          RequestItems: { [table]: { Keys: keys, ConsistentRead: true } },
        }))
        for (const row of batch.Responses?.[table] ?? []) result.set(row.id, row)
        keys = batch.UnprocessedKeys?.[table]?.Keys ?? []
      }
      if (keys.length) throw new Error('Unable to retrieve all documents')
      return references.map(item => result.get(item.id)).filter(Boolean)
    },
    async audit(id) {
      return (await query('DOC#' + id, 'AUDIT#', 100)).map(item => item.event)
    },
    async readPdf(document) {
      return readObject(document.s3Key)
    },
    async reserveIssue(actor, key, document) {
      const pk = orgKey(actor.organizationId)
      const sk = 'RESERVE#' + key
      try {
        await db.send(new PutCommand({ TableName: table, Item: { pk, sk, document }, ConditionExpression: absent }))
        return document
      } catch (error) {
        if (error.name !== 'ConditionalCheckFailedException') throw error
        return (await get(pk, sk)).document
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
        if (error.$metadata?.httpStatusCode !== 412) throw error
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
      return loadDoc(id)
    },
    async templates(org) {
      return (await query(orgKey(org), 'VERSION#', 100, true)).map(item => item.template)
    },
    async template(org, id, version) {
      const pk = orgKey(org)
      const target = version ?? (await get(pk, headKey(id)))?.version
      return target && (await get(pk, templateKey(id, target)))?.template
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
        if ((await get(pk, sk))?.version !== baseVersion && error.name === 'TransactionCanceledException') return null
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
        const existing = await get(pk, sk)
        if (!existing) throw error
        const key = batchKey(existing.batchId)
        return (await get(key.pk, key.sk)).batch
      }
    },
    async batch(id) {
      const { pk, sk } = batchKey(id)
      return (await get(pk, sk))?.batch
    },
    async jobs(batchId) {
      return (await query('BATCH#' + batchId, 'JOB#', 20)).map(item => ({ ...item.job, state: item.state }))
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
        if (error.name !== 'ConditionalCheckFailedException') throw error
      }
    },
  }
}
