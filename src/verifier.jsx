import { useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { read } from './api.js'

export function Verifier() {
  const id = location.pathname.split('/')[2] || ''
  const [record, setRecord] = useState(null)
  const [integrity, setIntegrity] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(Boolean(id))

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    read('/verify/' + encodeURIComponent(id), { signal: controller.signal })
      .then(setRecord)
      .catch(error => { if (!controller.signal.aborted) setError(error.message) })
      .finally(() => { if (!controller.signal.aborted) setPending(false) })
    return () => controller.abort()
  }, [id])

  async function checkPdf(event) {
    event.preventDefault()
    const body = new FormData(event.currentTarget)
    body.set('documentId', record.documentId)
    setPending(true)
    setIntegrity('')
    setError('')
    try {
      const result = await read('/verify/file', { body, method: 'POST' })
      setRecord(result)
      setIntegrity(result.integrity)
    } catch (error) {
      setError(error.message)
    } finally {
      setPending(false)
    }
  }

  return <div className="max-w-2xl">
    <h1 className="display mb-4 text-5xl sm:text-6xl">Verify a certificate</h1>
    <p className="mb-8 text-[#3d6155]">Look up the issuer and current status, then check the original PDF.</p>
    <form className="panel mb-5 space-y-4" onSubmit={event => {
      event.preventDefault()
      const value = new FormData(event.currentTarget).get('id').trim()
      if (value) location.assign('/verify/' + encodeURIComponent(value))
    }}>
      <label className="label block">Certificate ID<input className="field" name="id" defaultValue={id} required maxLength={100} /></label>
      <Button type="submit" label="Look up certificate" variant="primary" />
    </form>
    {error && <p role="alert" className="mb-4 rounded-lg bg-red-100 p-3 text-red-900">{error}</p>}
    {pending && <p role="status" className="mb-4">Checking certificate…</p>}
    {record && <section className="panel space-y-4">
      <h2 className="text-xl font-semibold">{record.documentType}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm">
        <dt className="font-semibold">Issuer</dt><dd>{record.issuer}</dd>
        <dt className="font-semibold">Issued</dt><dd><time dateTime={record.issuedAt}>{record.issuedAt.slice(0, 10)}</time></dd>
        <dt className="font-semibold">Status</dt><dd>{record.status === 'revoked' ? 'Revoked' : 'Active'}</dd>
      </dl>
      <p className="text-sm text-[#3d6155]">A copied QR code still opens the original certificate record. Check the PDF to verify the file itself.</p>
      <form onSubmit={checkPdf} className="space-y-4 border-t border-[#d9ddd3] pt-4">
        <label className="label block">Original PDF (up to 4 MB)
          <input className="field" name="pdf" type="file" accept=".pdf,application/pdf" required disabled={pending} />
        </label>
        <Button type="submit" label="Check PDF integrity" variant="primary" isDisabled={pending} />
      </form>
      {integrity && <p role="status" className="rounded-lg bg-[#e7eee2] p-3">
        {integrity === 'mismatch' ? 'This PDF differs from the issued file.' : 'Authentic PDF · ' + record.status}
      </p>}
    </section>}
  </div>
}
