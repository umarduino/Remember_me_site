/**
 * Remember Me media gateway (Cloudflare Worker + private R2 bucket).
 *
 * The Worker keeps photo objects in the same `<userId>/<entryId>/<attachmentId>`
 * layout as the old Supabase Storage bucket, but enforces ownership itself:
 * every request is authenticated with the caller's Supabase access token and
 * every object path or prefix must start with that user's id. Clients never see
 * R2 credentials; the R2 binding is only reachable through this Worker.
 */

export interface Env {
  MEDIA: R2Bucket
  SUPABASE_URL: string
  SUPABASE_ANON_KEY: string
  MEDIA_SIGNING_SECRET: string
}

const MAX_OBJECT_BYTES = 10 * 1024 * 1024
const MAX_SIGN_PATHS = 100
const MAX_DELETE_PATHS = 100
const MAX_EXISTS_PATHS = 100
const MAX_VERIFY_PATHS = 4
const MAX_LIST_LIMIT = 1000
const MAX_JSON_BYTES = 128 * 1024
const DEFAULT_URL_TTL_SECONDS = 60 * 60
const MIN_URL_TTL_SECONDS = 60
const MAX_URL_TTL_SECONDS = 2 * 60 * 60
const AUTH_CACHE_TTL_MS = 30_000
const AUTH_CACHE_MAX = 500

const PROD_ORIGIN = 'https://remember-me-journal.vercel.app'
const PREVIEW_ORIGIN = /^https:\/\/remember-me-journal(?:-[a-z0-9-]+)?\.vercel\.app$/
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const SHA256_HEX = /^[0-9a-f]{64}$/i
const SIGNATURE_TEXT = /^[A-Za-z0-9_-]{32,128}$/

const encoder = new TextEncoder()

interface CachedAuth {
  userId: string
  expiresAt: number
}

const authCache = new Map<string, CachedAuth>()

/** Test helper: forget cached Supabase token verifications. */
export function resetAuthCacheForTests(): void {
  authCache.clear()
}

// ─── Small helpers ────────────────────────────────────────────────────────────

function jsonResponse(data: unknown, status: number, corsOrigin: string | null): Response {
  const headers = corsHeaders(corsOrigin)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(JSON.stringify(data), { status, headers })
}

function errorResponse(status: number, error: string, corsOrigin: string | null): Response {
  return jsonResponse({ error }, status, corsOrigin)
}

function isAllowedOrigin(origin: string): boolean {
  return origin === PROD_ORIGIN || PREVIEW_ORIGIN.test(origin) || LOCAL_ORIGIN.test(origin)
}

function corsHeaders(corsOrigin: string | null): Headers {
  const headers = new Headers()
  if (corsOrigin) {
    headers.set('Access-Control-Allow-Origin', corsOrigin)
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, OPTIONS')
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    headers.set('Access-Control-Max-Age', '86400')
  }
  headers.set('Vary', 'Origin')
  return headers
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/** Mirror of the client `isSafeStoragePath` rule (same characters, no traversal). */
export function isSafeStoragePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 320) return false
  if (value.startsWith('/') || value.endsWith('/') || value.includes('\\') || value.includes('..')) return false
  const parts = value.split('/')
  return parts.length >= 2 && parts.every(part => part !== '.' && part !== '..' && SAFE_SEGMENT.test(part))
}

function hex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return hex(new Uint8Array(digest))
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function signingSecretReady(env: Env): boolean {
  return typeof env.MEDIA_SIGNING_SECRET === 'string' && env.MEDIA_SIGNING_SECRET.length >= 32
}

function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

function signPayload(path: string, exp: number): string {
  return `v1\n${path}\n${exp}`
}

async function signMediaPath(key: CryptoKey, path: string, exp: number): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signPayload(path, exp)))
  return base64Url(new Uint8Array(signature))
}

async function readJsonBody(
  request: Request,
  corsOrigin: string | null,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const text = await request.text()
  if (text.length > MAX_JSON_BYTES) {
    return { ok: false, response: errorResponse(413, 'body_too_large', corsOrigin) }
  }
  if (!text) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, response: errorResponse(400, 'invalid_json', corsOrigin) }
  }
}

// ─── Ownership checks ─────────────────────────────────────────────────────────

