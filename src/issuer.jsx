import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { read, request } from './api.js'
import { cloudMode, cloudToken, signInCloud, signOutCloud } from './auth.js'

const Studio = lazy(() => import('./studio.jsx'))
const Bulk = lazy(() => import('./bulk.jsx'))
const templateKey = template => `${template.templateId}:${template.version}`

function CertificateEntry({ document, audit, pending, act }) {
  return <li className="py-4 first:pt-0">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="break-all font-semibold">{document.recipientName}</h3>
      <span className={'rounded-full px-3 py-1 text-xs font-semibold ' +
        (document.status === 'active' ? 'bg-emerald-100' : 'bg-amber-100')}>{document.status}</span>
    </div>
    <p className="mt-1 break-words text-sm text-[#3d6155]">{document.eventName}</p>
    <p className="mt-1 break-all text-xs text-[#3d6155]">{document.documentId}</p>
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm underline">
      <button type="button" disabled={pending} onClick={() => act(document, 'download')}>Download PDF</button>
      <a href={'/verify/' + document.documentId}>Verification page</a>
      <button type="button" disabled={pending} onClick={() => act(document, 'audit')}>Audit history</button>
      {document.status === 'active' && <button type="button" className="text-red-800" disabled={pending}
        onClick={() => window.confirm('Revoke this certificate?') && act(document, 'revoke')}>Revoke</button>}
    </div>
    {audit?.documentId === document.documentId && <ul aria-label="Audit history" className="mt-3 space-y-1 text-sm">
      {audit.rows.map(row => <li key={row.action}>{row.action} · {new Date(row.timestamp).toLocaleString()}</li>)}
    </ul>}
  </li>
}

