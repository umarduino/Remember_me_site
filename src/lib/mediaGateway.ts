/// <reference types="vite/client" />
import { supabase } from './supabase'
import { isSafeStoragePath } from './attachmentModel'

/**
 * Client for the Remember Me media gateway (Cloudflare Worker + private R2
 * bucket). The Worker checks the caller's Supabase access token and only allows
 * objects under `<userId>/...`, which replaces the old Supabase Storage RLS
 * while keeping the same object paths.
 *
 * R2 is used only when VITE_MEDIA_PROVIDER=r2 and VITE_MEDIA_WORKER_URL is a
 * valid URL. Otherwise the app keeps using Supabase Storage exactly as before.
 */

export type MediaProvider = 'r2' | 'supabase'

export class MediaGatewayError extends Error {
  status: number
  code: string

  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'MediaGatewayError'
    this.status = status
    this.code = code
  }
}

function normalizeWorkerUrl(raw: string | undefined): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    if (url.protocol !== 'https:' && !local) return ''
    const basePath = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${basePath}`
  } catch {
    return ''
  }
}

const RAW_PROVIDER = (import.meta.env.VITE_MEDIA_PROVIDER as string | undefined)?.trim().toLowerCase()
const WORKER_URL = normalizeWorkerUrl(import.meta.env.VITE_MEDIA_WORKER_URL as string | undefined)

export const MEDIA_PROVIDER: MediaProvider = RAW_PROVIDER === 'r2' && WORKER_URL ? 'r2' : 'supabase'

export function isR2MediaEnabled(): boolean {
  return MEDIA_PROVIDER === 'r2'
}

export function mediaProviderLabel(): string {
  return MEDIA_PROVIDER === 'r2' ? 'Cloudflare R2 (private)' : 'Supabase Storage (private)'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function isOwnedMediaPath(path: unknown, ownerId: string): path is string {
  return isSafeStoragePath(path) && !!ownerId && path.split('/')[0] === ownerId
}

async function sessionAccessToken(ownerId: string): Promise<string> {
  if (!supabase) throw new MediaGatewayError('Cloud storage is not configured.', 0, 'not_configured')
  let session: Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session'] = null
  try {
    const result = await supabase.auth.getSession()
    if (result.error) throw result.error
    session = result.data.session
  } catch {
    throw new MediaGatewayError('Please sign in again to manage photos (401 unauthorized).', 401, 'unauthorized')
  }
  if (!session?.access_token) {
    throw new MediaGatewayError('Please sign in again to manage photos (401 unauthorized).', 401, 'unauthorized')
  }
  // Never send another account's token with this owner's paths. The Worker
  // enforces the same rule server-side; this is an extra client-side fence.
  if (session.user?.id !== ownerId) {
    throw new MediaGatewayError('You do not have permission to change these photos (403 forbidden).', 403, 'forbidden')
  }
  return session.access_token
}

async function gatewayRequest(
  ownerId: string,
  method: string,
  path: string,
  opts: { body?: BodyInit; contentType?: string } = {},
): Promise<unknown> {
  if (!isR2MediaEnabled() || !WORKER_URL) {
    throw new MediaGatewayError('Photo storage is not configured for Cloudflare R2.', 0, 'not_configured')
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${await sessionAccessToken(ownerId)}`,
  }
  if (opts.contentType) headers['Content-Type'] = opts.contentType

  let response: Response
  try {
    response = await fetch(`${WORKER_URL}${path}`, { method, headers, body: opts.body })
  } catch {
    throw new MediaGatewayError('Network error - could not reach photo storage. Check your connection and try again.', 0, 'network')
  }
  let parsed: unknown = null
  const text = await response.text().catch(() => '')
  if (text) {
    try { parsed = JSON.parse(text) } catch { parsed = null }
  }
  if (!response.ok) {
    const record = asRecord(parsed)
    const code = typeof record?.error === 'string' ? record.error : `http_${response.status}`
    throw new MediaGatewayError(`${code} (${response.status})`, response.status, code)
  }
  return parsed
}

/** Upload one immutable JPEG object. Throws MediaGatewayError (409 = exists). */
export async function gatewayUploadObject(
  ownerId: string,
  path: string,
  bytes: Uint8Array,
  contentType = 'image/jpeg',
): Promise<{ size?: number; sha256?: string }> {
  if (!isOwnedMediaPath(path, ownerId)) {
    throw new MediaGatewayError('invalid_path (400)', 400, 'invalid_path')
  }
  const body = await gatewayRequest(ownerId, 'PUT', `/v1/object?path=${encodeURIComponent(path)}`, {
    body: bytes as unknown as BodyInit,
    contentType,
  })
  const record = asRecord(body)
  return {
    size: typeof record?.size === 'number' ? record.size : undefined,
    sha256: typeof record?.sha256 === 'string' ? record.sha256 : undefined,
  }
}

