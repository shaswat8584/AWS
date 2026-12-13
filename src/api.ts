import type { BatchProgress, FileIntegrity, PublicCertificate } from './models.ts'

interface RequestOptions extends Omit<RequestInit, 'body'> {
  token?: string
  body?: FormData | Record<string, unknown>
}

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Certify could not complete this request.'
}

export function formText(form: FormData, field: string): string {
  const value = form.get(field)
  return typeof value === 'string' ? value.trim() : ''
}

export async function request(path: string, { token, body, headers, ...options }: RequestOptions = {}) {
  const requestHeaders = new Headers(headers)
  const requestBody = body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
  if (token && !requestHeaders.has('Authorization')) requestHeaders.set('Authorization', 'Bearer ' + token)
  if (typeof requestBody === 'string' && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json')
  }
  const base = (import.meta.env.VITE_CERTIFY_API_URL || '/api').replace(/\/$/, '')
  const response = await fetch(base + path, {
    ...options,
    headers: requestHeaders,
    body: requestBody,
  })
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => null)
    const message = error && typeof error === 'object' && 'error' in error && typeof error.error === 'string'
      ? error.error : 'Certify could not complete this request.'
    throw new ApiError(message, response.status)
  }
  return response
}

export async function read<T = unknown>(path: string, options?: RequestOptions): Promise<T> {
  return (await request(path, options)).json()
}

export type VerificationResult = PublicCertificate & { integrity: FileIntegrity }
export type BatchSubmission = Pick<BatchProgress, 'batchId'>
