# Certify

Certify is a certificate issuance and verification workspace for the AWS CodeQuest Real Paper track. See [the certificate creation guide](CERTIFICATE_CREATION.md), [the product requirements](PRD.md), [the architecture](ARCHITECTURE.md), and [the phase checklist](TASKS.md).

## Local setup

Use Node.js 24 or newer and an installed Chromium-based browser such as Chrome, Chromium, or Edge. Certify checks common installation paths. Set the browser path explicitly if your installation lives elsewhere.

```sh
npm ci
```

Run these commands in separate terminals from the project root.

```sh
npm run api
npm run dev
```

Open `http://localhost:5173` to view the Certify landing page and workspace. Sign in with the issuer token printed by the API terminal, enter fictional certificate details, and select **Issue certificate**. Download the PDF or open its verification page. The verification page accepts the original PDF and reports integrity and revocation status independently. Revocation and audit history are available in the issuer workspace. In AWS Cloud mode, platform admins can view **Approved issuers** and **Disable / Re-enable** issuer access from the **Issuer approvals** screen. See [the certificate creation guide](CERTIFICATE_CREATION.md) for the full step-by-step workflow.

Use **Template studio** to open a gallery template, edit its HTML and CSS, and save a new template or version. Select that version for either issuance workflow. **Bulk issuance** accepts a CSV of 1–20 rows and lets you map columns to certificate fields. For a quick demo, save this as `recipients.csv`.

```csv
recipientName,eventName
Avery Example,Design Fundamentals Workshop
Riley Example,Design Fundamentals Workshop
```

## Architecture

The frontend uses React 19, Vite, Tailwind CSS, Meta's Astryx components, and Monaco. In development, Vite proxies `/api` to Express on loopback port 4310. The API checks a local issuer token, renders a selected template version in Chromium, and stores the finished PDF, SHA-256 digest, detached ECDSA signature, and audit events in SQLite. The local signing key stays on the server's filesystem. A local worker processes jobs stored in SQLite.

The issuer token is regenerated on API restart. The local database and signing key persist across restarts. Recent certificates displays the latest 100 records. A localhost QR link is for use on the machine running the application. Public links from other devices require an externally reachable deployment.

The AWS mode uses Cognito managed login with PKCE, API Gateway HTTP API and Lambda, DynamoDB, private S3, and AWS KMS. The API verifies Cognito access tokens and checks membership and organization records before allowing issuer actions. A separate Lambda renders the PDF without S3 or KMS permissions. Issuance reserves a stable ID before writing a PDF in S3 with a write-once condition. A retry with the same idempotency key recovers the committed record or signs the original stored bytes after an interrupted write. DynamoDB commits the document record and audit together. The queue dispatcher publishes job IDs from DynamoDB Streams to SQS. The issue worker handles redelivery and the dead-letter consumer records exhausted jobs.

Public lookup returns the issuer, type, ID, issue date and status. File verification accepts up to 4 MB and verifies the submitted bytes against the stored digest and detached signature. Printed or scanned copies require the original digital PDF for a file integrity check. The preview and PDF use the same restricted template renderer with simple HTML and CSS, text placeholders, and a server-generated QR. Custom asset uploads, embedded PDF signatures, and optional email delivery are outside this implementation.

## Environment variables

Copy `.env.example` to `.env` if you need overrides. The API reads it on startup.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CERTIFY_BROWSER_PATH` | Auto-detected | Path to Chrome, Chromium, or Edge. Export it in the shell too when running tests with a custom browser. |
| `CERTIFY_PUBLIC_ORIGIN` | `http://localhost:5173` | Origin used in links and QR codes inside generated PDFs. |
| `CERTIFY_DATA_DIR` | `.certify` | Local directory for the database and signing key. |
| `VITE_CERTIFY_API_URL` | Local proxy | HTTPS API origin for the AWS frontend. |
| `VITE_CERTIFY_COGNITO_DOMAIN` | Unset | Cognito managed login origin. |
| `VITE_CERTIFY_COGNITO_ISSUER` | Unset | Cognito JWT issuer URL. |
| `VITE_CERTIFY_COGNITO_CLIENT_ID` | Unset | Public Cognito app client ID. |
| `VITE_CERTIFY_BEDROCK` | Unset | Enable the AI draft form with `true` when a model is configured in the AWS stack. |

## Tests

```sh
npm run typecheck
npm test
npm run build
```

The test suite uses a temporary SQLite store and launches Chromium. It covers issuer approval, authorization and organization scoping, template validation and versioning, CSV mapping, duplicate delivery and retries, failed jobs, PDF generation, QR decoding, file tampering, revocation, audit history, and persistence. It also drives the studio and verifier screens. AWS adapter tests use injected clients to check KMS digest handling, S3 retry recovery, SQS messages, and Bedrock draft parsing. The live smoke test is a separate opt-in script.

## Deployment and cleanup

The [AWS deployment runbook](infra/README.md) covers the Git-connected Amplify Gen 2 app, initial user approval, the live smoke test, and cleanup. For Lambda packaging, `npm run package:aws` compiles the TypeScript handlers to JavaScript and produces the application and Chromium layer ZIPs. AWS provisioning and live tests require approval.

Stop the two development processes to shut down Certify. To reset local state, remove `.certify/` or the configured data directory after stopping the API. That removes the stored certificates, audit records, and signing key used to verify those PDFs.
