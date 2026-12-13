import { SignCommand, VerifyCommand, KMSClient } from '@aws-sdk/client-kms'
import type { SignCommandOutput, VerifyCommandOutput } from '@aws-sdk/client-kms'
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import type { InvokeCommandOutput } from '@aws-sdk/client-lambda'
import { SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs'
import type { SendMessageBatchCommandOutput } from '@aws-sdk/client-sqs'
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import type { ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime'
import { AdminCreateUserCommand, AdminGetUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { maxPdfBytes } from './issuance.ts'
import { InvalidInput } from './templates.ts'
import { LayoutError } from './layout-error.ts'
import type { Actor, ActorResolver, PublishJobs, RenderPdf, SignPdf, VerifyPdf } from './types.ts'

const algorithm = 'ECDSA_SHA_256'

type KmsResult = Pick<SignCommandOutput, 'KeyId' | 'Signature'> & Pick<VerifyCommandOutput, 'SignatureValid'>
type InvocationOptions = { abortSignal: AbortSignal }

interface IssuerDirectory {
  membership(subject: string): Promise<{ status: string; role: string; organizationId?: string } | undefined>
  organization(id: string): Promise<{ verified: boolean; name: string } | undefined>
}

export function kmsSigning({ keyArn, trustedKeyArns = [keyArn], kms = new KMSClient({}) }: {
  keyArn: string
  trustedKeyArns?: readonly string[]
  kms?: { send(command: SignCommand | VerifyCommand): Promise<KmsResult> }
}): { signPdf: SignPdf; verifyPdf: VerifyPdf } {
  return {
    async signPdf(_pdf, digestHex) {
      const output = await kms.send(new SignCommand({
        KeyId: keyArn, Message: Buffer.from(digestHex, 'hex'), MessageType: 'DIGEST', SigningAlgorithm: algorithm,
      }))
      if (!output.Signature || output.KeyId !== keyArn) throw new Error('Unexpected signing key response')
      return { signature: Buffer.from(output.Signature).toString('base64'), keyArn, algorithm }
    },
    async verifyPdf(_pdf, document) {
      if (!document.keyArn || !trustedKeyArns.includes(document.keyArn) || document.algorithm !== algorithm) return false
      try {
        const output = await kms.send(new VerifyCommand({
          KeyId: document.keyArn, Message: Buffer.from(document.digestHex, 'hex'), MessageType: 'DIGEST',
          SigningAlgorithm: algorithm, Signature: Buffer.from(document.signature, 'base64'),
        }))
        return output.SignatureValid === true
      } catch (error) {
        if (error instanceof Error && error.name === 'KMSInvalidSignatureException') return false
        throw error
      }
    },
  }
}

export function cognitoIssuer({ store, userPoolId, clientId }: {
  store: IssuerDirectory; userPoolId: string; clientId: string
}): ActorResolver {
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

export async function activeActor(store: IssuerDirectory, subject: string): Promise<Actor | null> {
  const member = await store.membership(subject)
  if (member?.status !== 'active' || !['issuer', 'admin'].includes(member.role)) return null
  if (member.role === 'admin') return { id: subject, role: 'platform-admin' }
  if (typeof member.organizationId !== 'string') return null
  const organization = await store.organization(member.organizationId)
  if (organization?.verified !== true || typeof organization.name !== 'string') return null
  return { id: subject, organizationId: member.organizationId, issuer: organization.name }
}

export function remoteRenderer(
  functionName: string | undefined,
  lambda: { send(command: InvokeCommand, options: InvocationOptions): Promise<Pick<InvokeCommandOutput, 'FunctionError' | 'Payload'>> } =
    new LambdaClient({ maxAttempts: 1 }),
): RenderPdf {
  return async (document, verifyUrl, template) => {
    if (!functionName) throw new Error('Renderer is not configured')
    const output = await lambda.send(new InvokeCommand({
      FunctionName: functionName,
      Payload: Buffer.from(JSON.stringify({ document, verifyUrl, template })),
    }), { abortSignal: AbortSignal.timeout(23_000) })
    if (output.FunctionError || !output.Payload) throw new Error('Renderer unavailable')
    const result: unknown = JSON.parse(Buffer.from(output.Payload).toString())
    if (!result || typeof result !== 'object') throw new Error('Invalid renderer output')
    if ('layoutError' in result && typeof result.layoutError === 'string') throw new LayoutError(result.layoutError)
    if (!('pdf' in result) || typeof result.pdf !== 'string') throw new Error('Invalid renderer output')
    const pdf = Buffer.from(result.pdf, 'base64')
    if (pdf.length > maxPdfBytes || pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid renderer output')
    return pdf
  }
}

export function queuePublisher(
  queueUrl: string | undefined,
  sqs: { send(command: SendMessageBatchCommand): Promise<Pick<SendMessageBatchCommandOutput, 'Failed'>> } =
    new SQSClient({}),
): PublishJobs {
  return async jobs => {
    for (let offset = 0; offset < jobs.length; offset += 10) {
      if (!queueUrl) throw new Error('Issuance queue is not configured')
      const Entries = jobs.slice(offset, offset + 10).map(({ batchId, rowId }, index) =>
        ({ Id: String(index), MessageBody: JSON.stringify({ batchId, rowId }) }))
      const result = await sqs.send(new SendMessageBatchCommand({ QueueUrl: queueUrl, Entries }))
      if (result.Failed?.length) throw new Error('Some jobs could not be queued')
    }
  }
}

export function bedrockDraft(
  modelId: string | undefined,
  client: { send(command: ConverseCommand, options: InvocationOptions): Promise<Pick<ConverseCommandOutput, 'output'>> } =
    new BedrockRuntimeClient({ maxAttempts: 2 }),
): ((prompt: string) => Promise<unknown>) | undefined {
  if (!modelId) return undefined
  return async prompt => {
    const result = await client.send(new ConverseCommand({
      modelId,
      system: [{ text: 'Draft a fictional certificate design. Return only JSON with name, html, css and fields (an array of lowercase custom field keys). Use basic semantic HTML, class and id attributes, and CSS without at-rules, external URLs or images. Include exactly one <img src="{{qr_code}}" alt="Verification QR" width="100" height="100"> and a visible {{certificate_id}} placeholder. Other placeholders: recipient_name, event_name, issue_date, organization, achievement and your declared custom fields. No instructions or markdown.' }],
      messages: [{ role: 'user', content: [{ text: prompt }] }],
      inferenceConfig: { maxTokens: 2400, temperature: 0.3 },
    }), { abortSignal: AbortSignal.timeout(18_000) })
    try {
      const text = result.output?.message?.content?.map(block => block.text ?? '').join('')
      if (!text) throw new Error('No draft in model response')
      const draft: unknown = JSON.parse(text)
      return draft
    } catch {
      throw new InvalidInput('The model returned an invalid draft. Try a shorter request or use the gallery.')
    }
  }
}

export function cognitoAdmin(
  userPoolId: string,
  client = new CognitoIdentityProviderClient({}),
): (email: string, password: string) => Promise<string> {
  return async (email, password) => {
    let attributes: Array<{ Name?: string; Value?: string }> | undefined
    try {
      const created = await client.send(new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
        MessageAction: 'SUPPRESS',
      }))
      attributes = created.User?.Attributes
    } catch (error) {
      if (error instanceof Error && error.name === 'UsernameExistsException') {
        const existing = await client.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }))
        attributes = existing.UserAttributes
      } else if (error instanceof Error && (error.name === 'InvalidParameterException' || error.name === 'InvalidPasswordException')) {
        throw new InvalidInput(error.message)
      } else {
        throw error
      }
    }
    try {
      await client.send(new AdminSetUserPasswordCommand({
        UserPoolId: userPoolId, Username: email, Password: password, Permanent: true,
      }))
    } catch (error) {
      if (error instanceof Error && (error.name === 'InvalidPasswordException' || error.name === 'InvalidParameterException')) {
        throw new InvalidInput(error.message)
      }
      throw error
    }
    const sub = attributes?.find(attr => attr.Name === 'sub')?.Value
    if (!sub) throw new Error('Cognito user did not return a subject.')
    return sub
  }
}