type PathResult = { ok: true; path: string } | { ok: false; status: number; error: string }
type PathsResult = { ok: true; paths: string[] } | { ok: false; status: number; error: string }
type PrefixResult = { ok: true; prefix: string } | { ok: false; status: number; error: string }

function checkOwnedPath(raw: unknown, userId: string): PathResult {
  if (!isSafeStoragePath(raw)) return { ok: false, status: 400, error: 'invalid_path' }
  if (raw.split('/')[0] !== userId) return { ok: false, status: 403, error: 'forbidden' }
  return { ok: true, path: raw }
}

function checkOwnedPaths(raw: unknown, userId: string, max: number): PathsResult {
  if (!Array.isArray(raw)) return { ok: false, status: 400, error: 'invalid_paths' }
  if (raw.length > max) return { ok: false, status: 400, error: 'too_many_paths' }
  const seen = new Set<string>()
  const paths: string[] = []
  for (const item of raw) {
    const check = checkOwnedPath(item, userId)
    if (!check.ok) return check
    if (!seen.has(check.path)) {
      seen.add(check.path)
      paths.push(check.path)
    }
  }
  return { ok: true, paths }
}

function checkOwnedPrefix(raw: unknown, userId: string): PrefixResult {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 321) {
    return { ok: false, status: 400, error: 'invalid_prefix' }
  }
  if (raw.startsWith('/') || raw.includes('\\') || raw.includes('..')) {
    return { ok: false, status: 400, error: 'invalid_prefix' }
  }
  const trimmed = raw.endsWith('/') ? raw.slice(0, -1) : raw
  if (!trimmed) return { ok: false, status: 400, error: 'invalid_prefix' }
  const parts = trimmed.split('/')
  if (parts.some(part => !part || !SAFE_SEGMENT.test(part))) {
    return { ok: false, status: 400, error: 'invalid_prefix' }
  }
  if (parts[0] !== userId) return { ok: false, status: 403, error: 'forbidden' }
  return { ok: true, prefix: raw }
}

// ─── Authentication ───────────────────────────────────────────────────────────

async function authenticate(
  request: Request,
  env: Env,
  corsOrigin: string | null,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const header = (request.headers.get('Authorization') ?? '').trim()
  const match = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(header)
  if (!match) return { ok: false, response: errorResponse(401, 'unauthorized', corsOrigin) }
  const token = match[1]
  const cacheKey = await sha256Hex(encoder.encode(token))
  const now = Date.now()
  const cached = authCache.get(cacheKey)
  if (cached && cached.expiresAt > now) return { ok: true, userId: cached.userId }

  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    return { ok: false, response: errorResponse(500, 'server_misconfigured', corsOrigin) }
  }

  let upstream: Response
  try {
    upstream = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
    })
  } catch {
    return { ok: false, response: errorResponse(503, 'auth_unreachable', corsOrigin) }
  }
  if (upstream.status === 401 || upstream.status === 403) {
    return { ok: false, response: errorResponse(401, 'unauthorized', corsOrigin) }
  }
  if (!upstream.ok) return { ok: false, response: errorResponse(503, 'auth_unreachable', corsOrigin) }

  let payload: unknown
  try {
    payload = await upstream.json()
  } catch {
    return { ok: false, response: errorResponse(401, 'unauthorized', corsOrigin) }
  }
  const record = asRecord(payload)
  const userId = typeof record?.id === 'string' ? record.id : ''
  if (!userId || !SAFE_SEGMENT.test(userId)) {
    return { ok: false, response: errorResponse(401, 'unauthorized', corsOrigin) }
  }

  if (authCache.size >= AUTH_CACHE_MAX) {
    for (const [key, entry] of authCache) {
      if (entry.expiresAt <= now) authCache.delete(key)
    }
    if (authCache.size >= AUTH_CACHE_MAX) authCache.clear()
  }
  authCache.set(cacheKey, { userId, expiresAt: now + AUTH_CACHE_TTL_MS })
  return { ok: true, userId }
}

// ─── Endpoint handlers ────────────────────────────────────────────────────────

