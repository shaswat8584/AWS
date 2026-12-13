import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Badge } from '@astryxdesign/core/Badge'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { Issuer } from './issuer.tsx'
import { Landing } from './landing.tsx'
import { Verifier } from './verifier.tsx'
import { cloudMode } from './auth.ts'
import './styles.css'

const isVerify = location.pathname === '/verify' || location.pathname.startsWith('/verify/')

function App() {
  const [signedIn, setSignedIn] = useState(false)
  const navClass = (active: boolean) =>
    'rounded-lg px-3.5 py-2 transition-colors ' +
    (active ? 'bg-[#143e33] text-white' : 'text-[#1d4036] hover:bg-[#e7eee2]')

  return <Theme theme={neutralTheme} mode="light">
    <header className="sticky top-0 z-10 border-b border-[#ced6ca] bg-[#fbfaf5]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-9">
        <div className="flex items-center gap-3">
          <a className="flex items-center gap-2.5 text-xl font-semibold tracking-tight" href="/">
            <img src="/certify-logo.jpg" alt="" className="h-9 w-9 rounded-lg border border-[#d9ddd3] bg-white object-cover shadow-xs" />
            Certify
          </a>
          <Badge variant={cloudMode ? 'success' : 'neutral'} label={cloudMode ? 'AWS Cloud' : 'Local · Fictional'} />
        </div>
        <nav aria-label="Main" className="flex items-center gap-2 text-sm font-semibold">
          <a className={navClass(!isVerify)} href="/" aria-current={isVerify ? undefined : 'page'}>Issuer workspace</a>
          <a className={navClass(isVerify)} href="/verify" aria-current={isVerify ? 'page' : undefined}>Verify a certificate</a>
        </nav>
      </div>
    </header>
    <main className="mx-auto max-w-6xl px-5 py-8 sm:px-9 sm:py-12">
      {isVerify ? <Verifier /> : <>
        {!signedIn && <Landing />}
        <div id="workspace">
          <Issuer onSessionChange={setSignedIn} />
        </div>
      </>}
    </main>
  </Theme>
}

const root = document.getElementById('root')
if (!root) throw new Error('Certify could not find its application root.')
createRoot(root).render(<App />)
