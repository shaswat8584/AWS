import { useEffect, useState, type FormEvent } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Divider } from '@astryxdesign/core/Divider'
import { errorMessage, formText, read, type VerificationResult } from './api.ts'
import type { FileIntegrity, PublicCertificate } from './models.ts'

export function Verifier() {
  const id = location.pathname.split('/')[2] || ''
  const [record, setRecord] = useState<PublicCertificate | null>(null)
  const [integrity, setIntegrity] = useState<FileIntegrity | ''>('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(Boolean(id))

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    read<PublicCertificate>('/verify/' + encodeURIComponent(id), { signal: controller.signal })
      .then(setRecord)
      .catch(error => { if (!controller.signal.aborted) setError(errorMessage(error)) })
      .finally(() => { if (!controller.signal.aborted) setPending(false) })
    return () => controller.abort()
  }, [id])

  async function checkPdf(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!record) return
    const body = new FormData(event.currentTarget)
    body.set('documentId', record.documentId)
    setPending(true)
    setIntegrity('')
    setError('')
    try {
      const result = await read<VerificationResult>('/verify/file', { body, method: 'POST' })
      setRecord(result)
      setIntegrity(result.integrity)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return <div className="mx-auto max-w-2xl">
    <h1 className="display mb-3 text-4xl sm:text-5xl">Verify a certificate</h1>
    <p className="mb-8 text-[#3d6155]">Look up the issuer and current status, then check the original PDF.</p>
    <form className="panel mb-5 space-y-4" onSubmit={event => {
      event.preventDefault()
      const value = formText(new FormData(event.currentTarget), 'id')
      if (value) location.assign('/verify/' + encodeURIComponent(value))
    }}>
      <label className="label block">Certificate ID<input className="field font-mono text-sm" name="id" defaultValue={id} placeholder="e.g. 9f2c..." required maxLength={100} /></label>
      <Button type="submit" label="Look up certificate" variant="primary" />
    </form>
    {error && <p role="alert" className="alert-error mb-4">{error}</p>}
    {pending && <p role="status" className="alert-status mb-4">Checking certificate…</p>}
    {record && <section className="panel space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{record.documentType}</h2>
        <Badge variant={record.status === 'revoked' ? 'error' : 'success'} label={record.status === 'revoked' ? 'Revoked' : 'Active'} />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 rounded-lg bg-[#f6f6f0] p-4 text-sm">
        <dt className="font-semibold text-[#3d6155]">Issuer</dt><dd className="font-medium">{record.issuer}</dd>
        <dt className="font-semibold text-[#3d6155]">Issued</dt><dd><time dateTime={record.issuedAt}>{record.issuedAt.slice(0, 10)}</time></dd>
        <dt className="font-semibold text-[#3d6155]">Status</dt><dd>{record.status === 'revoked' ? 'Revoked' : 'Active'}</dd>
      </dl>
      <p className="text-sm text-[#3d6155]">A copied QR code still opens the original certificate record. Check the PDF to verify the file itself.</p>
      <Divider />
      <form onSubmit={checkPdf} className="space-y-4">
        <label className="label block">Original PDF (up to 4 MB)
          <input className="field text-sm file:mr-3 file:rounded-md file:border-0 file:bg-[#e7eee2] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[#143e33]" name="pdf" type="file" accept=".pdf,application/pdf" required disabled={pending} />
        </label>
        <Button type="submit" label="Check PDF integrity" variant="primary" isDisabled={pending} />
      </form>
      {integrity && <p role="status" className={integrity === 'mismatch' ? 'alert-error' : 'alert-status'}>
        {integrity === 'mismatch' ? 'This PDF differs from the issued file.' : 'Authentic PDF · ' + record.status}
      </p>}
    </section>}
  </div>
}
