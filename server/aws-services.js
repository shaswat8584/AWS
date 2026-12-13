import { SignCommand, VerifyCommand, KMSClient } from '@aws-sdk/client-kms'
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs'
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { maxPdfBytes } from './issuance.js'
import { InvalidInput } from './templates.js'
import { LayoutError } from './layout-error.js'

const algorithm = 'ECDSA_SHA_256'

export function kmsSigning({ keyArn, trustedKeyArns = [keyArn], kms = new KMSClient({}) }) {
  return {
    async signPdf(_pdf, digestHex) {
      const output = await kms.send(new SignCommand({
        KeyId: keyArn, Message: Buffer.from(digestHex, 'hex'), MessageType: 'DIGEST', SigningAlgorithm: algorithm,
      }))
      if (!output.Signature || output.KeyId !== keyArn) throw new Error('Unexpected signing key response')
      return { signature: Buffer.from(output.Signature).toString('base64'), keyArn, algorithm }
    },
    async verifyPdf(_pdf, document) {
      if (!trustedKeyArns.includes(document.keyArn) || document.algorithm !== algorithm) return false
      try {
        const output = await kms.send(new VerifyCommand({
          KeyId: document.keyArn, Message: Buffer.from(document.digestHex, 'hex'), MessageType: 'DIGEST',
          SigningAlgorithm: algorithm, Signature: Buffer.from(document.signature, 'base64'),
        }))
        return output.SignatureValid === true
      } catch (error) {
        if (error.name === 'KMSInvalidSignatureException') return false
        throw error
      }
    },
  }
}

export function cognitoIssuer({ store, userPoolId, clientId }) {
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access' })
  return async token => {
    let subject
    try {
      subject = (await verifier.verify(token)).sub
    } catch {
      return null
    }
    return activeActor(store, subject)
  }
}

export async function activeActor(store, subject) {
  const member = await store.membership(subject)
  if (member?.status !== 'active' || !['issuer', 'admin'].includes(member.role)) return null
  if (member.role === 'admin') return { id: subject, role: 'platform-admin' }
  const organization = await store.organization(member.organizationId)
  if (organization?.verified !== true || typeof organization.name !== 'string') return null
  return { id: subject, organizationId: member.organizationId, issuer: organization.name }
}

export function remoteRenderer(functionName, lambda = new LambdaClient({ maxAttempts: 1 })) {
  return async (document, verifyUrl, template) => {
    const output = await lambda.send(new InvokeCommand({
      FunctionName: functionName,
      Payload: Buffer.from(JSON.stringify({ document, verifyUrl, template })),
    }), { abortSignal: AbortSignal.timeout(23_000) })
    if (output.FunctionError) throw new Error('Renderer unavailable')
    const result = JSON.parse(Buffer.from(output.Payload).toString())
    if (result.layoutError) throw new LayoutError(result.layoutError)
    const pdf = Buffer.from(result.pdf, 'base64')
    if (pdf.length > maxPdfBytes || pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid renderer output')
    return pdf
  }
}

export function queuePublisher(queueUrl, sqs = new SQSClient({})) {
  return async jobs => {
    for (let offset = 0; offset < jobs.length; offset += 10) {
      const Entries = jobs.slice(offset, offset + 10).map(({ batchId, rowId }, index) =>
        ({ Id: String(index), MessageBody: JSON.stringify({ batchId, rowId }) }))
      const result = await sqs.send(new SendMessageBatchCommand({ QueueUrl: queueUrl, Entries }))
      if (result.Failed?.length) throw new Error('Some jobs could not be queued')
    }
  }
}

export function bedrockDraft(modelId, client = new BedrockRuntimeClient({ maxAttempts: 2 })) {
  if (!modelId) return undefined
  return async prompt => {
    const result = await client.send(new ConverseCommand({
      modelId,
      system: [{ text: 'Draft a fictional certificate design. Return only JSON with name, html, css and fields (an array of lowercase custom field keys). Use basic semantic HTML, class and id attributes, and CSS without at-rules, external URLs or images. Include exactly one <img src="{{qr_code}}" alt="Verification QR" width="100" height="100"> and a visible {{certificate_id}} placeholder. Other placeholders: recipient_name, event_name, issue_date, organization, achievement and your declared custom fields. No instructions or markdown.' }],
      messages: [{ role: 'user', content: [{ text: prompt }] }],
      inferenceConfig: { maxTokens: 2400, temperature: 0.3 },
    }), { abortSignal: AbortSignal.timeout(18_000) })
    try {
      const text = result.output.message.content.map(block => block.text ?? '').join('')
      return JSON.parse(text)
    } catch {
      throw new InvalidInput('The model returned an invalid draft. Try a shorter request or use the gallery.')
    }
  }
}
