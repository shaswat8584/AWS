import { UserManager, WebStorageStateStore } from 'oidc-client-ts'

const { VITE_CERTIFY_COGNITO_DOMAIN: domain, VITE_CERTIFY_COGNITO_ISSUER: issuer,
  VITE_CERTIFY_COGNITO_CLIENT_ID: clientId } = import.meta.env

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
  const user = await auth.getUser()
  return user && !user.expired ? user.access_token : null
}

export const signInCloud = () => getManager().signinRedirect()

export async function signOutCloud() {
  if (!domain || !clientId) throw new Error('Cognito configuration is incomplete.')
  await getManager().removeUser()
  const url = new URL('/logout', domain)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('logout_uri', logout)
  location.assign(url.href)
}
