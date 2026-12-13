import { defineBackend } from '@aws-amplify/backend'
import { createHash } from 'node:crypto'
import { attachCertifyStack } from './certify-stack.ts'

const { AWS_APP_ID: appId, AWS_BRANCH: branch, CERTIFY_DEPLOY_ORIGIN,
  CERTIFY_FRONTEND_ALIAS, CERTIFY_MODEL_ID } = process.env
const publicOrigin = CERTIFY_DEPLOY_ORIGIN ??
  (appId && branch && /^[a-z0-9-]+$/.test(branch) ? `https://${branch}.${appId}.amplifyapp.com` : undefined)
if (!publicOrigin || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(publicOrigin)) {
  throw new Error('Set CERTIFY_DEPLOY_ORIGIN to the exact HTTPS URL for this Amplify environment.')
}

const suffix = createHash('sha256').update(publicOrigin).digest('hex').slice(0, 16)
const backend = defineBackend({})
const stack = attachCertifyStack(backend.createStack('Certify'), {
  publicOrigin,
  cognitoDomainPrefix: `certify-${suffix}`,
  frontendAliasOrigin: CERTIFY_FRONTEND_ALIAS,
  bedrockModelId: CERTIFY_MODEL_ID,
})

const output = (key: string) => stack.getAtt(`Outputs.${key}`).toString()
backend.addOutput({
  custom: {
    apiUrl: output('ApiUrl'),
    cognitoDomain: output('CognitoDomain'),
    cognitoIssuer: output('CognitoIssuer'),
    cognitoClientId: output('CognitoClientId'),
    bedrockEnabled: Boolean(CERTIFY_MODEL_ID),
  },
})
