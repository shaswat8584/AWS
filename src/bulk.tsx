import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Divider } from '@astryxdesign/core/Divider'
import { ProgressBar } from '@astryxdesign/core/ProgressBar'
import Papa from 'papaparse'
import { ApiError, errorMessage, read, type BatchSubmission } from './api.ts'
import type { BatchProgress, Template } from './models.ts'

interface BulkProps {
  token: string
  template: Template
  onComplete: () => void
}

const fieldLabels: Record<string, string> = { recipientName: 'Recipient name', eventName: 'Event name' }

export default function Bulk({ token, template, onComplete }: BulkProps) {
  const [csv, setCsv] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [batchId, setBatchId] = useState('')
  const [progress, setProgress] = useState<BatchProgress | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [lookupId, setLookupId] = useState('')
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null)
  const latestFileRead = useRef(0)
  const fields = ['recipientName', 'eventName', ...template.fields]

  useEffect(() => {
    if (!batchId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      try {
        const report = await read<BatchProgress>('/batches/' + batchId, { token, signal: controller.signal })
        if (controller.signal.aborted) return
        setProgress(report)
        setError('')
        if (report.status === 'complete') onComplete()
        else timer = setTimeout(poll, 1500)
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(errorMessage(error))
          if (error instanceof ApiError && (error.status === 404 || error.status === 401)) setBatchId('')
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

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const fileRead = ++latestFileRead.current
    setError('')
    setCsv('')
    setHeaders([])
    setMapping({})
    const file = event.currentTarget.files?.[0]
    if (!file) return
    if (file.size > 100_000) return setError('Choose a CSV up to 100 KB.')
    try {
      const input = await file.text()
      if (fileRead !== latestFileRead.current) return
      const columns = Papa.parse<string[]>(input, { skipEmptyLines: 'greedy' }).data[0]?.map(value => value.trim())
      if (!columns?.length || new Set(columns).size !== columns.length || columns.some(column => !column)) {
        return setError('Use a header row with unique, nonempty column names.')
      }
      setCsv(input)
      setHeaders(columns)
      setMapping(Object.fromEntries(fields.map(field => [field, columns.includes(field) ? field : ''])))
    } catch (error) {
      if (fileRead === latestFileRead.current) setError(errorMessage(error))
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!csv || pending) return
    const form = event.currentTarget
    setError('')
    setPending(true)
    const body = { csv, mapping, templateId: template.templateId, templateVersion: template.version }
    const fingerprint = JSON.stringify(body)
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() }
    try {
      const result = await read<BatchSubmission>('/documents/bulk', {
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
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return <section className="panel space-y-5">
    <div>
      <h2 className="text-xl font-semibold">Bulk issuance</h2>
      <p className="mt-1 text-sm text-[#3d6155]">Issue up to 20 certificates using <span className="font-medium text-[#102e26]">{template.name}</span>, version {template.version}.</p>
    </div>
    <form onSubmit={submit} className="space-y-4">
      <label className="label block">Recipient CSV
        <input className="field text-sm file:mr-3 file:rounded-md file:border-0 file:bg-[#e7eee2] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[#143e33]" type="file" accept=".csv,text/csv" onChange={selectFile} required disabled={pending} />
      </label>
      {headers.length > 0 && <div className="grid gap-3 rounded-lg bg-[#f6f6f0] p-4 md:grid-cols-2">
        {fields.map(field => <label className="label" key={field}>{fieldLabels[field] ?? field}
          <select className="field" value={mapping[field] ?? ''} required disabled={pending}
            onChange={event => setMapping({ ...mapping, [field]: event.target.value })}>
            <option value="">Select column</option>
            {headers.map(header => <option key={header}>{header}</option>)}
          </select>
        </label>)}
      </div>}
      <Button type="submit" label="Queue certificates" variant="primary" isDisabled={!csv || pending || (Boolean(batchId) && progress?.status !== 'complete')} />
    </form>
    {error && <p role="alert" className="alert-error">{error}</p>}
    {batchId && <div className="space-y-3 rounded-lg border border-[#d9ddd3] bg-[#f6f6f0] p-4">
      <p className="break-all font-mono text-xs text-[#3d6155]">Batch ID: {batchId}</p>
      {progress && <ProgressBar label="Batch progress" value={progress.completed + progress.failed} max={progress.total} hasValueLabel />}
      <p role="status" className="alert-status">{progress ? `${progress.completed} issued, ${progress.failed} failed, ${progress.total} total` : 'Checking batch progress…'}</p>
      {progress && <ul className="divide-y divide-[#d9ddd3] rounded-lg border border-[#d9ddd3] bg-white px-3 text-sm">
        {progress.rows.map(row => <li key={row.row} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <div className="flex items-center gap-2">
            <span className="font-medium">Row {row.row}</span>
            <Badge variant={row.state === 'completed' ? 'success' : row.state === 'failed' ? 'error' : 'neutral'} label={row.state} />
            {row.errorCode === 'ISSUER_INACTIVE' && <span className="text-xs text-red-800">Issuer access was removed</span>}
            {row.errorCode === 'ISSUANCE_RETRIES_EXHAUSTED' && <span className="text-xs text-red-800">Issuance failed after retries</span>}
          </div>
          {row.documentId && <a className="text-xs font-semibold underline" href={'/verify/' + row.documentId}>Verification page</a>}
        </li>)}
      </ul>}
    </div>}
    <Divider />
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault()
      if (lookupId.trim() !== batchId) {
        setProgress(null)
        setError('')
        setBatchId(lookupId.trim())
      }
    }}>
      <label className="label block">Check an existing batch
        <input className="field font-mono text-sm" value={lookupId} onChange={event => setLookupId(event.target.value)}
          placeholder="Batch ID" required maxLength={36} pattern="[a-fA-F0-9\-]{36}" />
      </label>
      <Button type="submit" label="Check batch progress" />
    </form>
  </section>
}
