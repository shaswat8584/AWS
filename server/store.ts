import { DatabaseSync } from 'node:sqlite'
import type { AuditEvent, Batch, BatchJob, CertifyStore, DocumentRow, JobRef, Template } from './types.ts'

function storedJson<T>(value: unknown): T {
  if (typeof value !== 'string') throw new Error('Stored JSON is missing.')
  return JSON.parse(value) as T
}

export function openStore(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, request_key TEXT NOT NULL,
      issued_at TEXT NOT NULL, body TEXT NOT NULL, pdf BLOB NOT NULL,
      revoked_at TEXT, UNIQUE (organization_id, request_key)
    );
    CREATE TABLE IF NOT EXISTS audit (
      sequence INTEGER PRIMARY KEY, document_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, action TEXT NOT NULL, timestamp TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS templates (
      id TEXT NOT NULL, organization_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (id, version)
    );
    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, request_key TEXT NOT NULL, body TEXT NOT NULL,
      UNIQUE (organization_id, request_key)
    );
    CREATE TABLE IF NOT EXISTS jobs (
      batch_id TEXT NOT NULL, row_id INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (batch_id, row_id)
    );
    CREATE TABLE IF NOT EXISTS approved_issuers (
      subject TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, approved_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active'
    );
  `)
  try { db.exec("ALTER TABLE approved_issuers ADD COLUMN status TEXT NOT NULL DEFAULT 'active'") } catch {}
  const byId = db.prepare('SELECT * FROM documents WHERE id = ?')
  const byKey = db.prepare('SELECT * FROM documents WHERE organization_id = ? AND request_key = ?')
  const list = db.prepare('SELECT id, organization_id, issued_at, body, revoked_at FROM documents WHERE organization_id = ? ORDER BY issued_at DESC LIMIT 100')
  const insert = db.prepare('INSERT INTO documents (id, organization_id, request_key, issued_at, body, pdf) VALUES (?, ?, ?, ?, ?, ?)')
  const revoke = db.prepare('UPDATE documents SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
  const addAudit = db.prepare('INSERT INTO audit (document_id, actor_id, action, timestamp) VALUES (?, ?, ?, ?)')
  const audit = db.prepare('SELECT actor_id AS actorId, action, timestamp FROM audit WHERE document_id = ? ORDER BY sequence')

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // The document table and SELECT projections define these shapes.
  const getDocument = (id: string) => byId.get(id) as unknown as DocumentRow | undefined
  const getRequest = (org: string, key: string) => byKey.get(org, key) as unknown as DocumentRow | undefined

  return {
    close: () => db.close(),
    get: getDocument,
    list: org => list.all(org) as unknown as DocumentRow[],
    audit: id => audit.all(id) as unknown as AuditEvent[],
    findRequest: getRequest,
    approveIssuer(organizationId, name, subject, actorId) {
      return transaction(() => {
        const priorSubject = db.prepare('SELECT * FROM approved_issuers WHERE subject = ?').get(subject)
        if (priorSubject) return priorSubject.organization_id === organizationId && priorSubject.name === name
        const priorOrg = db.prepare('SELECT name FROM approved_issuers WHERE organization_id = ? LIMIT 1').get(organizationId)
        if (priorOrg && priorOrg.name !== name) return false
        db.prepare("INSERT INTO approved_issuers (subject, organization_id, name, approved_by, status) VALUES (?, ?, ?, ?, 'active')").run(subject, organizationId, name, actorId)
        return true
      })
    },
    listIssuers(actorId) {
      return db.prepare(
        'SELECT organization_id AS organizationId, name, subject, status FROM approved_issuers WHERE approved_by = ? ORDER BY rowid DESC',
      ).all(actorId) as unknown as import('./types.ts').ApprovedIssuer[]
    },
    setIssuerStatus(subject, status, actorId) {
      const changed = db.prepare('UPDATE approved_issuers SET status = ? WHERE subject = ? AND approved_by = ?').run(status, subject, actorId)
      if (!changed.changes) return undefined
      return db.prepare(
        'SELECT organization_id AS organizationId, name, subject, status FROM approved_issuers WHERE subject = ?',
      ).get(subject) as unknown as import('./types.ts').ApprovedIssuer | undefined
    },
    templates(org) {
      return db.prepare('SELECT body FROM templates WHERE organization_id = ? ORDER BY version DESC').all(org)
        .map(row => storedJson<Template>(row.body))
    },
    template(org, id, version) {
      const row = db.prepare('SELECT body FROM templates WHERE organization_id = ? AND id = ? AND (? IS NULL OR version = ?) ORDER BY version DESC LIMIT 1')
        .get(org, id, version ?? null, version ?? null)
      return row && storedJson<Template>(row.body)
    },
    saveTemplate(org, template, baseVersion) {
      return transaction(() => {
        const latest = db.prepare('SELECT MAX(version) AS latest FROM templates WHERE id = ? AND organization_id = ?')
          .get(template.templateId, org)?.latest
        if ((latest ?? 0) !== baseVersion) return null
        const saved = { ...template, version: baseVersion + 1 }
        db.prepare('INSERT INTO templates VALUES (?, ?, ?, ?)').run(saved.templateId, org, saved.version, JSON.stringify(saved))
        return saved
      })
    },
    createBatch(batch, jobs) {
      return transaction(() => {
        const existing = db.prepare('SELECT body FROM batches WHERE organization_id = ? AND request_key = ?')
          .get(batch.organizationId, batch.requestKey)
        if (existing) return storedJson<Batch>(existing.body)
        db.prepare('INSERT INTO batches VALUES (?, ?, ?, ?)').run(batch.batchId, batch.organizationId, batch.requestKey, JSON.stringify(batch))
        const insertJob = db.prepare("INSERT INTO jobs VALUES (?, ?, 'queued', ?)")
        jobs.forEach(job => insertJob.run(batch.batchId, job.rowId, JSON.stringify(job)))
        return batch
      })
    },
    batch(id) {
      const row = db.prepare('SELECT body FROM batches WHERE id = ?').get(id)
      return row && storedJson<Batch>(row.body)
    },
    jobs(batchId) {
      return db.prepare('SELECT body, state FROM jobs WHERE batch_id = ? ORDER BY row_id').all(batchId)
        .map(row => ({ ...storedJson<Omit<BatchJob, 'state'>>(row.body), state: row.state as BatchJob['state'] }))
    },
    pendingJobs() {
      const rows = db.prepare("SELECT batch_id AS batchId, row_id AS rowId FROM jobs WHERE state = 'queued' ORDER BY rowid LIMIT 20").all()
      return rows as unknown as JobRef[]
    },
    finishJob(batchId, rowId, state, result) {
      const row = db.prepare('SELECT body FROM jobs WHERE batch_id = ? AND row_id = ?').get(batchId, rowId)
      if (row) db.prepare("UPDATE jobs SET state = ?, body = ? WHERE batch_id = ? AND row_id = ? AND state = 'queued'")
        .run(state, JSON.stringify({ ...storedJson<Omit<BatchJob, 'state'>>(row.body), ...result }), batchId, rowId)
    },
    issue(document, pdf, actor, key) {
      return transaction(() => {
        const existing = getRequest(actor.organizationId, key)
        if (existing) return { row: existing, created: false }
        const { documentId, issuedAt } = document
        insert.run(documentId, actor.organizationId, key, issuedAt, JSON.stringify(document), pdf)
        addAudit.run(documentId, actor.id, 'issued', issuedAt)
        const row = getDocument(documentId)
        if (!row) throw new Error('Issued document was not saved.')
        return { row, created: true }
      })
    },
    revoke(id, actor, timestamp) {
      return transaction(() => {
        if (revoke.run(timestamp, id).changes) addAudit.run(id, actor.id, 'revoked', timestamp)
        const row = getDocument(id)
        if (!row) throw new Error('Certificate not found after revocation.')
        return row
      })
    },
  } satisfies CertifyStore & { close(): void }
}
