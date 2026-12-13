import { createRoot } from 'react-dom/client'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { Issuer } from './issuer.jsx'
import { Verifier } from './verifier.jsx'
import { cloudMode } from './auth.js'
import './styles.css'

const isVerify = location.pathname === '/verify' || location.pathname.startsWith('/verify/')

function App() {
  return <Theme theme={neutralTheme} mode="light">
    <header className="border-b border-[#ced6ca] bg-[#fbfaf5]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-9">
        <a className="flex items-center gap-3 text-2xl font-semibold" href="/">
          <span aria-hidden="true" className="rounded-lg bg-[#143e33] px-2.5 py-1 text-lg text-white">✓</span>
          Certify
        </a>
        <nav aria-label="Main" className="flex gap-5 text-sm font-semibold">
          <a className="underline" href="/" aria-current={isVerify ? undefined : 'page'}>Issuer workspace</a>
          <a className="underline" href="/verify" aria-current={isVerify ? 'page' : undefined}>Verify a certificate</a>
        </nav>
      </div>
    </header>
    <main className="mx-auto max-w-6xl px-5 py-9 sm:px-9 sm:py-14">
      {!cloudMode && <p className="mb-4 text-sm font-semibold text-[#3d6155]">Local development · fictional issuer</p>}
      {isVerify ? <Verifier /> : <Issuer />}
    </main>
  </Theme>
}

createRoot(document.getElementById('root')).render(<App />)
