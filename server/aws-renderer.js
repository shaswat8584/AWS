import chromium from '@sparticuz/chromium'
import { renderPdf } from './pdf.js'
import { maxPdfBytes } from './issuance.js'
import { validateTemplate } from './templates.js'
import { LayoutError } from './layout-error.js'

export async function handler({ document, verifyUrl, template }) {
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
