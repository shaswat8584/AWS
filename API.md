# Certify — API

## Data model (proposed simple DynamoDB tables)
- Organizations: organizationId PK, name, verified, keyArn, createdAt.
- Users: userId PK (Cognito sub), organizationId, role, status.
- Templates: templateId PK, version SK, organizationId, name, html/css or S3 references, fields, assetKeys, createdAt. Immutable versions after use.
- Documents: documentId PK, organizationId, templateId/version, minimal publicMetadata, privateMetadata (if needed), digestHex, signatureBase64, keyArn, algorithm, s3Key, status, issuedAt, revokedAt, revocationReason (private by default). GSI organizationId + issuedAt for issuer listing.
- Batches: batchId PK, organizationId, total, completed, failed, status, createdAt.
- Jobs: batchId PK + rowId SK (or jobId PK), documentId, status, attempts, errorCode; stable idempotency key.
- AuditLogs: documentId PK + timestamp/eventId SK, actorId, organizationId, action, timestamp. Append-only application permissions.
Keep private assets and PDFs in S3; use short-lived authorized presigned URLs. Avoid scans for normal queries. Validate DynamoDB item size; store large template code/assets in S3.

## API contract (proposed)
- GET/POST /templates; GET /templates/:id; POST /templates/:id/versions
- POST /templates/generate (optional Bedrock)
- POST /documents (single issue; return ID/status)
- POST /documents/bulk (validated CSV or S3 upload reference; return batchId)
- GET /documents; GET /documents/:id; GET /documents/:id/download
- PATCH /documents/:id/revoke (issuer only; audit)
- GET /documents/:id/audit
- GET /batches/:id
- GET /verify/:id (public minimal record)
- POST /verify/file (ID + bounded PDF upload; for larger files use temporary private S3 upload with lifecycle deletion)
Use consistent JSON error responses, input schemas, pagination and server-side authorization. Do not trust organizationId or role supplied by client. Validate JWT issuer/audience and membership. Never expose private S3 paths, raw personal data or internal errors publicly.

## API conventions
Use JSON for metadata, bounded multipart or presigned uploads for files. Return 202 for queued issuance, 400 for invalid input, 401/403 for authentication/authorization failures, 404 for missing records, 409 for conflicts and 429 for throttling. Public verification results must distinguish integrity from revocation. Use stable idempotency keys for issuance and bulk jobs. Never return private metadata in public endpoints.

## Implemented request details

| Route | Request and result |
| --- | --- |
| `GET /session` | Returns the signed-in role and the organization display name for an issuer. |
| `POST /admin/issuers` | Platform administrators send `organizationId`, `name`, and a Cognito `subject`. Returns 201 after approval. |
| `POST /templates` | Accepts `name`, `html`, `css`, and an optional `fields` array. Returns the saved version. |
| `POST /templates/:id/versions` | Also accepts `baseVersion`. Concurrent edits based on an older version receive 409. |
| `POST /templates/preview` | Accepts an unsaved template and returns rendered HTML using synthetic data for a sandboxed iframe. |
| `POST /templates/generate` | Accepts `prompt`. Returns a validated draft when Bedrock is configured. |
| `POST /documents` | Requires `Idempotency-Key`. Send `recipientName`, `eventName`, optional `templateId` and `templateVersion`, and any custom `fields` as a key-value object. Returns 201 on issuance or 200 on replay. |
| `POST /documents/bulk` | Requires `Idempotency-Key`. Send `csv`, optional `mapping` from required fields to CSV headers, and the template ID and version. Returns 202 with `batchId`. |
| `GET /batches/:id` | Returns issuer-scoped counts and row outcomes. |
| `GET /documents/:id/download` | Streams the PDF to the authorized issuer through the API. |
| `POST /verify/file` | Accepts multipart `documentId` and `pdf` up to 4 MB. Returns `authentic` or `mismatch` alongside `active` or `revoked`. |
