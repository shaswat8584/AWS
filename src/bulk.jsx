import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import Papa from 'papaparse'
import { read } from './api.js'

export default function Bulk({ token, template, onComplete }) {
  const [csv, setCsv] = useState('')
  const [headers, setHeaders] = useState([])
  const [mapping, setMapping] = useState({})
  const [batchId, setBatchId] = useState('')
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [lookupId, setLookupId] = useState('')
  const attempt = useRef(null)
  const latestFileRead = useRef(0)
  const fields = ['recipientName', 'eventName', ...template.fields]
  const label = field => ({ recipientName: 'Recipient name', eventName: 'Event name' })[field] ?? field

  useEffect(() => {
    if (!batchId) return
    const controller = new AbortController()
    let timer
    async function poll() {
      try {
        const report = await read('/batches/' + batchId, { token, signal: controller.signal })
        if (controller.signal.aborted) return
        setProgress(report)
        setError('')
        if (report.status === 'complete') onComplete()
        else timer = setTimeout(poll, 1500)
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error.message)
          if (error.status === 404 || error.status === 401) setBatchId('')
          else timer = setTimeout(poll, 3000)
        }
      }
    }
    poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [batchId, token, onComplete])

  async function selectFile(event) {
    const fileRead = ++latestFileRead.current
    setError('')
    setCsv('')
    setHeaders([])
    setMapping({})
    const file = event.target.files[0]
    if (!file) return
    if (file.size > 100_000) return setError('Choose a CSV up to 100 KB.')
    try {
      const input = await file.text()
      if (fileRead !== latestFileRead.current) return
      const columns = Papa.parse(input, { skipEmptyLines: 'greedy' }).data[0]?.map(value => value.trim())
      if (!columns?.length || new Set(columns).size !== columns.length || columns.some(column => !column)) {
        return setError('Use a header row with unique, nonempty column names.')
      }
      setCsv(input)
      setHeaders(columns)
      setMapping(Object.fromEntries(fields.map(field => [field, columns.includes(field) ? field : ''])))
    } catch (error) {
      if (fileRead === latestFileRead.current) setError(error.message)
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (!csv || pending) return
    const form = event.currentTarget
    setError('')
    setPending(true)
    const body = { csv, mapping, templateId: template.templateId, templateVersion: template.version }
    const fingerprint = JSON.stringify(body)
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() }
    try {
      const result = await read('/documents/bulk', {
        token, body, method: 'POST', headers: { 'Idempotency-Key': attempt.current.key },
      })
      attempt.current = null
      form.reset()
      setCsv('')
      setHeaders([])
      setMapping({})
      if (result.batchId !== batchId) {
        setProgress(null)
        setBatchId(result.batchId)
      }
    } catch (error) {
      setError(error.message)
    } finally {
      setPending(false)
    }
  }

  return <section className="panel space-y-4">
    <h2 className="text-xl font-semibold">Bulk issuance</h2>
    <p className="text-sm text-[#3d6155]">Issue up to 20 certificates using {template.name}, version {template.version}.</p>
    <form onSubmit={submit} className="space-y-4">
      <label className="label block">Recipient CSV
        <input className="field" type="file" accept=".csv,text/csv" onChange={selectFile} required disabled={pending} />
      </label>
      {headers.length > 0 && <div className="grid gap-3 md:grid-cols-2">
        {fields.map(field => <label className="label" key={field}>{label(field)}
          <select className="field" value={mapping[field] ?? ''} required disabled={pending}
            onChange={event => setMapping({ ...mapping, [field]: event.target.value })}>
            <option value="">Select column</option>
            {headers.map(header => <option key={header}>{header}</option>)}
          </select>
        </label>)}
      </div>}
      <Button type="submit" label="Queue certificates" variant="primary" isDisabled={!csv || pending || (batchId && progress?.status !== 'complete')} />
    </form>
    {error && <p role="alert">{error}</p>}
    {batchId && <div className="space-y-2">
      <p className="break-all text-sm">Batch ID {batchId}</p>
      <p role="status">{progress ? `${progress.completed} issued, ${progress.failed} failed, ${progress.total} total` : 'Checking batch progress…'}</p>
      {progress && <ul className="list-inside list-disc text-sm">
        {progress.rows.map(row => <li key={row.row}>Row {row.row} · {row.state}
          {row.documentId && <> · <a className="underline" href={'/verify/' + row.documentId}>Verification page</a></>}
          {row.errorCode === 'ISSUER_INACTIVE' && ' · Issuer access was removed'}
          {row.errorCode === 'ISSUANCE_RETRIES_EXHAUSTED' && ' · Issuance failed after retries'}
        </li>)}
      </ul>}
    </div>}
    <form className="space-y-3 border-t border-[#d9ddd3] pt-4" onSubmit={event => {
      event.preventDefault()
      if (lookupId.trim() !== batchId) {
        setProgress(null)
        setError('')
        setBatchId(lookupId.trim())
      }
    }}>
      <label className="label block">Check an existing batch
        <input className="field" value={lookupId} onChange={event => setLookupId(event.target.value)}
          placeholder="Batch ID" required maxLength={36} pattern="[a-fA-F0-9\-]{36}" />
      </label>
      <Button type="submit" label="Check batch progress" />
    </form>
  </section>
}
