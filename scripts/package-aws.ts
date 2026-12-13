import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this script with npm run package:aws.')

const output = resolve('.certify', 'lambda-release')
mkdirSync(output, { recursive: true })
const scratch = mkdtempSync(join(output, 'build-'))
interface RuntimeManifest {
  name: string
  version: string
  dependencies: Record<string, string>
}
const manifest: RuntimeManifest = JSON.parse(readFileSync('package.json', 'utf8'))
const lock: { packages: Record<string, unknown> } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const appDependencies = [
  '@aws-sdk/client-bedrock-runtime', '@aws-sdk/client-dynamodb', '@aws-sdk/client-kms',
  '@aws-sdk/client-lambda', '@aws-sdk/client-s3', '@aws-sdk/client-sqs', '@aws-sdk/lib-dynamodb',
  '@codegenie/serverless-express', 'aws-jwt-verify', 'css-tree', 'express', 'multer',
  'papaparse', 'parse5', 'pdf-lib', 'puppeteer-core', 'qrcode',
]

function run(command: string, args: string[], directory: string) {
  const result = spawnSync(command, args, { cwd: directory, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`)
}

function install(directory: string, packages: string[]) {
  mkdirSync(directory, { recursive: true })
  const dependencies = Object.fromEntries(packages.map(name => {
    if (!manifest.dependencies[name]) throw new Error(`Missing runtime dependency ${name}`)
    return [name, manifest.dependencies[name]]
  }))
  const metadata = { name: manifest.name, version: manifest.version, type: 'module', dependencies }
  writeFileSync(join(directory, 'package.json'), JSON.stringify(metadata))
  writeFileSync(join(directory, 'package-lock.json'), JSON.stringify({
    ...lock, packages: { ...lock.packages, '': metadata },
  }))
  run(process.execPath, [npm!, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], directory)
}

function archive(directory: string, name: string) {
  const destination = join(output, name)
  rmSync(destination, { force: true })
  if (process.platform === 'win32') {
    run('tar.exe', ['-a', '-cf', destination, '-C', directory, '.'], directory)
  } else {
    run('zip', ['-qr', destination, '.'], directory)
  }
  console.log(`Packaged ${destination}`)
}

try {
  const app = join(scratch, 'app')
  install(app, appDependencies)
  run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.lambda.json', '--outDir', app], process.cwd())
  archive(app, 'application.zip')

  const layer = join(scratch, 'layer')
  install(join(layer, 'nodejs'), ['@sparticuz/chromium'])
  archive(layer, 'chromium-layer.zip')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