export function Issuer() {
  const [session, setSession] = useState(null)
  const [documents, setDocuments] = useState([])
  const [audit, setAudit] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [templates, setTemplates] = useState([])
  const [selected, setSelected] = useState('achievement:1')
  const [section, setSection] = useState('issue')
  const [lookupId, setLookupId] = useState('')
  const [lookedUp, setLookedUp] = useState(null)
  const lastIssue = useRef(null)
  const template = templates.find(item => templateKey(item) === selected) ?? templates[0]

  const establishSession = useCallback(async token => {
    const actor = await read('/session', { token })
    if (actor.role === 'issuer') {
      const [issued, gallery] = await Promise.all([read('/documents', { token }), read('/templates', { token })])
      setDocuments(issued)
      setTemplates(gallery)
    }
    setSession({ ...actor, token })
  }, [])

  useEffect(() => {
    if (!cloudMode) return
    cloudToken().then(token => token && establishSession(token)).catch(error => setError(error.message))
  }, [establishSession])

  const refresh = useCallback(async () => {
    if (session) {
      try {
        setDocuments(await read('/documents', { token: session.token }))
      } catch (error) {
        setError(error.message)
      }
    }
  }, [session])

  async function run(work) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setPending(false)
    }
  }

  function signIn(event) {
    event.preventDefault()
    const token = new FormData(event.currentTarget).get('token').trim()
    run(() => establishSession(token))
  }

  function issue(event) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const body = {
      recipientName: values.get('recipientName').trim(),
      eventName: values.get('eventName').trim(),
      templateId: template.templateId, templateVersion: template.version,
      fields: Object.fromEntries(template.fields.map(key => [key, values.get(`field:${key}`).trim()])),
    }
    const payload = JSON.stringify(body)
    if (lastIssue.current?.payload !== payload) lastIssue.current = { payload, key: crypto.randomUUID() }
    run(async () => {
      const document = await read('/documents', {
        token: session.token, method: 'POST', body, headers: { 'Idempotency-Key': lastIssue.current.key },
      })
      lastIssue.current = null
      setDocuments(items => [document, ...items.filter(item => item.documentId !== document.documentId)].slice(0, 100))
      setNotice('Certificate issued.')
      form.reset()
    })
  }

  function findCertificate(event) {
    event.preventDefault()
    setLookedUp(null)
    run(async () => {
      const id = encodeURIComponent(lookupId.trim().toLowerCase())
      const document = await read('/documents/' + id, { token: session.token })
      setLookedUp(document)
      setNotice('Certificate found.')
    })
  }

  function act(document, action) {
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
        setAudit({ documentId: document.documentId, rows: await read(path + '/audit', { token }) })
      } else {
        const updated = await read(path + '/revoke', { token, method: 'PATCH' })
        setDocuments(items => items.map(item => item.documentId === updated.documentId ? updated : item))
        setLookedUp(item => item?.documentId === updated.documentId ? updated : item)
        if (audit?.documentId === updated.documentId) setAudit(null)
        setNotice('Certificate revoked.')
      }
    })
  }

  if (session?.role === 'platform-admin') return <>
    <h1 className="display mb-6 text-5xl sm:text-6xl">Issuer approvals</h1>
    <form className="panel max-w-xl space-y-4" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const body = Object.fromEntries(new FormData(form))
      run(async () => {
        await read('/admin/issuers', { token: session.token, method: 'POST', body })
        setNotice('Issuer approved.')
        form.reset()
      })
    }}>
      <p className="text-sm text-[#3d6155]">Approve a Cognito user to issue certificates on behalf of an organization.</p>
      <label className="label block">Organization ID<input name="organizationId" className="field" placeholder="northlight-learning" required maxLength={60} disabled={pending} /></label>
      <label className="label block">Organization name<input name="name" className="field" required maxLength={80} disabled={pending} /></label>
      <label className="label block">Cognito user subject<input name="subject" className="field" required maxLength={36} disabled={pending} /></label>
      <Button type="submit" label="Approve issuer" variant="primary" isDisabled={pending} />
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
    <button type="button" className="mt-4 text-sm underline" onClick={() => cloudMode ? run(signOutCloud) : setSession(null)}>Sign out</button>
  </>

  return <>
    <h1 className="display mb-4 text-5xl sm:text-6xl">Issuer workspace</h1>
    <p className="mb-8 max-w-xl text-[#3d6155]">Issue certificates and manage their verification status.</p>
    {error && <p role="alert" className="mb-4 rounded-lg bg-red-100 p-3 text-red-900">{error}</p>}
    {notice && <p role="status" className="mb-4 rounded-lg bg-emerald-100 p-3">{notice}</p>}
    {!session && cloudMode && <section className="panel max-w-lg space-y-4">
      <h2 className="text-xl font-semibold">Approved issuers</h2>
      <Button label="Sign in with Cognito" variant="primary" clickAction={() => run(signInCloud)} isDisabled={pending} />
    </section>}
    {!session && !cloudMode && <form className="panel max-w-lg space-y-5" onSubmit={signIn}>
      <h2 className="text-xl font-semibold">Sign in as a local issuer</h2>
      <label className="label">Issuer token
        <input className="field" name="token" type="password" required autoComplete="off" disabled={pending} />
      </label>
      <p className="text-sm text-[#3d6155]">Enter the token printed by the local API.</p>
      <Button type="submit" label="Sign in" variant="primary" isDisabled={pending} isLoading={pending} />
    </form>}
    {session && <div className="mb-5 flex flex-wrap items-center gap-4">
      {[['issue', 'Single issuance'], ['studio', 'Template studio'], ['bulk', 'Bulk issuance']].map(([key, title]) =>
        <button type="button" aria-pressed={section === key} key={key} disabled={pending}
          className="rounded-lg border border-[#a2b2aa] px-4 py-2 font-semibold aria-pressed:bg-[#e7eee2]"
          onClick={() => setSection(key)}>{title}</button>)}
      <button type="button" className="ml-auto text-sm underline" disabled={pending} onClick={() => {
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
    {session && section === 'studio' && <Suspense fallback={<p role="status">Loading studio…</p>}>
      <Studio token={session.token} templates={templates} onSaved={saved => {
        setTemplates(items => [saved, ...items.filter(item => templateKey(item) !== templateKey(saved))])
        setSelected(templateKey(saved))
      }} />
    </Suspense>}
    {session && section === 'bulk' && <Suspense fallback={<p role="status">Loading bulk issuance…</p>}>
      <Bulk key={selected} token={session.token} template={template} onComplete={refresh} />
    </Suspense>}
    {session && section === 'issue' && <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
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
        {lookedUp && <div className="mb-5 rounded-lg border border-[#a2b2aa] p-4">
          <button type="button" className="mb-3 text-sm underline" onClick={() => setLookedUp(null)}>Clear result</button>
          <ul aria-label="Certificate lookup result">
            <CertificateEntry document={lookedUp} audit={audit} pending={pending} act={act} />
          </ul>
        </div>}
        {!documents.length && !lookedUp && <p className="text-[#3d6155]">Your first issued certificate will appear here.</p>}
        <ul className="divide-y divide-[#d9ddd3]">
          {documents.filter(document => document.documentId !== lookedUp?.documentId).map(document =>
            <CertificateEntry key={document.documentId} document={document} audit={audit} pending={pending} act={act} />)}
        </ul>
      </section>
    </div>}
  </>
}
