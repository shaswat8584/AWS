import serverlessExpress from '@codegenie/serverless-express'
import { createApp } from './app.js'
import { createAwsStore } from './aws-store.js'
import { activeActor, bedrockDraft, cognitoIssuer, kmsSigning, queuePublisher, remoteRenderer } from './aws-services.js'
import { createIssuer } from './issuance.js'
import { createBulk } from './bulk.js'

let api
let worker
const { CERTIFY_TABLE, CERTIFY_BUCKET, CERTIFY_KEY_ARN, CERTIFY_OLD_KEYS,
  CERTIFY_RENDERER, CERTIFY_PUBLIC_ORIGIN, CERTIFY_USER_POOL_ID, CERTIFY_CLIENT_ID,
  CERTIFY_QUEUE_URL, CERTIFY_DLQ_ARN, CERTIFY_MODEL_ID, CERTIFY_SINGLE_ISSUANCE } = process.env

const store = () => createAwsStore({ table: CERTIFY_TABLE, bucket: CERTIFY_BUCKET })
const signing = () => kmsSigning({
  keyArn: CERTIFY_KEY_ARN,
  trustedKeyArns: [CERTIFY_KEY_ARN, ...(CERTIFY_OLD_KEYS?.split(',').filter(Boolean) ?? [])],
})

export async function apiHandler(event, context) {
  if (!api) {
    const database = store()
    api = serverlessExpress({
      binarySettings: { contentTypes: ['application/pdf'] },
      app: createApp({
        store: database, publicOrigin: CERTIFY_PUBLIC_ORIGIN,
        singleIssuance: CERTIFY_SINGLE_ISSUANCE === 'true',
        resolveActor: cognitoIssuer({ store: database, userPoolId: CERTIFY_USER_POOL_ID, clientId: CERTIFY_CLIENT_ID }),
        render: remoteRenderer(CERTIFY_RENDERER), publish: queuePublisher(CERTIFY_QUEUE_URL),
        generateTemplate: bedrockDraft(CERTIFY_MODEL_ID), ...signing(),
      }),
    })
  }
  return api(event, context)
}

function getWorker() {
  if (!worker) {
    const database = store()
    const issue = createIssuer({
      store: database, render: remoteRenderer(CERTIFY_RENDERER), publicOrigin: CERTIFY_PUBLIC_ORIGIN,
      signPdf: signing().signPdf,
    })
    worker = createBulk({ store: database, issue, resolveJobActor: subject => activeActor(database, subject) })
  }
  return worker
}

export async function workerHandler(event) {
  const batchItemFailures = []
  for (const record of event.Records) {
    try {
      const job = JSON.parse(record.body)
      if (typeof job.batchId !== 'string' || !Number.isInteger(job.rowId)) throw new Error('Malformed job')
      await getWorker().process(job, { exhausted: record.eventSourceARN === CERTIFY_DLQ_ARN })
    } catch (error) {
      console.error('Batch job failed', error.name, record.messageId)
      batchItemFailures.push({ itemIdentifier: record.messageId })
    }
  }
  return { batchItemFailures }
}

export async function dispatchHandler(event) {
  const publish = queuePublisher(CERTIFY_QUEUE_URL)
  const batchItemFailures = []
  for (const record of event.Records) {
    const keys = record.dynamodb.Keys
    if (record.eventName !== 'INSERT' || !keys.pk.S.startsWith('BATCH#') || !keys.sk.S.startsWith('JOB#')) continue
    try {
      await publish([{ batchId: keys.pk.S.slice(6), rowId: Number(keys.sk.S.slice(4)) }])
    } catch (error) {
      console.error('Queue dispatch failed', error.name)
      batchItemFailures.push({ itemIdentifier: record.dynamodb.SequenceNumber })
    }
  }
  return { batchItemFailures }
}
