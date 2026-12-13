# Certify — PRD

## Objective
Build an AWS-native document issuance and verification platform for AWS CodeQuest, Track 4: Real Paper. Organizations create custom certificates, issue them individually or in bulk, and allow recruiters or other recipients to verify authenticity, integrity and revocation status. The differentiator is AI-assisted editable certificate design combined with cryptographic verification, not merely QR generation.

## Hackathon constraints
Source: AWS CodeQuest Track Guide, page 3 (Real Paper) and page 5 (all tracks). Only trusted issuers may create records; public verification must disclose minimal personal information. Use fictional sample data, not real personal, medical or payment data. Use DynamoDB or RDS PostgreSQL, not Aurora. The guide suggests Lambda, S3, DynamoDB, KMS and API Gateway as starter services; Step Functions, SES, CloudFront, Cognito and CloudTrail as extensions. Original solutions are encouraged. The detailed judging rubric, actual time limit and team size are not confirmed; a six-hour, four-person plan below is only a planning assumption.

## Product scope
Product name: Certify. Roles: platform admin (approves organizations), authorized issuer (designs, issues and revokes its own documents), public verifier (limited read-only verification). Recipient wallet is optional.

MVP:
- Authorized issuer authentication and organization-scoped access.
- Template gallery and HTML/CSS code studio with live preview, dynamic placeholders and saved template versions.
- Individual issuance and CSV bulk issuance with validation and progress.
- Generate final PDF with unique ID and QR linking to public verification page.
- SHA-256 digest and asymmetric AWS KMS signature; private S3 storage and DynamoDB record.
- Public QR lookup, uploaded PDF integrity check and revocation.
- Audit history of issuance and revocation.

Stretch: Bedrock prompt-to-template generation (high-value differentiator; implement after core pipeline or in parallel), SES delivery, EventBridge/SNS notifications, offline signature verification, OCR-assisted printed document comparison, student wallet. Do not claim OCR or QR alone proves file integrity. No blockchain required. No custom ML training required.

## User experience
Pages: login, dashboard, template gallery, certificate studio, single issue form, bulk issue/CSV mapping, batch progress, certificate list/details/revoke, public verify page. Studio has HTML and CSS tabs, sandboxed live preview, sample data, save/version controls and optional AI prompt. Provide ready-made templates for nontechnical users. Design direction: clean modern dashboard; no fixed brand palette has been selected.

Template fields: recipient_name, event_name, achievement, issue_date, organization, certificate_id, qr_code; allow validated custom field keys. QR and ID are server-controlled. Visual signature images are decorative, not cryptographic signatures. Template example:
```html
<div class="certificate">
  <h1>Certificate of Achievement</h1>
  <p>This certificate is presented to</p>
  <h2>{{recipient_name}}</h2>
  <p>For participating in {{event_name}}</p>
  <p>{{issue_date}}</p>
  <img src="{{qr_code}}" width="100" alt="Verification QR">
  <p>{{certificate_id}}</p>
</div>
```
```css
@page { size: A4 landscape; margin: 0; }
body { margin: 0; }
.certificate { width: 297mm; height: 210mm; box-sizing: border-box; padding: 20mm; border: 8px double #b8860b; background: #fffdf5; text-align: center; font-family: Georgia, serif; }
h1 { color: #1e293b; } h2 { color: #b8860b; }
```
Use fixed page dimensions, bundled fonts, printBackground and preferCSSPageSize. Validate that content fits one page. Preview and PDF should match. Store assets in S3 and resolve approved assets to data URLs server-side.

## Demo and pitch
Use fictional organization and participants. Show prompt-to-template (or gallery fallback), edit HTML/CSS, preview, issue PDF, scan QR, upload original PDF, modify a copy and show mismatch, revoke original and show status change. Show bulk progress and AWS logs if implemented. Pitch: A QR code alone cannot prove a document has not been modified. Certify combines customizable issuance with cryptographic integrity, trusted issuers and revocation, making verification fast and reliable.

## Required frontend design system
Use React + Vite (JavaScript), Tailwind CSS and Astryx by Meta as the requested UI library. Before installation, verify the official Astryx project, package name, license, React compatibility and Tailwind integration; do not invent package names or APIs. If unavailable or incompatible, report the blocker and request approval before substituting another component library. Use Astryx components where supported, Tailwind for layout and custom styling, and Monaco for code editing. Keep certificate HTML/CSS independent of dashboard styles. Build responsive, accessible interfaces with keyboard navigation, visible focus, loading/error/empty states and consistent design tokens.
