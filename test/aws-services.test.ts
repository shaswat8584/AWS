import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SignCommand, VerifyCommand } from '@aws-sdk/client-kms'
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { GetCommand, PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { NativeAttributeValue } from '@aws-sdk/lib-dynamodb'
import type { APIGatewayProxyEventV2, Context } from 'aws-lambda'
import { bedrockDraft, kmsSigning, queuePublisher } from '../server/aws-services.ts'
import { createAwsStore } from '../server/aws-store.ts'
import { createIssuer, hash } from '../server/issuance.ts'
import { createApp } from '../server/app.ts'
import { openStore } from '../server/store.ts'
import { gallery } from '../server/templates.ts'
import { configure as serverlessExpress } from '@codegenie/serverless-express'

test('KMS sends a binary digest and verifies only trusted key ARNs', async () => {
  const commands: (SignCommand | VerifyCommand)[] = []
  const keyArn = 'arn:aws:kms:us-east-1:000000000000:key/test'
  const digestHex = 'ab'.repeat(32)
  const signatureBytes = Buffer.from([1, 2, 3, 4])
  const kms = { async send(command: SignCommand | VerifyCommand) {
    commands.push(command)
    return { KeyId: keyArn, Signature: signatureBytes, SignatureValid: true }
  } }
  const signing = kmsSigning({ keyArn, kms })
  const pdf = Buffer.from('%PDF-test')
  const signature = await signing.signPdf(pdf, digestHex)
  assert.equal(signature.keyArn, keyArn)
  assert.equal(signature.signature, signatureBytes.toString('base64'))
  const document = {
    ...signature, digestHex, documentId: 'sample', issuer: 'Example issuer', issuedAt: '2026-12-01T00:00:00Z',
    documentType: 'Certificate', fingerprint: 'example', recipientName: 'Avery', eventName: 'Design',
    fields: {}, templateId: gallery[0].templateId, templateVersion: 1,
  }
  assert.equal(await signing.verifyPdf(pdf, document), true)
  assert.equal(await signing.verifyPdf(pdf, { ...document, keyArn: 'untrusted' }), false)
  assert.deepEqual(commands.map(command => command.constructor.name), ['SignCommand', 'VerifyCommand'])
  for (const { input } of commands) {
    assert.equal(input.MessageType, 'DIGEST')
    assert.equal(input.SigningAlgorithm, 'ECDSA_SHA_256')
    assert.deepEqual(input.Message, Buffer.from(digestHex, 'hex'))
  }
})

test('SQS sends bounded batches containing only opaque job IDs', async () => {
  const sent: unknown[][] = []
  const sqs: NonNullable<Parameters<typeof queuePublisher>[1]> = { async send(command) {
    sent.push((command.input.Entries ?? []).map(entry => JSON.parse(entry.MessageBody ?? 'null')))
    return { Failed: undefined }
  } }
  const rows = Array.from({ length: 20 }, (_, rowId) => ({ batchId: 'batch', rowId, name: 'Example' }))
  await queuePublisher('https://queue.example.test/', sqs)(rows)
  assert.deepEqual(sent.map(batch => batch.length), [10, 10])
  assert.deepEqual(sent.flat(), rows.map(({ batchId, rowId }) => ({ batchId, rowId })))
  await assert.rejects(async () => queuePublisher('queue', { send: async () =>
    ({ Failed: [{ Id: '0', Code: 'TEST_FAILURE', SenderFault: true }] }) })(rows), /could not be queued/)
})

test('Bedrock accepts only a JSON draft and supports an unconfigured model', async () => {
  assert.equal(bedrockDraft(''), undefined)
  const response = (text: string) => ({ output: { message: { role: 'assistant' as const, content: [{ text }] } } })
  const draft = { name: 'Example', html: '<div></div>', css: '', fields: [] }
  const usable = bedrockDraft('test-model', { async send({ input }) {
    assert.equal(input.modelId, 'test-model')
    assert.equal(input.messages?.[0]?.content?.[0]?.text, 'Minimal style')
    return response(JSON.stringify(draft))
  } })
  assert.ok(usable)
  assert.deepEqual(await usable('Minimal style'), draft)
  const invalid = bedrockDraft('test-model', { send: async () => response('invalid JSON') })
  assert.ok(invalid)
  await assert.rejects(invalid('Minimal style'), /invalid draft/)
})

test('AWS issuance retry signs the original S3 artifact after an interrupted commit', async () => {
  type Item = Record<string, NativeAttributeValue>
  const rows = new Map<string, Item>()
  const objects = new Map<string, Uint8Array>()
  const key = (item?: Item) => {
    assert.ok(item)
    return `${item.pk}/${item.sk}`
  }
  let failCommit = true
  const db: NonNullable<Parameters<typeof createAwsStore>[0]['db']> = { async send(command) {
    if (command instanceof GetCommand) return { Item: rows.get(key(command.input.Key)) }
    if (command instanceof PutCommand) {
      const item = command.input.Item
      assert.ok(item)
      const id = key(item)
      if (rows.has(id)) throw Object.assign(new Error('Existing reservation'), { name: 'ConditionalCheckFailedException' })
      rows.set(id, structuredClone(item))
      return {}
    }
    if (command instanceof TransactWriteCommand) {
      if (failCommit) {
        failCommit = false
        throw new Error('Interrupted commit')
      }
      for (const { Put } of command.input.TransactItems ?? []) {
        assert.ok(Put?.Item)
        rows.set(key(Put.Item), Put.Item)
      }
      return {}
    }
    assert.fail(command.constructor.name)
  } }
  const s3: NonNullable<Parameters<typeof createAwsStore>[0]['s3']> = { async send(command: GetObjectCommand | PutObjectCommand) {
    const input = command.input
    assert.ok(input.Key)
    if (command instanceof PutObjectCommand) {
      assert.equal(command.input.IfNoneMatch, '*')
      if (objects.has(input.Key)) throw Object.assign(new Error('Existing object'), { $metadata: { httpStatusCode: 412 } })
      assert.ok(command.input.Body instanceof Uint8Array)
      objects.set(input.Key, command.input.Body)
      return { Body: undefined }
    }
    const saved = objects.get(input.Key)
    assert.ok(saved)
    return { Body: { transformToByteArray: async () => saved } }
  } }
  const store = createAwsStore({ table: 'table', bucket: 'bucket', db, s3 })
  let renders = 0
  const issue = createIssuer({
    store, publicOrigin: 'https://example.test',
    render: async () => Buffer.from('%PDF-attempt-' + ++renders),
    signPdf: (_pdf, digest) => ({ signature: digest }),
  })
  const actor = { id: 'user', organizationId: 'organization', issuer: 'Example issuer' }
  const data = { templateId: 'achievement', templateVersion: 1, recipientName: 'Avery', eventName: 'Design', fields: {} }
  await assert.rejects(issue(actor, 'retry-key', data, gallery[0]), /Interrupted commit/)
  const { row, created } = await issue(actor, 'retry-key', data, gallery[0])
  assert.ok(created)
  assert.equal(renders, 2)
  assert.equal(objects.size, 1)
  assert.equal(JSON.parse(row.body).digestHex, hash(Buffer.from('%PDF-attempt-1')))
  assert.deepEqual(await issue(actor, 'retry-key', data, gallery[0]), { row, created: false })
})

function gatewayEvent(method: string, headers: Record<string, string>, body?: string): APIGatewayProxyEventV2 {
  return {
    version: '2.0', routeKey: '$default', rawPath: '/documents', rawQueryString: '',
    requestContext: { accountId: 'test', apiId: 'test', domainName: 'example.test', domainPrefix: 'example',
      http: { method, path: '/documents', sourceIp: '127.0.0.1', protocol: 'HTTP/1.1', userAgent: 'test' },
      requestId: 'test', routeKey: '$default', stage: '$default', time: '', timeEpoch: 0 },
    headers, body, isBase64Encoded: false,
  }
}

const context: Context = {
  callbackWaitsForEmptyEventLoop: false, functionName: 'test', functionVersion: '$LATEST',
  invokedFunctionArn: 'test', memoryLimitInMB: '128', awsRequestId: 'test',
  logGroupName: 'test', logStreamName: 'test', getRemainingTimeInMillis: () => 10_000,
  done: () => {}, fail: () => {}, succeed: () => {},
}

test('the shared Lambda API rejects issuance even for an authorized issuer', async t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const handler = serverlessExpress({ app: createApp({
    store,
    singleIssuance: false,
    actors: new Map([['issuer', { id: 'user', organizationId: 'org', issuer: 'Example issuer' }]]),
    publicOrigin: 'https://example.test',
    render: () => assert.fail('Shared Lambda must never render a certificate'),
    signPdf: () => assert.fail('Shared Lambda must never sign a certificate'),
  }) })
  const response = await handler(gatewayEvent('POST', {
    authorization: 'Bearer issuer', 'content-type': 'application/json', 'idempotency-key': 'try-issue',
  }, JSON.stringify({ recipientName: 'Avery', eventName: 'Design' })), context, () => {})
  assert.ok(response)
  assert.equal(response.statusCode, 404)
})

test('the shared Lambda API completes CORS preflight before authorization', async t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const handler = serverlessExpress({ app: createApp({
    store,
    singleIssuance: false,
    publicOrigin: 'https://example.test',
    render: () => assert.fail('Preflight must never render a certificate'),
    resolveActor: () => assert.fail('Preflight must never resolve issuer credentials'),
  }) })
  const response = await handler(gatewayEvent('OPTIONS', { origin: 'https://example.test',
    'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type,idempotency-key',
  }), context, () => {})
  assert.ok(response)
  assert.equal(response.statusCode, 204)
  assert.equal(response.body, '')
})
