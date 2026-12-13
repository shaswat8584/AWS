import { configure as serverlessExpress } from '@codegenie/serverless-express'
import type {
  APIGatewayProxyEventV2, APIGatewayProxyResultV2, Context, DynamoDBBatchResponse, DynamoDBStreamEvent,
  SQSBatchResponse, SQSEvent,
} from 'aws-lambda'
import { createApp } from './app.ts'
import { createAwsStore } from './aws-store.ts'
import { activeActor, bedrockDraft, cognitoAdmin, cognitoIssuer, kmsSigning, queuePublisher, remoteRenderer } from './aws-services.ts'
import { createIssuer } from './issuance.ts'
import { createBulk } from './bulk.ts'

let api: ReturnType<typeof serverlessExpress<APIGatewayProxyEventV2, APIGatewayProxyResultV2>> | undefined
let worker: ReturnType<typeof createBulk> | undefined
const { CERTIFY_TABLE, CERTIFY_BUCKET, CERTIFY_KEY_ARN, CERTIFY_OLD_KEYS,
  CERTIFY_RENDERER, CERTIFY_PUBLIC_ORIGIN, CERTIFY_USER_POOL_ID, CERTIFY_CLIENT_ID,
  CERTIFY_QUEUE_URL, CERTIFY_DLQ_ARN, CERTIFY_MODEL_ID, CERTIFY_SINGLE_ISSUANCE } = process.env

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Missing Lambda setting ${name}`)
  return value
}

const store = () => createAwsStore({
  table: required(CERTIFY_TABLE, 'CERTIFY_TABLE'), bucket: required(CERTIFY_BUCKET, 'CERTIFY_BUCKET'),
})
const signing = () => {
  const keyArn = required(CERTIFY_KEY_ARN, 'CERTIFY_KEY_ARN')
  return kmsSigning({ keyArn, trustedKeyArns: [keyArn, ...(CERTIFY_OLD_KEYS?.split(',').filter(Boolean) ?? [])] })
}

export async function apiHandler(event: APIGatewayProxyEventV2, context: Context) {
  if (!api) {
    const database = store()
    api = serverlessExpress<APIGatewayProxyEventV2, APIGatewayProxyResultV2>({
      binarySettings: { contentTypes: ['application/pdf'] },
      app: createApp({
        store: database, publicOrigin: required(CERTIFY_PUBLIC_ORIGIN, 'CERTIFY_PUBLIC_ORIGIN'),
        singleIssuance: CERTIFY_SINGLE_ISSUANCE === 'true',
        resolveActor: cognitoIssuer({
          store: database,
          userPoolId: required(CERTIFY_USER_POOL_ID, 'CERTIFY_USER_POOL_ID'),
          clientId: required(CERTIFY_CLIENT_ID, 'CERTIFY_CLIENT_ID'),
        }),
        createIssuerUser: cognitoAdmin(required(CERTIFY_USER_POOL_ID, 'CERTIFY_USER_POOL_ID')),
        render: remoteRenderer(CERTIFY_RENDERER), publish: queuePublisher(CERTIFY_QUEUE_URL),
        generateTemplate: bedrockDraft(CERTIFY_MODEL_ID), ...signing(),
      }),
    })
  }
  return api(event, context, () => {})
}

function getWorker() {
  if (!worker) {
    const database = store()
    const issue = createIssuer({
      store: database, render: remoteRenderer(CERTIFY_RENDERER),
      publicOrigin: required(CERTIFY_PUBLIC_ORIGIN, 'CERTIFY_PUBLIC_ORIGIN'),
      signPdf: signing().signPdf,
    })
    worker = createBulk({ store: database, issue, resolveJobActor: subject => activeActor(database, subject) })
  }
  return worker
}

export async function workerHandler(event: SQSEvent): Promise<SQSBatchResponse> {
  const batchItemFailures: SQSBatchResponse['batchItemFailures'] = []
  for (const record of event.Records) {
    try {
      const job: unknown = JSON.parse(record.body)
      if (!job || typeof job !== 'object' ||
        !('batchId' in job) || typeof job.batchId !== 'string' ||
        !('rowId' in job) || typeof job.rowId !== 'number' || !Number.isInteger(job.rowId)) throw new Error('Malformed job')
      await getWorker().process({ batchId: job.batchId, rowId: job.rowId }, {
        exhausted: record.eventSourceARN === CERTIFY_DLQ_ARN,
      })
    } catch (error) {
      console.error('Batch job failed', error instanceof Error ? error.name : 'Error', record.messageId)
      batchItemFailures.push({ itemIdentifier: record.messageId })
    }
  }
  return { batchItemFailures }
}

export async function dispatchHandler(event: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> {
  const publish = queuePublisher(CERTIFY_QUEUE_URL)
  const batchItemFailures: DynamoDBBatchResponse['batchItemFailures'] = []
  for (const record of event.Records) {
    const keys = record.dynamodb?.Keys
    const { pk, sk } = keys ?? {}
    const partition = pk && 'S' in pk ? pk.S : undefined
    const sort = sk && 'S' in sk ? sk.S : undefined
    if (record.eventName !== 'INSERT' || !partition?.startsWith('BATCH#') || !sort?.startsWith('JOB#')) continue
    try {
      await publish([{ batchId: partition.slice(6), rowId: Number(sort.slice(4)) }])
    } catch (error) {
      console.error('Queue dispatch failed', error instanceof Error ? error.name : 'Error')
      const sequence = record.dynamodb?.SequenceNumber
      if (!sequence) throw error
      batchItemFailures.push({ itemIdentifier: sequence })
    }
  }
  return { batchItemFailures }
}
