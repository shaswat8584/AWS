import { randomUUID } from 'node:crypto'
import Papa from 'papaparse'
import { hash, issuanceData, selectTemplate, validKey } from './issuance.js'
import { InvalidInput } from './templates.js'

export function parseBulk({ csv, mapping }, template) {
  if (typeof csv !== 'string' || !csv.trim() || Buffer.byteLength(csv) > 100_000) {
    throw new InvalidInput('Upload a CSV up to 100 KB.')
  }
  const { data, errors } = Papa.parse(csv, { skipEmptyLines: 'greedy' })
  const headers = data.shift()?.map(value => value.trim())
  if (errors.length || !headers?.length || new Set(headers).size !== headers.length ||
    headers.some(header => !header) || data.length < 1 || data.length > 20) {
    throw new InvalidInput('Use a CSV with unique column names and 1–20 data rows.')
  }
  const required = ['recipientName', 'eventName', ...template.fields]
  const indices = required.map(field => headers.indexOf(mapping?.[field] ?? field))
  if (indices.some(index => index < 0)) throw new InvalidInput('Map every certificate field to a CSV column.')
  return data.map((values, index) => {
    try {
      if (values.length !== headers.length) throw new InvalidInput('The number of columns differs from the header.')
      const [recipientName, eventName, ...other] = indices.map(column => values[column])
      const fields = Object.fromEntries(template.fields.map((field, i) => [field, other[i]]))
      return issuanceData({ recipientName, eventName, fields }, template)
    } catch (error) {
      if (!(error instanceof InvalidInput)) throw error
      throw new InvalidInput(`CSV data row ${index + 1}. ${error.message}`)
    }
  })
}

export function createBulk({ store, issue, publish, resolveJobActor }) {
  return {
    async submit(actor, requestKey, body) {
      if (!validKey(requestKey)) throw new InvalidInput('A valid idempotency key is required.')
      const template = await selectTemplate(store, actor.organizationId, body)
      const rows = parseBulk(body, template)
      const batchId = randomUUID()
      const fingerprint = hash(JSON.stringify(rows))
      const batch = await store.createBatch({
        batchId, organizationId: actor.organizationId, requestKey, actor, fingerprint, createdAt: new Date().toISOString(),
      }, rows.map((data, rowId) => ({ rowId, data })))
      if (batch.fingerprint !== fingerprint) throw Object.assign(new Error('This batch key already refers to different rows.'), { status: 409 })
      const jobs = await store.jobs(batch.batchId)
      if (batch.batchId !== batchId) {
        await publish(jobs.filter(job => job.state === 'queued').map(job => ({ batchId: batch.batchId, rowId: job.rowId })))
      }
      return batch.batchId
    },
    async progress(actor, batchId) {
      const batch = await store.batch(batchId)
      if (!batch || batch.organizationId !== actor.organizationId) return null
      const jobs = await store.jobs(batchId)
      const completed = jobs.filter(job => job.state === 'completed').length
      const failed = jobs.filter(job => job.state === 'failed').length
      return {
        batchId, total: jobs.length, completed, failed,
        status: completed + failed === jobs.length ? 'complete' : 'processing',
        rows: jobs.map(({ rowId, state, documentId, errorCode }) => ({ row: rowId + 1, state, documentId, errorCode })),
      }
    },
    async process({ batchId, rowId }, { exhausted = false } = {}) {
      const batch = await store.batch(batchId)
      const job = batch && (await store.jobs(batchId)).find(job => job.rowId === rowId)
      if (job?.state !== 'queued') return
      const key = `bulk_${batchId}_${rowId}`
      const actor = !exhausted && (resolveJobActor ? await resolveJobActor(batch.actor.id) : batch.actor)
      if (!actor || actor.organizationId !== batch.organizationId) {
        const existing = await store.findRequest(batch.organizationId, key)
        await store.finishJob(batchId, rowId, existing ? 'completed' : 'failed',
          existing ? { documentId: existing.id } : { errorCode: exhausted ? 'ISSUANCE_RETRIES_EXHAUSTED' : 'ISSUER_INACTIVE' })
        return
      }
      const template = await selectTemplate(store, batch.organizationId, job.data)
      const { row } = await issue(actor, key, job.data, template)
      await store.finishJob(batchId, rowId, 'completed', { documentId: row.id })
    },
  }
}

export function startLocalWorker(store, bulk) {
  let busy = false
  const attempts = new Map()
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      for (const job of await store.pendingJobs()) {
        const key = `${job.batchId}/${job.rowId}`
        try {
          await bulk.process(job)
          attempts.delete(key)
        } catch {
          const count = (attempts.get(key) ?? 0) + 1
          attempts.set(key, count)
          if (count >= 3) {
            await bulk.process(job, { exhausted: true })
            attempts.delete(key)
          }
        }
      }
    } catch (error) {
      console.error('Local queue worker failed', error.name)
    } finally {
      busy = false
    }
  }, 1000)
  timer.unref()
  return () => clearInterval(timer)
}