async function handleUpload(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const pathCheck = checkOwnedPath(url.searchParams.get('path'), userId)
  if (!pathCheck.ok) return errorResponse(pathCheck.status, pathCheck.error, corsOrigin)
  const contentType = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'image/jpeg') return errorResponse(415, 'unsupported_type', corsOrigin)

  const declared = Number(request.headers.get('Content-Length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_OBJECT_BYTES) {
    return errorResponse(413, 'too_large', corsOrigin)
  }
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength === 0) return errorResponse(400, 'empty_object', corsOrigin)
  if (bytes.byteLength > MAX_OBJECT_BYTES) return errorResponse(413, 'too_large', corsOrigin)

  // Objects are immutable: a retry must never overwrite an existing photo.
  if (await env.MEDIA.head(pathCheck.path)) return errorResponse(409, 'exists', corsOrigin)

  const sha256 = await sha256Hex(bytes)
  await env.MEDIA.put(pathCheck.path, bytes, {
    httpMetadata: {
      contentType: 'image/jpeg',
      cacheControl: 'private, max-age=31536000',
    },
    customMetadata: { sha256, uploadedBy: userId },
  })
  return jsonResponse({ ok: true, path: pathCheck.path, size: bytes.byteLength, sha256 }, 201, corsOrigin)
}

async function handleSign(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const body = await readJsonBody(request, corsOrigin)
  if (!body.ok) return body.response
  const record = asRecord(body.value)
  if (!record) return errorResponse(400, 'invalid_body', corsOrigin)

  const pathsCheck = checkOwnedPaths(record.paths, userId, MAX_SIGN_PATHS)
  if (!pathsCheck.ok) return errorResponse(pathsCheck.status, pathsCheck.error, corsOrigin)

  let ttl = DEFAULT_URL_TTL_SECONDS
  if (record.ttl !== undefined) {
    if (typeof record.ttl !== 'number' || !Number.isFinite(record.ttl)) {
      return errorResponse(400, 'invalid_ttl', corsOrigin)
    }
    ttl = Math.min(MAX_URL_TTL_SECONDS, Math.max(MIN_URL_TTL_SECONDS, Math.floor(record.ttl)))
  }
  if (!signingSecretReady(env)) return errorResponse(500, 'server_misconfigured', corsOrigin)

  const key = await importHmacKey(env.MEDIA_SIGNING_SECRET)
  const exp = Math.floor(Date.now() / 1000) + ttl
  const base = new URL(request.url).origin
  const entries = await Promise.all(pathsCheck.paths.map(async path => {
    const existing = await env.MEDIA.head(path)
    if (!existing) return [path, null] as const
    const sig = await signMediaPath(key, path, exp)
    return [path, `${base}/v1/media?path=${encodeURIComponent(path)}&exp=${exp}&sig=${sig}`] as const
  }))

  const urls: Record<string, string | null> = {}
  for (const [path, signedUrl] of entries) urls[path] = signedUrl
  return jsonResponse({ urls }, 200, corsOrigin)
}

async function handleSignedMedia(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null,
): Promise<Response> {
  const path = url.searchParams.get('path') ?? ''
  const expText = url.searchParams.get('exp') ?? ''
  const sigText = url.searchParams.get('sig') ?? ''
  if (!isSafeStoragePath(path)) return errorResponse(400, 'invalid_path', corsOrigin)
  if (!/^\d{1,12}$/.test(expText) || !SIGNATURE_TEXT.test(sigText)) {
    return errorResponse(403, 'forbidden', corsOrigin)
  }
  const exp = Number(expText)
  if (!Number.isSafeInteger(exp) || exp * 1000 < Date.now()) {
    return errorResponse(403, 'expired', corsOrigin)
  }
  if (!signingSecretReady(env)) return errorResponse(500, 'server_misconfigured', corsOrigin)

  const signature = fromBase64Url(sigText)
  if (!signature) return errorResponse(403, 'forbidden', corsOrigin)
  const key = await importHmacKey(env.MEDIA_SIGNING_SECRET)
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(signPayload(path, exp)),
  )
  if (!valid) return errorResponse(403, 'forbidden', corsOrigin)

  const object = await env.MEDIA.get(path)
  if (!object) return errorResponse(404, 'not_found', corsOrigin)

  const headers = corsHeaders(corsOrigin)
  headers.set('Content-Type', object.httpMetadata?.contentType ?? 'image/jpeg')
  headers.set('Content-Length', String(object.size))
  headers.set('ETag', object.httpEtag)
  headers.set('Cache-Control', 'private, max-age=300')
  headers.set('X-Content-Type-Options', 'nosniff')
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  return new Response(object.body, { status: 200, headers })
}

