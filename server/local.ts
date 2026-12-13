import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

export function findBrowser(configuredPath = process.env.CERTIFY_BROWSER_PATH) {
  const candidates = configuredPath ? [configuredPath] : [
    ...['PROGRAMFILES(X86)', 'PROGRAMFILES', 'LOCALAPPDATA'].flatMap(variable => {
      const root = process.env[variable]
      return root ? [root + '/Microsoft/Edge/Application/msedge.exe', root + '/Google/Chrome/Application/chrome.exe'] : []
    }),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ]
  const browser = candidates.find(path => existsSync(path))
  if (!browser) throw new Error('Set CERTIFY_BROWSER_PATH to a Chromium, Chrome, or Edge executable.')
  return browser
}

export function localKeys(path: string) {
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    try {
      writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error
    }
  }
  const privateKey = createPrivateKey(readFileSync(path))
  return { privateKey, publicKey: createPublicKey(privateKey) }
}
