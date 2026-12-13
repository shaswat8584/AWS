import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Divider } from '@astryxdesign/core/Divider'
import { errorMessage, formText, read, request } from './api.ts'
import { cloudMode, cloudToken, signInCloud, signInWithPassword, signOutCloud } from './auth.ts'
import { templateKey, type Actor, type ApprovedIssuer, type AuditRow, type IssuedCertificate, type Session, type Template } from './models.ts'

const Studio = lazy(() => import('./studio.tsx'))
const Bulk = lazy(() => import('./bulk.tsx'))
const sections = [['issue', 'Single issuance'], ['studio', 'Template studio'], ['bulk', 'Bulk issuance']] as const
type Section = typeof sections[number][0]
type CertificateAction = 'download' | 'audit' | 'revoke'
type Audit = { documentId: string; rows: AuditRow[] }

interface CertificateEntryProps {
  document: IssuedCertificate
  audit: Audit | null
  pending: boolean
  act: (document: IssuedCertificate, action: CertificateAction) => void
}

function CertificateEntry({ document, audit, pending, act }: CertificateEntryProps) {
  return <li className="py-4 first:pt-0 last:pb-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="break-all text-base font-semibold text-[#102e26]">{document.recipientName}</h3>
      <Badge variant={document.status === 'active' ? 'success' : 'warning'} label={document.status} />
    </div>
    <p className="mt-1 break-words text-sm text-[#3d6155]">{document.eventName}</p>
    <p className="mt-1.5 inline-block break-all rounded bg-[#f2f1eb] px-2 py-0.5 font-mono text-xs text-[#3d6155]">{document.documentId}</p>
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium text-[#1d4036] underline">
      <button type="button" disabled={pending} onClick={() => act(document, 'download')}>Download PDF</button>
      <a href={'/verify/' + document.documentId}>Verification page</a>
      <button type="button" disabled={pending} onClick={() => act(document, 'audit')}>Audit history</button>
      {document.status === 'active' && <button type="button" className="text-red-800" disabled={pending}
        onClick={() => window.confirm('Revoke this certificate?') && act(document, 'revoke')}>Revoke</button>}
    </div>
    {audit?.documentId === document.documentId && <ul aria-label="Audit history" className="mt-3 space-y-1 rounded-lg bg-[#f6f6f0] p-3 text-xs text-[#3d6155]">
      {audit.rows.map(row => <li key={row.action}>{row.action} · {new Date(row.timestamp).toLocaleString()}</li>)}
    </ul>}
  </li>
}

export function Issuer({ onSessionChange }: { onSessionChange?: (signedIn: boolean) => void } = {}) {
  const [session, setSession] = useState<Session | null>(null)
  const [issuers, setIssuers] = useState<ApprovedIssuer[]>([])
  const [documents, setDocuments] = useState<IssuedCertificate[]>([])
  const [audit, setAudit] = useState<Audit | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [templates, setTemplates] = useState<Template[]>([])
  const [selected, setSelected] = useState('achievement:1')
  const [section, setSection] = useState<Section>('issue')
  const [lookupId, setLookupId] = useState('')
  const [lookedUp, setLookedUp] = useState<IssuedCertificate | null>(null)
  const lastIssue = useRef<{ payload: string; key: string } | null>(null)
  const firstTemplate = templates[0]
  const template = templates.find(item => templateKey(item) === selected) ?? firstTemplate

  const establishSession = useCallback(async (token: string) => {
    const actor = await read<Actor>('/session', { token })
    if (actor.role === 'issuer') {
      const [issued, gallery] = await Promise.all([
        read<IssuedCertificate[]>('/documents', { token }),
        read<Template[]>('/templates', { token }),
      ])
      setDocuments(issued)
      setTemplates(gallery)
    } else {
      setIssuers(await read<ApprovedIssuer[]>('/admin/issuers', { token }))
    }
    setSession({ ...actor, token })
  }, [])

  useEffect(() => {
    onSessionChange?.(Boolean(session))
  }, [session, onSessionChange])

  useEffect(() => {
    if (!cloudMode) return
    cloudToken().then(token => {
      if (token) return establishSession(token)
    }).catch(error => setError(errorMessage(error)))
  }, [establishSession])

  const refresh = useCallback(async () => {
    if (session) {
      try {
        setDocuments(await read<IssuedCertificate[]>('/documents', { token: session.token }))
      } catch (error) {
        setError(errorMessage(error))
      }
    }
  }, [session])

  async function run(work: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const token = formText(new FormData(event.currentTarget), 'token')
    run(() => establishSession(token))
  }

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session || !template) return
    const form = event.currentTarget
    const values = new FormData(form)
    const body = {
      recipientName: formText(values, 'recipientName'),
      eventName: formText(values, 'eventName'),
      templateId: template.templateId, templateVersion: template.version,
      fields: Object.fromEntries(template.fields.map(key => [key, formText(values, `field:${key}`)])),
    }
    const payload = JSON.stringify(body)
    if (lastIssue.current?.payload !== payload) lastIssue.current = { payload, key: crypto.randomUUID() }
    const idempotencyKey = lastIssue.current.key
    run(async () => {
      const document = await read<IssuedCertificate>('/documents', {
        token: session.token, method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey },
      })
      lastIssue.current = null
      setDocuments(items => [document, ...items.filter(item => item.documentId !== document.documentId)].slice(0, 100))
      setNotice('Certificate issued.')
      form.reset()
    })
  }

  function findCertificate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!session) return
    setLookedUp(null)
    run(async () => {
      const id = encodeURIComponent(lookupId.trim().toLowerCase())
      const document = await read<IssuedCertificate>('/documents/' + id, { token: session.token })
      setLookedUp(document)
      setNotice('Certificate found.')
    })
  }

  function act(document: IssuedCertificate, action: CertificateAction) {
    if (!session) return
    const path = '/documents/' + document.documentId
    const token = session.token
    run(async () => {
      if (action === 'download') {
        const response = await request(path + '/download', { token })
        const url = URL.createObjectURL(await response.blob())
        const link = Object.assign(window.document.createElement('a'), { href: url, download: `certify-${document.documentId}.pdf` })
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      } else if (action === 'audit') {
        setAudit({ documentId: document.documentId, rows: await read<AuditRow[]>(path + '/audit', { token }) })
      } else {
        const updated = await read<IssuedCertificate>(path + '/revoke', { token, method: 'PATCH' })
        setDocuments(items => items.map(item => item.documentId === updated.documentId ? updated : item))
        setLookedUp(item => item?.documentId === updated.documentId ? updated : item)
        if (audit?.documentId === updated.documentId) setAudit(null)
        setNotice('Certificate revoked.')
      }
    })
  }

  if (session?.role === 'platform-admin') return <>
    <h1 className="display mb-6 text-5xl sm:text-6xl">Issuer approvals</h1>
    <div className="grid gap-8 lg:grid-cols-2 lg:items-start">
      <form className="panel space-y-4" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const body = Object.fromEntries(new FormData(form))
        run(async () => {
          const created = await read<ApprovedIssuer>('/admin/issuers', { token: session.token, method: 'POST', body })
          setIssuers(items => items.some(item => item.subject === created.subject) ? items : [created, ...items])
          setNotice('Issuer approved.')
          form.reset()
        })
      }}>
        <p className="text-sm text-[#3d6155]">Create or approve an issuer account for an organization.</p>
        <label className="label block">Organization ID<input name="organizationId" className="field" placeholder="northlight-learning" required maxLength={60} disabled={pending} /></label>
        <label className="label block">Organization name<input name="name" className="field" required maxLength={80} disabled={pending} /></label>
        {cloudMode ? <>
          <label className="label block">Issuer email<input name="email" type="email" className="field" required disabled={pending} /></label>
          <label className="label block">Issuer password<input name="password" type="password" className="field" required minLength={12} maxLength={128} disabled={pending} /></label>
          <p className="text-xs text-[#3d6155]">Minimum 12 characters with uppercase, lowercase, number, and symbol.</p>
        </> : <label className="label block">Cognito user subject<input name="subject" className="field" required maxLength={36} disabled={pending} /></label>}
        <Button type="submit" label="Approve issuer" variant="primary" isDisabled={pending} />
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
      </form>
      <section className="panel space-y-4" aria-label="Approved issuers">
        <h2 className="text-xl font-semibold">Approved issuers</h2>
        {issuers.length === 0 ? <p className="text-sm text-[#3d6155]">No issuers approved yet.</p> : <ul className="divide-y divide-[#e4e6dc]">
          {issuers.map(issuer => <li key={issuer.subject} className="py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#102e26]">{issuer.name}</span>
              <Badge variant={issuer.status === 'active' ? 'success' : 'warning'} label={issuer.status} />
            </div>
            <p className="mt-1 font-mono text-xs text-[#3d6155]">{issuer.organizationId}</p>
            <p className="mt-0.5 break-all font-mono text-xs text-[#3d6155]">{issuer.subject}</p>
            <button type="button" disabled={pending}
              className={`mt-2 text-xs font-medium underline ${issuer.status === 'active' ? 'text-red-800' : 'text-[#1d4036]'}`}
              onClick={() => run(async () => {
                const nextStatus = issuer.status === 'active' ? 'inactive' : 'active'
                const updated = await read<ApprovedIssuer>('/admin/issuers/' + issuer.subject, {
                  token: session.token, method: 'PATCH', body: { status: nextStatus },
                })
                setIssuers(items => items.map(item => item.subject === updated.subject ? updated : item))
                setNotice(updated.status === 'active' ? 'Issuer restored.' : 'Issuer disabled.')
              })}>
              {issuer.status === 'active' ? 'Disable' : 'Re-enable'}
            </button>
          </li>)}
        </ul>}
      </section>
    </div>
    <button type="button" className="mt-4 text-sm underline" onClick={() => cloudMode ? run(signOutCloud) : setSession(null)}>Sign out</button>
  </>

  return <>
    <h1 className="display mb-3 text-4xl sm:text-5xl">Issuer workspace</h1>
    <p className="mb-8 max-w-xl text-[#3d6155]">Issue certificates and manage their verification status.</p>
    {error && <p role="alert" className="alert-error mb-4">{error}</p>}
    {notice && <p role="status" className="alert-status mb-4">{notice}</p>}
    {!session && cloudMode && <form className="panel max-w-lg space-y-4" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      run(async () => {
        const token = await signInWithPassword(formText(data, 'email'), formText(data, 'password'))
        await establishSession(token)
      })
    }}>
      <h2 className="text-xl font-semibold">Approved issuers</h2>
      <p className="text-sm text-[#3d6155]">Sign in with your organization email and password to issue and manage certificates.</p>
      <label className="label block">Email
        <input className="field" name="email" type="email" required autoComplete="email" disabled={pending} />
      </label>
      <label className="label block">Password
        <input className="field" name="password" type="password" required autoComplete="current-password" disabled={pending} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" label="Sign in" variant="primary" isDisabled={pending} isLoading={pending} />
        <button type="button" className="text-sm font-medium text-[#3d6155] underline" disabled={pending}
          onClick={() => run(signInCloud)}>Sign in with Cognito</button>
      </div>
    </form>}
    {!session && !cloudMode && <form className="panel max-w-lg space-y-5" onSubmit={signIn}>
      <h2 className="text-xl font-semibold">Sign in as a local issuer</h2>
      <label className="label block">Issuer token
        <input className="field font-mono text-sm" name="token" type="password" required autoComplete="off" disabled={pending} />
      </label>
      <p className="text-sm text-[#3d6155]">Enter the token printed by the local API.</p>
      <Button type="submit" label="Sign in" variant="primary" isDisabled={pending} isLoading={pending} />
    </form>}
    {session && <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-[#d9ddd3] bg-[#fbfaf5] p-2">
      {sections.map(([key, title]) =>
        <button type="button" aria-pressed={section === key} key={key} disabled={pending}
          className="rounded-lg px-4 py-2 text-sm font-semibold text-[#1d4036] transition-colors hover:bg-[#e7eee2] aria-pressed:bg-[#143e33] aria-pressed:text-white"
          onClick={() => setSection(key)}>{title}</button>)}
      <button type="button" className="ml-auto px-3 py-2 text-sm font-medium text-[#3d6155] underline" disabled={pending} onClick={() => {
        if (cloudMode) return run(signOutCloud)
        setSession(null)
        setDocuments([])
        setAudit(null)
        setLookupId('')
        setLookedUp(null)
        setError('')
        setNotice('')
        setSection('issue')
        setSelected('achievement:1')
        lastIssue.current = null
      }}>Sign out</button>
    </div>}
    {session && section !== 'studio' && <label className="label mb-5 block max-w-lg">
      Issuance template
      <select className="field" value={selected} disabled={pending} onChange={event => setSelected(event.target.value)}>
        {templates.map(item => <option key={templateKey(item)} value={templateKey(item)}>{item.name} · v{item.version}</option>)}
      </select>
    </label>}
    {session && firstTemplate && section === 'studio' && <Suspense fallback={<p role="status">Loading studio…</p>}>
      <Studio token={session.token} initialTemplate={firstTemplate} templates={templates} onSaved={saved => {
        setTemplates(items => [saved, ...items.filter(item => templateKey(item) !== templateKey(saved))])
        setSelected(templateKey(saved))
      }} />
    </Suspense>}
    {session && template && section === 'bulk' && <Suspense fallback={<p role="status">Loading bulk issuance…</p>}>
      <Bulk key={selected} token={session.token} template={template} onComplete={refresh} />
    </Suspense>}
    {session && template && section === 'issue' && <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <form className="panel space-y-5" onSubmit={issue}>
        <h2 className="text-xl font-semibold">Issue a certificate</h2>
        <p className="text-sm text-[#3d6155]">{session.issuer} · {template.name}</p>
        <label className="label block">Recipient name
          <input className="field" name="recipientName" placeholder="Avery Chen" required maxLength={100} disabled={pending} />
        </label>
        <label className="label block">Event name
          <input className="field" name="eventName" placeholder="Design Fundamentals Workshop" required maxLength={120} disabled={pending} />
        </label>
        {template.fields.map(field => <label className="label block" key={field}>{field.replaceAll('_', ' ')}
          <input className="field" name={`field:${field}`} required maxLength={120} disabled={pending} />
        </label>)}
        <Button type="submit" label="Issue certificate" variant="primary" isDisabled={pending} />
      </form>
      <section className="panel">
        <h2 className="mb-5 text-xl font-semibold">Recent certificates</h2>
        <form className="mb-5 flex flex-wrap items-end gap-3" onSubmit={findCertificate}>
          <label className="label min-w-0 flex-1">Find a certificate by ID
            <input className="field" name="certificateId" value={lookupId} onChange={event => setLookupId(event.target.value)}
              required maxLength={64} disabled={pending} />
          </label>
          <Button type="submit" label="Find certificate" isDisabled={pending || !lookupId.trim()} />
        </form>
        {pending && <p role="status" className="mb-3 text-sm">Working…</p>}
        {lookedUp && <div className="mb-5 rounded-lg border border-[#b5c2bb] bg-[#f6f6f0] p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wide text-[#3d6155] uppercase">Lookup result</span>
            <button type="button" className="text-sm font-medium underline" onClick={() => setLookedUp(null)}>Clear result</button>
          </div>
          <ul aria-label="Certificate lookup result">
            <CertificateEntry document={lookedUp} audit={audit} pending={pending} act={act} />
          </ul>
        </div>}
        <Divider />
        {!documents.length && !lookedUp && <p className="mt-4 text-sm text-[#3d6155]">Your first issued certificate will appear here.</p>}
        <ul className="mt-4 divide-y divide-[#d9ddd3]">
          {documents.filter(document => document.documentId !== lookedUp?.documentId).map(document =>
            <CertificateEntry key={document.documentId} document={document} audit={audit} pending={pending} act={act} />)}
        </ul>
      </section>
    </div>}
  </>
}
