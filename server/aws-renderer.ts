import chromium from '@sparticuz/chromium'
import { renderPdf } from './pdf.ts'
import { maxPdfBytes } from './issuance.ts'
import { validateTemplate } from './templates.ts'
import { LayoutError } from './layout-error.ts'
import type { CertificateContent } from './types.ts'

export async function handler({ document, verifyUrl, template }: {
  document: CertificateContent; verifyUrl: string; template: unknown
}): Promise<{ pdf: string } | { layoutError: string }> {
  const validated = validateTemplate(template)
  try {
    const pdf = await renderPdf(document, verifyUrl, await chromium.executablePath(), validated, {
      args: chromium.args, headless: 'shell',
    })
    if (pdf.length > maxPdfBytes) return { layoutError: 'Certificate exceeds the verification upload limit.' }
    return { pdf: pdf.toString('base64') }
  } catch (error) {
    if (error instanceof LayoutError) return { layoutError: error.message }
    throw error
  }
}
