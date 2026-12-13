import { UserManager, WebStorageStateStore } from 'oidc-client-ts'

const { VITE_CERTIFY_COGNITO_DOMAIN: domain, VITE_CERTIFY_COGNITO_ISSUER: issuer,
  VITE_CERTIFY_COGNITO_CLIENT_ID: clientId } = import.meta.env
const directTokenKey = 'certify.directToken'

export const cloudMode = Boolean(import.meta.env.VITE_CERTIFY_API_URL)
const callback = location.origin + '/auth/callback'
const logout = location.origin + '/'
const manager = cloudMode && domain && issuer && clientId ? new UserManager({
  authority: issuer,
  client_id: clientId,
  redirect_uri: callback,
  response_type: 'code',
  scope: 'openid',
  automaticSilentRenew: false,
  loadUserInfo: false,
  userStore: new WebStorageStateStore({ store: sessionStorage }),
  stateStore: new WebStorageStateStore({ store: sessionStorage }),
  metadata: {
    issuer, authorization_endpoint: domain + '/oauth2/authorize',
    token_endpoint: domain + '/oauth2/token', jwks_uri: issuer + '/.well-known/jwks.json',
  },
}) : null

function getManager() {
  if (!manager) throw new Error('Cognito configuration is incomplete.')
  return manager
}

export async function cloudToken() {
  const auth = getManager()
  if (location.pathname === '/auth/callback') {
    try {
      return (await auth.signinRedirectCallback()).access_token
    } finally {
      history.replaceState(null, '', '/')
    }
  }
  const direct = sessionStorage.getItem(directTokenKey)
  if (direct) return direct
  const user = await auth.getUser()
  return user && !user.expired ? user.access_token : null
}

export const signInCloud = () => getManager().signinRedirect()

export async function signInWithPassword(email: string, password: string) {
  if (!issuer || !clientId) throw new Error('Cognito configuration is incomplete.')
  const region = new URL(issuer).host.split('.')[1]
  const res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth',
    },
    body: JSON.stringify({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: clientId,
      AuthParameters: { USERNAME: email, PASSWORD: password },
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || 'Sign in failed.')
  if (data.ChallengeName === 'NEW_PASSWORD_REQUIRED') {
    throw new Error('Password reset required. Sign in once with Cognito hosted login to set a permanent password.')
  }
  const token = data.AuthenticationResult?.AccessToken
  if (!token) throw new Error('Sign in did not return an access token.')
  sessionStorage.setItem(directTokenKey, token)
  return token as string
}

export async function signOutCloud() {
  if (!domain || !clientId) throw new Error('Cognito configuration is incomplete.')
  sessionStorage.removeItem(directTokenKey)
  await getManager().removeUser()
  const url = new URL('/logout', domain)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('logout_uri', logout)
  location.assign(url.href)
}