async function handleDelete(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const body = await readJsonBody(request, corsOrigin)
  if (!body.ok) return body.response
  const record = asRecord(body.value)
  if (!record) return errorResponse(400, 'invalid_body', corsOrigin)

  const pathsCheck = checkOwnedPaths(record.paths, userId, MAX_DELETE_PATHS)
  if (!pathsCheck.ok) return errorResponse(pathsCheck.status, pathsCheck.error, corsOrigin)
  // Every path is validated before the first delete, so one forged path in a
  // mixed batch rejects the whole request without touching anything.
  if (pathsCheck.paths.length > 0) await env.MEDIA.delete(pathsCheck.paths)
  return jsonResponse({ ok: true, deleted: pathsCheck.paths.length }, 200, corsOrigin)
}

async function handleExists(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const body = await readJsonBody(request, corsOrigin)
  if (!body.ok) return body.response
  const record = asRecord(body.value)
  if (!record) return errorResponse(400, 'invalid_body', corsOrigin)

  const pathsCheck = checkOwnedPaths(record.paths, userId, MAX_EXISTS_PATHS)
  if (!pathsCheck.ok) return errorResponse(pathsCheck.status, pathsCheck.error, corsOrigin)

  const exists: Record<string, boolean> = {}
  // Cheap metadata-only existence checks, bounded so one request cannot fan out
  // into too many simultaneous R2 operations.
  for (let i = 0; i < pathsCheck.paths.length; i += 20) {
    const chunk = pathsCheck.paths.slice(i, i + 20)
    const results = await Promise.all(chunk.map(async path => [path, (await env.MEDIA.head(path)) !== null] as const))
    for (const [path, found] of results) exists[path] = found
  }
  return jsonResponse({ exists }, 200, corsOrigin)
}

async function handleList(
  env: Env,
  url: URL,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const prefixCheck = checkOwnedPrefix(url.searchParams.get('prefix'), userId)
  if (!prefixCheck.ok) return errorResponse(prefixCheck.status, prefixCheck.error, corsOrigin)

  let limit = MAX_LIST_LIMIT
  const limitText = url.searchParams.get('limit')
  if (limitText !== null) {
    if (!/^\d{1,4}$/.test(limitText)) return errorResponse(400, 'invalid_limit', corsOrigin)
    limit = Math.min(MAX_LIST_LIMIT, Math.max(1, Number(limitText)))
  }
  const cursor = url.searchParams.get('cursor')
  if (cursor !== null && (cursor.length === 0 || cursor.length > 2048)) {
    return errorResponse(400, 'invalid_cursor', corsOrigin)
  }
  const listed = await env.MEDIA.list({
    prefix: prefixCheck.prefix,
    limit,
    ...(cursor ? { cursor } : {}),
  })
  return jsonResponse({
    keys: listed.objects.map(object => object.key),
    truncated: listed.truncated,
    cursor: listed.truncated ? (listed.cursor ?? null) : null,
  }, 200, corsOrigin)
}

