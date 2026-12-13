# Certify — TASKS

## Phase status

- [x] Phase 1. Local single issuance and verification. Scaffold React, Tailwind and Astryx, issue a one-page PDF with a QR code and local signature, verify the PDF, revoke it, and inspect its audit history. Exercise the API and browser flows with automated tests.
- [x] Phase 2. Template gallery and versioned HTML/CSS studio with Monaco, validation, and sandboxed preview.
- [x] Phase 3. Cognito issuer access and platform approval, AWS SDK v3 integrations, and SAM infrastructure. Validate the live stack after approval.
- [x] Phase 4. CSV mapping, batch progress, durable job records, SQS workers, and retry tests.
- [x] Phase 5. Optional Bedrock design generation with draft validation and gallery fallback. Live model access tests require an approved deployment.

## Implementation order and acceptance tests
1. Scaffold repo, shared config and local mock mode clearly labeled. Define infrastructure and test AWS access.
2. Implement issuer auth/authorization, template gallery and code studio with preview and validation.
3. Implement PDF rendering and QR generation; test long names, fonts, one-page output.
4. Implement KMS signing, private S3 storage and DynamoDB records; test real AWS integration.
5. Implement public lookup, deep verification, revocation and audit. Test original PDF passes, edited PDF fails, copied QR does not imply integrity, revoked original remains cryptographically valid but inactive, unknown ID fails, unauthorized issuer denied.
6. Implement CSV mapping, SQS worker, progress and DLQ; test duplicate delivery and retry without duplicate issuance.
7. Add Bedrock design generation, optional EventBridge/SNS/SES if time permits. Test invalid AI output and fallback.
8. Deploy, run end-to-end tests, prepare demo and README. Never label mocks as real AWS integration.

Suggested six-hour/four-person split (unconfirmed): frontend/editor; backend/auth/data; rendering/KMS/verification; AWS infra/bulk/AI integration. First vertical slice: issue one certificate and verify it. Then bulk and AI. If time is short, defer notifications and advanced features rather than compromising core security.

## Execution checklist
- [x] Verify official Astryx packages, React 19 peer dependencies, MIT license and Tailwind integration. Scaffold React and Tailwind using Astryx. Monaco is part of Phase 2.
- [ ] Confirm AWS account access and budget before provisioning.
- [x] Implement the local authorized single issuance and verification flow.
- [x] Test changed PDF bytes, revocation and cross-organization access in local mode.
- [x] Decode the QR in the original and edited test PDFs and verify the edited file fails the integrity check.
- [x] Add versioned templates, CSV mapping and idempotent bulk workers.
- [x] Add Bedrock design generation. Notifications remain optional.
- [x] Document setup, architecture, tests, deployment and cleanup.
- [ ] Obtain approval and deploy the AWS stack and Amplify frontend.
- [ ] Run the live AWS smoke test, validate the configured Bedrock model, and demonstrate a QR scan on another device.
- [x] Verify that the custom Certify domain and Amplify preview can open Cognito sign-in and reach the public verification API.
- [x] Migrate the frontend, backend, runtime scripts, and tests to TypeScript with strict type checking.
- [x] Define a full-stack Amplify Gen 2 build using the Certify SAM services and generated frontend settings.
- [ ] Connect the development Git branch, deploy the full-stack app and run the authorized live smoke test before switching the custom domain.
