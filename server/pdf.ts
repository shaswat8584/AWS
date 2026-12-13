import puppeteer from 'puppeteer-core'
import type { LaunchOptions } from 'puppeteer-core'
import QRCode from 'qrcode'
import { PDFDocument } from 'pdf-lib'
import { certificateHtml, gallery } from './templates.ts'
import { LayoutError } from './layout-error.ts'
import type { CertificateContent, TemplateDraft } from './types.ts'

export async function prepareHtml(template: TemplateDraft, document: CertificateContent, verifyUrl: string) {
  const values = {
    ...document.fields,
    recipient_name: document.recipientName, event_name: document.eventName,
    issue_date: document.issuedAt.slice(0, 10), organization: document.issuer,
    certificate_id: document.documentId, achievement: document.achievement || document.eventName,
    qr_code: await QRCode.toDataURL(verifyUrl, { errorCorrectionLevel: 'M' }),
  }
  return certificateHtml(template, values)
}

export async function renderPdf(document: CertificateContent, verifyUrl: string, executablePath: string,
  template: TemplateDraft = gallery[0], launchOptions: LaunchOptions = {}) {
  const html = await prepareHtml(template, document, verifyUrl)
  const browser = await puppeteer.launch({ executablePath, headless: true, timeout: 15_000, ...launchOptions })
  try {
    const page = await browser.newPage()
    await page.setJavaScriptEnabled(false)
    await page.setOfflineMode(true)
    await page.emulateMediaType('print')
    await page.setViewport({ width: 1122, height: 794 })
    await page.setContent(html, { timeout: 10_000 })
    const fits = await page.$eval('main', main => {
      const qr = main.querySelector('img')
      if (!qr) return false
      const bounds = main.getBoundingClientRect()
      const image = qr.getBoundingClientRect()
      return main.scrollHeight <= main.clientHeight && main.scrollWidth <= main.clientWidth &&
        qr.complete && qr.naturalWidth > 0 && image.width >= 64 && image.height >= 64 &&
        image.top >= bounds.top && image.bottom <= bounds.bottom &&
        image.left >= bounds.left && image.right <= bounds.right
    })
    if (!fits) throw new LayoutError('Certificate exceeds the printable area or its QR code is too small.')
    const pdf = Buffer.from(await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: 10_000 }))
    if ((await PDFDocument.load(pdf)).getPageCount() !== 1) throw new LayoutError('Adjust the layout to fit on one page.')
    return pdf
  } finally {
    await browser.close()
  }
}
