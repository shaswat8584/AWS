import { parseFragment, serialize } from 'parse5'
import * as cssTree from 'css-tree'
import type { Template, TemplateDraft } from './types.ts'

const placeholder = /\{\{([a-z][a-z0-9_]{0,29})\}\}/g
const builtIns = new Set(['recipient_name', 'event_name', 'achievement', 'issue_date',
  'organization', 'certificate_id', 'qr_code'])
const tags = new Set('article section div p h1 h2 h3 h4 span strong em small br hr img ul li ol'.split(' '))
const properties = new Set(('color background-color border border-color border-width border-style border-radius ' +
  'border-top border-bottom padding padding-top padding-bottom padding-left padding-right margin margin-top margin-bottom ' +
  'margin-left margin-right font font-family font-weight font-size font-style line-height letter-spacing ' +
  'text-align text-transform text-decoration width max-width height max-height min-height display gap row-gap column-gap ' +
  'align-items justify-content flex-direction grid-template-columns box-sizing overflow-wrap list-style-type').split(' '))
const cssNodes = new Set(('StyleSheet Rule SelectorList Selector TypeSelector ClassSelector IdSelector Combinator ' +
  'Block Declaration Value Identifier Number Dimension Percentage Hash String Operator Function WhiteSpace').split(' '))
const functions = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'min', 'max', 'clamp', 'calc'])

export class InvalidInput extends Error {
  status = 400
}

export const gallery: Template[] = [
  {
    templateId: 'achievement', version: 1, name: 'Classic achievement',
    html: '<article><p>{{organization}}</p><h1>Certificate of Achievement</h1><p>Presented to</p><h2>{{recipient_name}}</h2><p>For participating in {{event_name}}</p><p>{{issue_date}}</p><img src="{{qr_code}}" alt="Verification QR" width="99" height="99"><small>{{certificate_id}}</small></article>',
    css: 'article { text-align: center; padding: 12mm 18mm; color: #153830; } h1 { font-size: 44px; margin: 12px 0; } h2 { font-size: 34px; margin: 12px 0; } p { margin: 10px 0; } small { display: block; font: 12px monospace; }',
    fields: [],
  },
  {
    templateId: 'recognition', version: 1, name: 'Modern recognition',
    html: '<article><p class="label">{{organization}}</p><h1>Certificate of Recognition</h1><p>Awarded to</p><h2>{{recipient_name}}</h2><p>{{event_name}}</p><p>{{issue_date}}</p><img src="{{qr_code}}" alt="Verification QR" width="88" height="88"><small>{{certificate_id}}</small></article>',
    css: 'article { padding: 15mm 22mm; color: #172c51; background-color: #edf3fa; font-family: sans-serif; } .label { letter-spacing: 3px; text-transform: uppercase; } h1 { font-size: 40px; margin: 15px 0; } h2 { font-size: 32px; margin: 12px 0; } p { margin: 8px 0; } small { display: block; font-size: 12px; }',
    fields: [],
  },
]

