# Certify — ARCHITECTURE

## Implementation

The [README](README.md) describes the running local architecture and the AWS implementation. The [SAM stack](infra/template.yaml) uses one DynamoDB table with typed key prefixes for organizations, membership, templates, document reservations, certificates, audit rows, batches and jobs. Document and audit writes use DynamoDB transactions. S3 PDF downloads are relayed through an authorized API endpoint. The dedicated single-issuance Lambda and the batch worker hold KMS signing permissions. AWS provisioning and live integration tests remain pending.

## Technology decisions

React + Vite, JavaScript, Tailwind CSS, Astryx by meta React Router if needed; Monaco editor (@monaco-editor/react); Handlebars or a restricted placeholder renderer; Node.js Lambda and AWS SDK v3; Puppeteer-core with compatible Chromium (e.g. @sparticuz/chromium or Lambda container image); qrcode; PapaParse for CSV. DynamoDB, private S3, Cognito, API Gateway HTTP API, KMS asymmetric signing key, SQS, Amplify Hosting, CloudWatch. Prefer simple modular code. Fabric.js drag-and-drop editor was considered but replaced by code studio for speed. No Flutter or MongoDB needed. Infrastructure as code via SAM or CDK is a proposed choice; pick one and document it. Do not provision paid resources without user approval.

## Architecture and flows

Frontend (Amplify) -> Cognito JWT -> API Gateway -> Lambda -> DynamoDB/S3. Public verification endpoints do not require login but are rate-limited.

Issuance: authorize issuer -> validate template/version and data -> allocate stable unique certificate ID -> generate verification QR -> render finalized PDF -> hash exact bytes -> KMS Sign -> store immutable PDF in private S3 and signature/digest/status in DynamoDB -> mark issued -> optional event and email. Never modify PDF after hashing. Store detached signature, not an embedded PAdES/PDF signature; do not advertise Adobe-compatible digital signing.

Bulk: upload CSV -> validate headers and rows -> create batch and stable per-row IDs -> SQS messages containing job IDs (not full personal data) -> Lambda workers generate certificates -> conditional status updates -> batch progress -> optional completion event. SQS is at-least-once: use idempotent job records, conditional writes, retry handling, DLQ and partial batch failure reporting. Use deterministic S3 keys, reconcile incomplete writes, and never overwrite an already issued PDF. Limit concurrency to protect KMS and rendering quotas. Do not count retries twice.

EventBridge (optional): route CertificateIssued, CertificateRevoked and BatchCompleted events to notification/audit consumers. Publish only after successful persistence; use outbox/stream approach if reliable event delivery is required. SNS fans out notifications; SES sends recipient emails (sandbox restrictions apply). Step Functions optional for more elaborate workflows, not required alongside SQS. CloudWatch logs and alarms; CloudTrail for AWS API audit, application audit table for business actions.

## Cryptographic verification

Use SHA-256 over final PDF bytes (32-byte binary digest, hex for storage). Create KMS asymmetric SIGN_VERIFY key, e.g. ECC_NIST_P256 with ECDSA_SHA_256. Sign with MessageType DIGEST; do not accidentally hash the digest again. Store base64 signature, key ARN, algorithm and digest. Verify via KMS Verify with same digest/algorithm or trusted public key. Restrict Sign permission to issuance worker. Never accept arbitrary key IDs or signatures from verifier input. Retain old trusted public keys for existing documents when rotating keys.

Quick verification: QR/ID lookup shows issuer, document type, minimal approved metadata and current status. A copied QR can still point to a real record; explicitly state that QR lookup does not validate the presented file.
Deep verification: user supplies certificate ID and original PDF, compute digest, compare to stored digest, verify stored signature against trusted issuer key, check active/revoked status. Return distinct results: authentic and active, authentic but revoked, modified/mismatched, unknown, or verification unavailable. A revoked document can still have a valid signature. Scanned/printed PDFs cannot be validated by exact byte hash. Optional OCR only compares visible details. Offline verification cannot guarantee current revocation status.

## AI design and rendering security

Bedrock receives design prompt and allowed placeholder schema, returns structured JSON with HTML/CSS and fields. Validate output, show preview and require issuer approval. Do not allow model to issue or sign documents directly. Use an available coding-capable Bedrock model; exact model and region are not selected. Test access early; manual template fallback is mandatory.
Treat all template code, including AI output, as untrusted. Allowlist HTML elements/attributes and CSS properties; prohibit scripts, event handlers, iframes, forms, external URLs, CSS imports, unsafe URL schemes and arbitrary template helpers. Escape dynamic data; avoid triple-brace interpolation and prototype access. Use sandboxed iframe without scripts or same-origin access, restrictive CSP. Render server-side with JavaScript disabled, network blocked, strict time/memory/input limits and isolated low-privilege renderer. Prefer separate rendering worker without KMS signing privileges for production; do not rely on request interception alone as a security boundary. Do not expose AWS credentials to renderer. Reject invalid layouts and excessive resource use. For hackathon, restrict custom templates to trusted demo issuers and approved syntax if robust isolation is not ready.

## AWS setup and safety

Check region, Cognito, KMS asymmetric key permissions, Bedrock model access, SES sandbox, Lambda Chromium compatibility and quotas before relying on them. IAM least privilege, no root use, MFA, budget alerts (not hard caps), S3 block public access, encryption, restricted CORS, API throttling, CloudWatch logs without sensitive content. Keep AWS credentials out of browser, repo and .env examples. Use AWS CLI profiles/roles. Provide .env.example with nonsecret config. Document cleanup of billable resources. Use synthetic data only.

## Required frontend design system

Use React + Vite (JavaScript), Tailwind CSS and Astryx by Meta as the requested UI library. Before installation, verify the official Astryx project, package name, license, React compatibility and Tailwind integration; do not invent package names or APIs. If unavailable or incompatible, report the blocker and request approval before substituting another component library. Use Astryx components where supported, Tailwind for layout and custom styling, and Monaco for code editing. Keep certificate HTML/CSS independent of dashboard styles. Build responsive, accessible interfaces with keyboard navigation, visible focus, loading/error/empty states and consistent design tokens.
