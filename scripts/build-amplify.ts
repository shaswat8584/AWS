import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const parsed: { custom?: Record<string, unknown> } = JSON.parse(readFileSync('amplify_outputs.json', 'utf8'))
const { custom } = parsed
const outputs = {
  VITE_CERTIFY_API_URL: custom?.apiUrl,
  VITE_CERTIFY_COGNITO_DOMAIN: custom?.cognitoDomain,
  VITE_CERTIFY_COGNITO_ISSUER: custom?.cognitoIssuer,
  VITE_CERTIFY_COGNITO_CLIENT_ID: custom?.cognitoClientId,
}
for (const [key, value] of Object.entries(outputs)) {
  if (typeof value !== 'string' || !value) throw new Error(`Amplify did not generate ${key}.`)
  process.env[key] = value
}
process.env.VITE_CERTIFY_BEDROCK = String(custom?.bedrockEnabled === true)
const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'inherit' })
if (build.error) throw build.error
process.exitCode = build.status ?? 1
