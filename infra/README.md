# AWS deployment

Use a test AWS project and fictional data. Confirm the selected Region and budget before provisioning. These commands create billable resources and require approval. Prerequisites are AWS CLI, SAM CLI, Docker, Node.js 24, and an AWS CLI profile with the deployment permissions.

## Backend

Choose the exact HTTPS origin for the frontend, using either an Amplify Hosting branch URL or a custom domain you control. Use that origin throughout deployment so Cognito callbacks, CORS, and certificate QR codes agree.

```sh
cfn-lint infra/template.yaml
sam build --template-file infra/template.yaml
sam deploy --guided
```

In the guided deploy, use the AWS project's assigned Region. Supply `PublicOrigin` and a unique `CognitoDomainPrefix`, and allow SAM to create or use an ECR image repository for the Lambda image. Enable `BedrockModelId` only when a direct Converse-compatible foundation model is available and approved for the selected Region. The stack grants inference on that model ARN. The manual gallery remains available if generation fails. See [AWS SAM image builds](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/serverless-sam-cli-using-build.html).

The stack uses the Cognito Essentials tier and applies Cognito's default branding to the issuer app client. Both settings support the version 2 managed login page used by the frontend. See [Cognito managed login](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-managed-login.html).

API Gateway routes `POST /documents` to a dedicated issuance function. That function and the bulk worker can invoke the renderer, sign with KMS, and write PDFs to S3. The shared API function can verify signatures and read PDFs for authorized downloads.

## Frontend

Set the corresponding variables in `.env.local` or the frontend build environment using the stack outputs.

| Build variable | Stack output |
| --- | --- |
| `VITE_CERTIFY_API_URL` | `ApiUrl` |
| `VITE_CERTIFY_COGNITO_DOMAIN` | `CognitoDomain` |
| `VITE_CERTIFY_COGNITO_ISSUER` | `CognitoIssuer` |
| `VITE_CERTIFY_COGNITO_CLIENT_ID` | `CognitoClientId` |
| `VITE_CERTIFY_BEDROCK` | Set to `true` when a model ID is configured |

Run `npm ci` and `npm run build`. Deploy a ZIP with the contents of `dist/` at its root to the chosen Amplify branch. Use [the rewrite rules](amplify-rewrites.json) so direct QR links and the authorization callback load the application. See [Amplify Hosting manual deployments](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html).

## Issuer onboarding

Create a platform administrator and an issuer in the Cognito pool through the AWS console. Set up their sign-in independently. Retrieve the administrator's Cognito `sub` and add the following item to `RecordsTable` in DynamoDB using an authorized operator account. Replace the sample subject with the administrator's actual Cognito subject.

```json
{
  "pk": { "S": "USER#<cognito-admin-sub>" },
  "sk": { "S": "MEMBERSHIP" },
  "role": { "S": "admin" },
  "status": { "S": "active" }
}
```

After signing in, the administrator can approve an organization and an issuer using the issuer's Cognito subject. The issuer can then sign into the issuer workspace. Public verification requires no login. Signing out clears the browser's Cognito session. An operator can disable a membership by changing its status in DynamoDB.

## Smoke test

In an approved test deployment, set `CERTIFY_LIVE_API_URL` to the API origin and supply `CERTIFY_LIVE_TOKEN` through the shell environment using an approved test issuer's Cognito access token. Run `npm run test:aws`. It creates fictional single and batch certificates, exercises the live verification and queue paths, and revokes the resulting certificates. Keep the access token out of the repository and build variables. Also sign in on the hosted frontend and open a QR link directly to test Cognito and hosting redirects.

## Recovering queued jobs

DynamoDB Streams retains records for 24 hours. After a longer dispatcher outage, check the batch's `JOB#` records in DynamoDB. An authorized operator can send any job still marked `queued` to the issue queue with a JSON message containing only `batchId` and the numeric, zero-based `rowId`. The worker uses the original idempotency key so replaying a message preserves the certificate ID. See [DynamoDB Streams](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html).

## Cleanup

Delete the test Amplify app and use `sam delete` for the backend after the demo. The stack retains the DynamoDB table, private PDF bucket, and KMS key intentionally. If the data is no longer needed, have the project owner remove the retained bucket and table, schedule deletion of the signing key, and check ECR, SAM packaging artifacts, and CloudWatch log groups. Deleting the signing key will permanently affect verification of PDFs signed by that key.