/** Signed viewing URLs for owned paths. Missing objects map to null. */
export async function gatewaySignUrls(
  ownerId: string,
  paths: readonly string[],
  ttlSeconds: number,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const own = [...new Set(paths.filter((path): path is string => isOwnedMediaPath(path, ownerId)))]
  for (let i = 0; i < own.length; i += 100) {
    const chunk = own.slice(i, i + 100)
    const body = await gatewayRequest(ownerId, 'POST', '/v1/sign', {
      body: JSON.stringify({ paths: chunk, ttl: ttlSeconds }),
      contentType: 'application/json',
    })
    const urls = asRecord(asRecord(body)?.urls)
    for (const path of chunk) {
      const url = urls?.[path]
      out.set(path, typeof url === 'string' && url ? url : null)
    }
  }
  return out
}

/** Delete owned objects. Returns the paths that could not be confirmed deleted. */
export async function gatewayDeletePaths(ownerId: string, paths: readonly string[]): Promise<string[]> {
  const clean = [...new Set(paths.filter((path): path is string => isOwnedMediaPath(path, ownerId)))]
  const failed: string[] = []
  for (let i = 0; i < clean.length; i += 100) {
    const chunk = clean.slice(i, i + 100)
    try {
      await gatewayRequest(ownerId, 'POST', '/v1/delete', {
        body: JSON.stringify({ paths: chunk }),
        contentType: 'application/json',
      })
    } catch (err) {
      console.warn('[media] could not remove R2 photo files:', err instanceof Error ? err.message : err)
      failed.push(...chunk)
    }
  }
  return failed
}

/** List every object key under an owned prefix (paginated). */
export async function gatewayListAll(ownerId: string, prefix: string): Promise<string[]> {
  const keys: string[] = []
  let cursor: string | null = null
  for (let page = 0; page < 100; page += 1) {
    const params = new URLSearchParams({ prefix, limit: '1000' })
    if (cursor) params.set('cursor', cursor)
    const body = await gatewayRequest(ownerId, 'GET', `/v1/list?${params.toString()}`)
    const record = asRecord(body)
    if (Array.isArray(record?.keys)) {
      for (const key of record.keys) {
        if (typeof key === 'string' && key) keys.push(key)
      }
    }
    if (record?.truncated !== true || typeof record.cursor !== 'string' || !record.cursor) break
    cursor = record.cursor
  }
  return keys
}

/** Cheap existence checks for owned paths (metadata only, no downloads). */
export async function gatewayExists(ownerId: string, paths: readonly string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>()
  const own = [...new Set(paths.filter((path): path is string => isOwnedMediaPath(path, ownerId)))]
  for (let i = 0; i < own.length; i += 100) {
    const chunk = own.slice(i, i + 100)
    const body = await gatewayRequest(ownerId, 'POST', '/v1/exists', {
      body: JSON.stringify({ paths: chunk }),
      contentType: 'application/json',
    })
    const exists = asRecord(asRecord(body)?.exists)
    for (const path of chunk) out.set(path, exists?.[path] === true)
  }
  return out
}

export interface GatewayVerifyItem {
  path: string
  sha256?: string
  size?: number
}

export interface GatewayVerifyResult {
  exists: boolean
  matches: boolean
  size?: number
  sha256?: string
}

/** Verify stored bytes against expected size / sha256 (max 4 items per call). */
export async function gatewayVerify(
  ownerId: string,
  items: readonly GatewayVerifyItem[],
): Promise<Map<string, GatewayVerifyResult>> {
  const out = new Map<string, GatewayVerifyResult>()
  const own = items.filter(item => isOwnedMediaPath(item.path, ownerId))
  for (let i = 0; i < own.length; i += 4) {
    const chunk = own.slice(i, i + 4)
    const body = await gatewayRequest(ownerId, 'POST', '/v1/verify', {
      body: JSON.stringify({ items: chunk }),
      contentType: 'application/json',
    })
    const results = asRecord(asRecord(body)?.results)
    for (const item of chunk) {
      const row = asRecord(results?.[item.path])
      out.set(item.path, {
        exists: row?.exists === true,
        matches: row?.matches === true,
        size: typeof row?.size === 'number' ? row.size : undefined,
        sha256: typeof row?.sha256 === 'string' ? row.sha256 : undefined,
      })
    }
  }
  return out
}