const escapedCharacters: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(value: unknown) {
  return String(value).replace(/[&<>"']/g, char => escapedCharacters[char])
}

export function validateTemplate(input: unknown): TemplateDraft {
  const { name, html, css, fields = [] } = (typeof input === 'object' && input !== null
    ? input : {}) as Partial<Record<keyof TemplateDraft, unknown>>
  if (typeof name !== 'string' || !name.trim() || name.length > 80 ||
    typeof html !== 'string' || !html.trim() || html.length > 9000 ||
    typeof css !== 'string' || css.length > 6000 || !Array.isArray(fields) || fields.length > 8 ||
    fields.some(field => typeof field !== 'string' || !/^[a-z][a-z0-9_]{0,29}$/.test(field) || builtIns.has(field)) ||
    new Set(fields).size !== fields.length) throw new InvalidInput('Enter a template name, supported HTML/CSS, and valid custom fields.')

  const allowedFields = new Set([...builtIns, ...fields])
  let qrCount = 0
  let hasId = false
  const fragment = parseFragment(html, { onParseError: () => { throw new InvalidInput('Template HTML is invalid.') } })
  const pending = [...fragment.childNodes]
  while (pending.length) {
    const node = pending.pop()
    if (!node) break
    if ('value' in node && node.nodeName === '#text') {
      for (const [, key] of node.value.matchAll(placeholder)) {
        if (!allowedFields.has(key) || key === 'qr_code') throw new InvalidInput('Use only declared fields in template text.')
        if (key === 'certificate_id') hasId = true
      }
      if (/[{}]/.test(node.value.replace(placeholder, ''))) throw new InvalidInput('Use {{field_name}} syntax for placeholders.')
      continue
    }
    if (!('tagName' in node) || !tags.has(node.tagName) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      throw new InvalidInput('Template contains an unsupported HTML element.')
    }
    for (const { name, value } of node.attrs) {
      if ((name === 'class' || name === 'id') && /^[a-z0-9_ -]{1,100}$/i.test(value)) continue
      if (node.tagName === 'img' && ((name === 'src' && value === '{{qr_code}}') ||
        (name === 'alt' && value.length <= 100 && !/[{}]/.test(value)) ||
        (['width', 'height'].includes(name) && /^(?:[1-9]\d?|1\d\d)$/.test(value)))) continue
      throw new InvalidInput('Template contains an unsupported HTML attribute.')
    }
    if (node.tagName === 'img') {
      if (!node.attrs.some(attr => attr.name === 'src') || !node.attrs.some(attr => attr.name === 'alt')) {
        throw new InvalidInput('The QR image requires src="{{qr_code}}" and alt text.')
      }
      qrCount++
    }
    pending.push(...node.childNodes)
  }
  if (qrCount !== 1 || !hasId) throw new InvalidInput('Include one verification QR image and the certificate ID.')

  let safeCss
  try {
    const sheet = cssTree.parse(css, { onParseError: error => { throw error } })
    cssTree.walk(sheet, node => {
      if (!cssNodes.has(node.type) || (node.type === 'Declaration' && (!properties.has(node.property) || node.important)) ||
        (node.type === 'Function' && !functions.has(node.name))) throw new Error('Unsupported CSS')
    })
    safeCss = cssTree.generate(sheet)
    if (/[<>]/.test(safeCss)) throw new Error('Markup in CSS')
  } catch {
    throw new InvalidInput('Use basic CSS selectors and supported layout, typography, and color properties. External assets are unavailable.')
  }
  const safeHtml = serialize(fragment)
  // Detect encoded braces that become active placeholders after parsing.
  if ((safeHtml.match(placeholder) ?? []).length !== (html.match(placeholder) ?? []).length) {
    throw new InvalidInput('Write placeholders explicitly.')
  }
  return { name: name.trim(), html: safeHtml, css: safeCss, fields }
}

export function certificateHtml(template: TemplateDraft, values: Record<string, string>) {
  // Scope the rules to certificate content through a dedicated iframe or renderer document.
  const content = template.html.replace(placeholder, (_, key: string) => escapeHtml(Object.hasOwn(values, key) ? values[key] : ''))
  const scoped = cssTree.parse(template.css)
  cssTree.walk(scoped, { visit: 'Selector', enter(selector) {
    selector.children.prependData({ type: 'Combinator', name: ' ' })
    selector.children.prependData({ type: 'ClassSelector', name: 'frame' })
    selector.children.prependData({ type: 'TypeSelector', name: 'main' })
  } })
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>@page{size:A4 landscape;margin:0}body{margin:0;background:#f7f4e8;color:#153830;font:18px Georgia,serif}
      .frame{margin:11mm;height:188mm;box-sizing:border-box;border:6px double #9c7940;overflow-wrap:anywhere;display:flow-root}
      </style><style>${cssTree.generate(scoped)}</style><main class="frame">${content}</main></html>`
}