async function handleVerify(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  userId: string,
): Promise<Response> {
  const body = await readJsonBody(request, corsOrigin)
  if (!body.ok) return body.response
  const record = asRecord(body.value)
  if (!record) return errorResponse(400, 'invalid_body', corsOrigin)
  if (!Array.isArray(record.items)) return errorResponse(400, 'invalid_items', corsOrigin)
  if (record.items.length > MAX_VERIFY_PATHS) return errorResponse(400, 'too_many_items', corsOrigin)

  const items: { path: string; sha256?: string; size?: number }[] = []
  for (const rawItem of record.items) {
    const item = asRecord(rawItem)
    if (!item) return errorResponse(400, 'invalid_items', corsOrigin)
    const pathCheck = checkOwnedPath(item.path, userId)
    if (!pathCheck.ok) return errorResponse(pathCheck.status, pathCheck.error, corsOrigin)
    let expectedSha: string | undefined
    if (item.sha256 !== undefined) {
      if (typeof item.sha256 !== 'string' || !SHA256_HEX.test(item.sha256)) {
        return errorResponse(400, 'invalid_items', corsOrigin)
      }
      expectedSha = item.sha256.toLowerCase()
    }
    let expectedSize: number | undefined
    if (item.size !== undefined) {
      if (typeof item.size !== 'number' || !Number.isInteger(item.size) || item.size < 0) {
        return errorResponse(400, 'invalid_items', corsOrigin)
      }
      expectedSize = item.size
    }
    items.push({ path: pathCheck.path, sha256: expectedSha, size: expectedSize })
  }

  const results: Record<string, { exists: boolean; size?: number; sha256?: string; matches: boolean }> = {}
  for (const item of items) {
    const object = await env.MEDIA.get(item.path)
    if (!object) {
      results[item.path] = { exists: false, matches: false }
      continue
    }
    const bytes = new Uint8Array(await object.arrayBuffer())
    const sha256 = await sha256Hex(bytes)
    const sizeOk = item.size === undefined || item.size === bytes.byteLength
    const hashOk = item.sha256 === undefined || item.sha256 === sha256
    results[item.path] = { exists: true, size: bytes.byteLength, sha256, matches: sizeOk && hashOk }
  }
  return jsonResponse({ results }, 200, corsOrigin)
}

// ─── Router ───────────────────────────────────────────────────────────────────

async function route(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null,
): Promise<Response> {
  const method = request.method.toUpperCase()

  if (url.pathname === '/health') {
    if (method !== 'GET' && method !== 'HEAD') return errorResponse(405, 'method_not_allowed', corsOrigin)
    return jsonResponse({ ok: true, service: 'remember-me-media' }, 200, corsOrigin)
  }
  if (!env.MEDIA) return errorResponse(500, 'server_misconfigured', corsOrigin)

  // Signed media GET/HEAD is authorized by the short-lived HMAC URL, not a
  // Supabase token, so <img>/expo-image can load it directly.
  if (url.pathname === '/v1/media') {
    if (method !== 'GET' && method !== 'HEAD') return errorResponse(405, 'method_not_allowed', corsOrigin)
    return handleSignedMedia(request, env, url, corsOrigin)
  }

  const known =
    (url.pathname === '/v1/object' && method === 'PUT') ||
    (url.pathname === '/v1/sign' && method === 'POST') ||
    (url.pathname === '/v1/delete' && method === 'POST') ||
    (url.pathname === '/v1/exists' && method === 'POST') ||
    (url.pathname === '/v1/list' && method === 'GET') ||
    (url.pathname === '/v1/verify' && method === 'POST')
  if (!known) {
    const paths = new Set(['/v1/object', '/v1/sign', '/v1/delete', '/v1/exists', '/v1/list', '/v1/verify'])
    return errorResponse(paths.has(url.pathname) ? 405 : 404, paths.has(url.pathname) ? 'method_not_allowed' : 'not_found', corsOrigin)
  }

  const auth = await authenticate(request, env, corsOrigin)
  if (!auth.ok) return auth.response

  if (url.pathname === '/v1/object') return handleUpload(request, env, url, corsOrigin, auth.userId)
  if (url.pathname === '/v1/sign') return handleSign(request, env, corsOrigin, auth.userId)
  if (url.pathname === '/v1/delete') return handleDelete(request, env, corsOrigin, auth.userId)
  if (url.pathname === '/v1/exists') return handleExists(request, env, corsOrigin, auth.userId)
  if (url.pathname === '/v1/list') return handleList(env, url, corsOrigin, auth.userId)
  return handleVerify(request, env, corsOrigin, auth.userId)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    const corsOrigin = origin && isAllowedOrigin(origin) ? origin : null

    if (request.method === 'OPTIONS') {
      if (!corsOrigin) return new Response(null, { status: 403 })
      return new Response(null, { status: 204, headers: corsHeaders(corsOrigin) })
    }

    try {
      return await route(request, env, url, corsOrigin)
    } catch (err) {
      console.error('[media] request failed:', request.method, url.pathname, err instanceof Error ? err.name : 'error')
      return errorResponse(500, 'internal_error', corsOrigin)
    }
  },
} satisfies ExportedHandler<Env>
