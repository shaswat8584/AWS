export async function request(path, { token, body, headers, ...options } = {}) {
  const json = body && !(body instanceof FormData)
  const base = (import.meta.env.VITE_CERTIFY_API_URL || '/api').replace(/\/$/, '')
  const response = await fetch(base + path, {
    ...options,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(json && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: json ? JSON.stringify(body) : body,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw Object.assign(new Error(error.error || 'Certify could not complete this request.'), { status: response.status })
  }
  return response
}

export async function read(path, options) {
  return (await request(path, options)).json()
}
