import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bedrockDraft, kmsSigning, queuePublisher } from '../server/aws-services.js'
import { createAwsStore } from '../server/aws-store.js'
import { createIssuer, hash } from '../server/issuance.js'
import { createApp } from '../server/app.js'
import serverlessExpress from '@codegenie/serverless-express'

test('KMS sends a binary digest and verifies only trusted key ARNs', async () => {
  const commands = []
  const keyArn = 'arn:aws:kms:us-east-1:000000000000:key/test'
  const digestHex = 'ab'.repeat(32)
  const signatureBytes = Buffer.from([1, 2, 3, 4])
  const kms = { async send(command) {
    commands.push(command)
    return { KeyId: keyArn, Signature: signatureBytes, SignatureValid: true }
  } }
  const signing = kmsSigning({ keyArn, kms })
  const signature = await signing.signPdf(undefined, digestHex)
  assert.equal(signature.keyArn, keyArn)
  assert.equal(signature.signature, signatureBytes.toString('base64'))
  assert.equal(await signing.verifyPdf(undefined, { ...signature, digestHex }), true)
  assert.equal(await signing.verifyPdf(undefined, { ...signature, digestHex, keyArn: 'untrusted' }), false)
  assert.deepEqual(commands.map(command => command.constructor.name), ['SignCommand', 'VerifyCommand'])
  for (const { input } of commands) {
    assert.equal(input.MessageType, 'DIGEST')
    assert.equal(input.SigningAlgorithm, 'ECDSA_SHA_256')
    assert.deepEqual(input.Message, Buffer.from(digestHex, 'hex'))
  }
})

test('SQS sends bounded batches containing only opaque job IDs', async () => {
  const sent = []
  const sqs = { async send(command) {
    sent.push(command.input.Entries.map(entry => JSON.parse(entry.MessageBody)))
    return {}
  } }
  const rows = Array.from({ length: 20 }, (_, rowId) => ({ batchId: 'batch', rowId, name: 'Example' }))
  await queuePublisher('https://queue.example.test/', sqs)(rows)
  assert.deepEqual(sent.map(batch => batch.length), [10, 10])
  assert.deepEqual(sent.flat(), rows.map(({ batchId, rowId }) => ({ batchId, rowId })))
  await assert.rejects(queuePublisher('queue', { send: async () => ({ Failed: [{ Id: '0' }] }) })(rows), /could not be queued/)
})

test('Bedrock accepts only a JSON draft and supports an unconfigured model', async () => {
  assert.equal(bedrockDraft(''), undefined)
  const response = text => ({ output: { message: { content: [{ text }] } } })
  const draft = { name: 'Example', html: '<div></div>', css: '', fields: [] }
  const usable = bedrockDraft('test-model', { async send({ input }) {
    assert.equal(input.modelId, 'test-model')
    assert.equal(input.messages[0].content[0].text, 'Minimal style')
    return response(JSON.stringify(draft))
  } })
  assert.deepEqual(await usable('Minimal style'), draft)
  const invalid = bedrockDraft('test-model', { send: async () => response('invalid JSON') })
  await assert.rejects(invalid('Minimal style'), /invalid draft/)
})

test('AWS issuance retry signs the original S3 artifact after an interrupted commit', async () => {
  const rows = new Map()
  const objects = new Map()
  const key = item => item.pk + '/' + item.sk
  let failCommit = true
  const db = { async send(command) {
    const input = command.input
    if (command.constructor.name === 'GetCommand') return { Item: rows.get(key(input.Key)) }
    if (command.constructor.name === 'PutCommand') {
      const id = key(input.Item)
      if (rows.has(id)) throw Object.assign(new Error('Existing reservation'), { name: 'ConditionalCheckFailedException' })
      rows.set(id, structuredClone(input.Item))
      return {}
    }
    if (command.constructor.name === 'TransactWriteCommand') {
      if (failCommit) {
        failCommit = false
        throw new Error('Interrupted commit')
      }
      for (const { Put } of input.TransactItems) rows.set(key(Put.Item), Put.Item)
      return {}
    }
    assert.fail(command.constructor.name)
  } }
  const s3 = { async send(command) {
    const input = command.input
    if (command.constructor.name === 'PutObjectCommand') {
      assert.equal(input.IfNoneMatch, '*')
      if (objects.has(input.Key)) throw Object.assign(new Error('Existing object'), { $metadata: { httpStatusCode: 412 } })
      objects.set(input.Key, input.Body)
      return {}
    }
    return { Body: { transformToByteArray: async () => objects.get(input.Key) } }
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
  await assert.rejects(issue(actor, 'retry-key', data, {}), /Interrupted commit/)
  const { row, created } = await issue(actor, 'retry-key', data, {})
  assert.ok(created)
  assert.equal(renders, 2)
  assert.equal(objects.size, 1)
  assert.equal(JSON.parse(row.body).digestHex, hash(Buffer.from('%PDF-attempt-1')))
  assert.deepEqual(await issue(actor, 'retry-key', data, {}), { row, created: false })
})

test('the shared Lambda API rejects issuance even for an authorized issuer', async () => {
  const handler = serverlessExpress({ app: createApp({
    singleIssuance: false,
    actors: new Map([['issuer', { id: 'user', organizationId: 'org', issuer: 'Example issuer' }]]),
    publicOrigin: 'https://example.test',
    render: () => assert.fail('Shared Lambda must never render a certificate'),
    signPdf: () => assert.fail('Shared Lambda must never sign a certificate'),
  }) })
  const response = await handler({
    version: '2.0', rawPath: '/documents', rawQueryString: '',
    requestContext: { http: { method: 'POST', path: '/documents', sourceIp: '127.0.0.1' } },
    headers: { authorization: 'Bearer issuer', 'content-type': 'application/json', 'idempotency-key': 'try-issue' },
    body: JSON.stringify({ recipientName: 'Avery', eventName: 'Design' }), isBase64Encoded: false,
  }, {})
  assert.equal(response.statusCode, 404)
})
