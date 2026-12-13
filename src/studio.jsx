import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/css/css.contribution.js'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker'
import { read } from './api.js'

globalThis.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

export const templateKey = template => `${template.templateId}:${template.version}`

function CertificatePreview({ html }) {
  const container = useRef(null)
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / 1122)))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  return <div ref={container} className="overflow-hidden rounded border border-[#a2b2aa]" style={{ height: 794 * scale }}>
    <iframe title="Certificate preview" sandbox="" srcDoc={html} width={1122} height={794}
      style={{ maxWidth: 'none', transform: `scale(${scale})`, transformOrigin: 'top left' }} />
  </div>
}

export default function Studio({ token, templates, onSaved }) {
  const [source, setSource] = useState(templates[0])
  const [draft, setDraft] = useState(templates[0])
  const [fieldList, setFields] = useState(templates[0].fields.join(', '))
  const [language, setLanguage] = useState('html')
  const [preview, setPreview] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState(false)
  const fields = fieldList.split(',').map(field => field.trim()).filter(Boolean)
  const body = { name: draft.name, html: draft.html, css: draft.css, fields }
  const currentPreview = JSON.stringify(body)

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const { html } = await read('/templates/preview', {
          method: 'POST', token, body: JSON.parse(currentPreview), signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setPreview(html)
          setPreviewError('')
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setPreview('')
          setPreviewError(error.message)
        }
      }
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [currentPreview, token])

  const updateDraft = (next, template = next) => {
    setSource(template)
    setDraft(next)
    setFields(next.fields.join(', '))
    setError('')
    setNotice('')
  }

  async function save(asNew) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      const template = await read(asNew ? '/templates' : `/templates/${source.templateId}/versions`, {
        token, method: 'POST', body: { ...body, baseVersion: source?.version },
      })
      updateDraft(template)
      onSaved(template)
      setNotice(`Saved ${template.name}, version ${template.version}.`)
    } catch (error) {
      setError(error.message)
    } finally {
      setPending(false)
    }
  }

  async function generate(event) {
    event.preventDefault()
    setPending(true)
    setError('')
    setNotice('')
    try {
      const generated = await read('/templates/generate', { token, method: 'POST', body: { prompt } })
      updateDraft(generated, null)
      setNotice('Draft generated. Review the code and preview before saving.')
    } catch (error) {
      setError(error.message)
    } finally {
      setPending(false)
    }
  }

  return <section className="panel space-y-5">
    <h2 className="text-xl font-semibold">Template studio</h2>
    {import.meta.env.VITE_CERTIFY_BEDROCK === 'true' && <form onSubmit={generate} className="space-y-3">
      <label className="label block">Describe a certificate design
        <textarea className="field" value={prompt} onChange={e => setPrompt(e.target.value)} maxLength={1500} required disabled={pending} />
      </label>
      <Button type="submit" label="Generate draft" isDisabled={pending} />
    </form>}
    <div className="grid gap-4 md:grid-cols-3">
      <label className="label">Template gallery
        <select className="field" value={source ? templateKey(source) : ''} disabled={pending}
          onChange={e => updateDraft(templates.find(template => templateKey(template) === e.target.value))}>
          {!source && <option value="" disabled>Generated draft</option>}
          {templates.map(template => <option value={templateKey(template)} key={templateKey(template)}>{template.name} · v{template.version}</option>)}
        </select>
      </label>
      <label className="label">Template name
        <input className="field" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} maxLength={80} disabled={pending} />
      </label>
      <label className="label">Custom fields (comma separated)
        <input className="field" value={fieldList} onChange={e => setFields(e.target.value)} placeholder="course_code, instructor" disabled={pending} />
      </label>
    </div>
    <p className="text-sm text-[#3d6155]">Use placeholders such as {'{{recipient_name}}'} in text. Keep the verification QR image and {'{{certificate_id}}'} in the layout.</p>
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <div>
        <div className="mb-2 flex gap-3" aria-label="Editor language">
          {['html', 'css'].map(option => <button key={option} type="button" aria-pressed={language === option}
            className="rounded border border-[#a2b2aa] px-3 py-1 font-semibold aria-pressed:bg-[#e7eee2]"
            onClick={() => setLanguage(option)}>{option.toUpperCase()}</button>)}
        </div>
        <Editor height="360px" path={'certificate.' + language} language={language} value={draft[language]}
          onChange={value => setDraft(previous => ({ ...previous, [language]: value ?? '' }))}
          options={{
            ariaLabel: `Certificate ${language.toUpperCase()} code`, readOnly: pending, automaticLayout: true,
            minimap: { enabled: false }, wordWrap: 'on', tabFocusMode: true,
          }} />
      </div>
      <div>
        <h3 className="mb-2 font-semibold">Live preview</h3>
        {previewError && <p role="alert" className="rounded-lg bg-amber-100 p-3">{previewError}</p>}
        {preview && <CertificatePreview html={preview} />}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="flex flex-wrap gap-3">
      <Button label="Save as new template" variant="primary" clickAction={() => save(true)} isDisabled={pending} />
      {source && !['achievement', 'recognition'].includes(source.templateId) &&
        <Button label="Save new version" clickAction={() => save(false)} isDisabled={pending} />}
    </div>
  </section>
}
