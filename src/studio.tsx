import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Editor, loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/css/css.contribution.js'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker'
import { errorMessage, read } from './api.ts'
import { templateKey, type Template, type TemplateDraft } from './models.ts'

Object.assign(globalThis, { MonacoEnvironment: { getWorker: () => new EditorWorker() } satisfies monaco.Environment })
loader.config({ monaco })

const languages = ['html', 'css'] as const
type EditorLanguage = typeof languages[number]

function CertificatePreview({ html }: { html: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setScale(Math.min(1, entry.contentRect.width / 1122))
    })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  return <div ref={container} className="overflow-hidden rounded border border-[#a2b2aa]" style={{ height: 794 * scale }}>
    <iframe title="Certificate preview" sandbox="" srcDoc={html} width={1122} height={794}
      style={{ maxWidth: 'none', transform: `scale(${scale})`, transformOrigin: 'top left' }} />
  </div>
}

interface StudioProps {
  token: string
  templates: Template[]
  initialTemplate: Template
  onSaved: (template: Template) => void
}

export default function Studio({ token, templates, initialTemplate, onSaved }: StudioProps) {
  const [source, setSource] = useState<Template | null>(initialTemplate)
  const [draft, setDraft] = useState<TemplateDraft>(initialTemplate)
  const [fieldList, setFields] = useState(initialTemplate.fields.join(', '))
  const [language, setLanguage] = useState<EditorLanguage>('html')
  const [preview, setPreview] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState(false)
  const { name, html, css } = draft
  const body = useMemo(() => ({
    name, html, css, fields: fieldList.split(',').map(field => field.trim()).filter(Boolean),
  }), [name, html, css, fieldList])

  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const { html } = await read<{ html: string }>('/templates/preview', {
          method: 'POST', token, body, signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setPreview(html)
          setPreviewError('')
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setPreview('')
          setPreviewError(errorMessage(error))
        }
      }
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [body, token])

  const updateDraft = (next: TemplateDraft, template: Template | null) => {
    setSource(template)
    setDraft(next)
    setFields(next.fields.join(', '))
    setError('')
    setNotice('')
  }

  async function save(asNew: boolean) {
    if (!asNew && !source) return
    setPending(true)
    setError('')
    setNotice('')
    try {
      const template = await read<Template>(asNew ? '/templates' : `/templates/${source?.templateId}/versions`, {
        token, method: 'POST', body: { ...body, baseVersion: source?.version },
      })
      updateDraft(template, template)
      onSaved(template)
      setNotice(`Saved ${template.name}, version ${template.version}.`)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError('')
    setNotice('')
    try {
      const generated = await read<TemplateDraft>('/templates/generate', { token, method: 'POST', body: { prompt } })
      updateDraft(generated, null)
      setNotice('Draft generated. Review the code and preview before saving.')
    } catch (error) {
      setError(errorMessage(error))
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
          onChange={e => {
            const template = templates.find(template => templateKey(template) === e.target.value)
            if (template) updateDraft(template, template)
          }}>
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
        <div className="mb-2.5 flex gap-2" aria-label="Editor language">
          {languages.map(option => <button key={option} type="button" aria-pressed={language === option}
            className="rounded-lg border border-[#b5c2bb] bg-white px-3.5 py-1.5 text-xs font-semibold tracking-wide transition-colors hover:bg-[#f6f6f0] aria-pressed:border-[#143e33] aria-pressed:bg-[#143e33] aria-pressed:text-white"
            onClick={() => setLanguage(option)}>{option.toUpperCase()}</button>)}
        </div>
        <div className="overflow-hidden rounded-lg border border-[#b5c2bb]">
          <Editor height="360px" path={'certificate.' + language} language={language} value={draft[language]}
            onChange={value => setDraft(previous => ({ ...previous, [language]: value ?? '' }))}
            options={{
              ariaLabel: `Certificate ${language.toUpperCase()} code`, readOnly: pending, automaticLayout: true,
              minimap: { enabled: false }, wordWrap: 'on', tabFocusMode: true,
            }} />
        </div>
      </div>
      <div>
        <h3 className="mb-2.5 text-sm font-semibold text-[#1d4036]">Live preview</h3>
        {previewError && <p role="alert" className="alert-error">{previewError}</p>}
        {preview && <CertificatePreview html={preview} />}
      </div>
    </div>
    {error && <p role="alert" className="alert-error">{error}</p>}
    {notice && <p role="status" className="alert-status">{notice}</p>}
    <div className="flex flex-wrap gap-3">
      <Button label="Save as new template" variant="primary" clickAction={() => save(true)} isDisabled={pending} />
      {source && !['achievement', 'recognition'].includes(source.templateId) &&
        <Button label="Save new version" clickAction={() => save(false)} isDisabled={pending} />}
    </div>
  </section>
}
