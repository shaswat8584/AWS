import { aws_cloudformation, aws_s3_assets } from 'aws-cdk-lib'
import type { Construct } from 'constructs'
import { fileURLToPath } from 'node:url'

interface CertifyStackOptions {
  publicOrigin: string
  cognitoDomainPrefix: string
  frontendAliasOrigin?: string
  bedrockModelId?: string
}

export function attachCertifyStack(scope: Construct, options: CertifyStackOptions) {
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url))
  const template = new aws_s3_assets.Asset(scope, 'SamTemplate', { path: file('../infra/template.yaml') })
  const app = new aws_s3_assets.Asset(scope, 'LambdaCode', { path: file('../.certify/lambda-release/application.zip') })
  const chromium = new aws_s3_assets.Asset(scope, 'ChromiumLayer', {
    path: file('../.certify/lambda-release/chromium-layer.zip'),
  })
  return new aws_cloudformation.CfnStack(scope, 'CertifyServices', {
    templateUrl: template.httpUrl,
    parameters: {
      LambdaArtifactBucket: app.s3BucketName,
      LambdaArtifactKey: app.s3ObjectKey,
      ChromiumArtifactKey: chromium.s3ObjectKey,
      PublicOrigin: options.publicOrigin,
      CognitoDomainPrefix: options.cognitoDomainPrefix,
      FrontendAliasOrigin: options.frontendAliasOrigin ?? '',
      BedrockModelId: options.bedrockModelId ?? '',
    },
  })
}
