# Certificate Creation Guide

This guide walks through approving an issuer, creating or customizing a certificate template, issuing single or bulk certificates, and verifying or revoking them in **Certify**.

---

## 1. Prerequisites: Approve an Issuer (AWS Cloud Mode)

In local mode, start `npm run api` and `npm run dev`, then sign in at `http://localhost:5173` using the issuer token printed in the API terminal.

In AWS Cloud mode, a **platform administrator** must first approve a Cognito user for an organization:

1. **Create the issuer user in AWS Cognito** (in the stack's User Pool) and copy their **`sub` (UUID)** attribute.
2. **Sign in as the platform admin** on the Certify app URL.
3. On the **Issuer approvals** screen, fill in:
   - **Organization ID:** Lowercase slug for the organization (2–60 chars, e.g. `northlight-learning`).
   - **Organization name:** Display name shown on certificates and `/verify` pages (e.g. `Northlight Learning`).
   - **Cognito user subject:** The issuer user's Cognito `sub` UUID.
4. Click **Approve issuer**.
   - Approved issuers appear under **Approved issuers** on the right, where the admin can **Disable** or **Re-enable** access at any time.

---

## 2. Choose or Customize a Template (Optional)

Before issuing, select an **Issuance template** (e.g. `achievement · v1`).

To customize a template:
1. Open the **Template studio** tab.
2. Select a gallery or custom template to load into the Monaco HTML/CSS editor.
3. Add custom text placeholders using `{{field_name}}` syntax (standard fields `{{recipientName}}`, `{{eventName}}`, `{{issuer}}`, `{{issuedAt}}`, `{{documentId}}`, and the QR code are handled automatically).
4. Click **Preview** to validate the HTML/CSS and inspect the rendered sample.
5. Save as a new template or a new version, then select that version in the **Issuance template** dropdown.

---

## 3. Issue a Single Certificate

1. Sign in to the **Issuer workspace** and stay on the **Single issuance** tab.
2. Select the **Issuance template** version.
3. Enter the required details:
   - **Recipient name** *(required, max 100 characters)*
   - **Event name** *(required, max 120 characters)*
   - Any **custom template fields** *(required, max 120 characters each)*
4. Click **Issue certificate**.
5. Once issued, you can **Download PDF** or open its **Verification page** (`/verify/<documentId>`).

*(Certificate ID, issue timestamp, SHA-256 digest, detached ECDSA signature, and QR code are generated automatically by the server.)*

---

## 4. Issue Certificates in Bulk (CSV)

1. Switch to the **Bulk issuance** tab and select the **Issuance template** version.
2. Prepare a CSV file with **1–20 data rows** (blank lines are ignored), for example:
   ```csv
   recipientName,eventName
   Avery Example,Design Fundamentals Workshop
   Riley Example,Design Fundamentals Workshop
   ```
3. Upload the CSV, map each CSV column to the matching certificate field (`recipientName`, `eventName`, and any custom template fields), and start the batch.
4. Track per-row progress (`queued`, `completed`, `failed`) in real time and download or inspect completed certificates.

---

## 5. Verify or Revoke a Certificate

- **Public Verification (`/verify` or `/verify/<documentId>`):**
  - Requires no login.
  - Displays issuer, certificate type, ID, issue date, and active/revoked status.
  - Accepts the original PDF (up to **4 MB**) to verify byte-for-byte integrity against the stored SHA-256 digest and detached ECDSA signature.
- **Revocation & Audit History:**
  - In the **Issuer workspace**, locate any certificate in **Recent certificates** (or look it up by ID) to view its **Audit history** (`issued`, `revoked`) or **Revoke** it. Revoked certificates immediately report `revoked` on `/verify`.
