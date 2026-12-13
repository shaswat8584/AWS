/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CERTIFY_API_URL?: string
  readonly VITE_CERTIFY_COGNITO_DOMAIN?: string
  readonly VITE_CERTIFY_COGNITO_ISSUER?: string
  readonly VITE_CERTIFY_COGNITO_CLIENT_ID?: string
  readonly VITE_CERTIFY_BEDROCK?: string
}
