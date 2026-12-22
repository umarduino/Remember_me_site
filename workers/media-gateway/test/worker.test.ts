import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { resetAuthCacheForTests, type Env } from '../src/index'

const USER_A = 'aaaaaaaa-0000-4000-8000-00000000000a'
const USER_B = 'bbbbbbbb-0000-4000-8000-00000000000b'
const TOKEN_A = 'token-for-user-a'
const TOKEN_B = 'token-for-user-b'
const PROD_ORIGIN = 'https://remember-me-journal.vercel.app'

const originalFetch = globalThis.fetch

interface StoredObject {
  bytes: Uint8Array
  httpMetadata?: Record<string, unknown>
  customMetadata?: Record<string, string>
}

class FakeR2 {
  objects = new Map<string, StoredObject>()

  private meta(key: string, object: StoredObject) {
    let hash = 2166136261
    for (const byte of object.bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0
    const etag = hash.toString(16).padStart(8, '0')
    return {
      key,
      size: object.bytes.byteLength,
      etag,
      httpEtag: `"${etag}"`,
      uploaded: new Date(),
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
      checksums: {},
      version: '1',
      storageClass: 'Standard',
    }
  }

  async head(key: string) {
    const object = this.objects.get(key)
    return object ? this.meta(key, object) : null
  }

  async get(key: string) {
    const object = this.objects.get(key)
    if (!object) return null
    const bytes = object.bytes.slice()
    return {
      ...this.meta(key, object),
      body: new Response(bytes.slice()).body,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      text: async () => new TextDecoder().decode(bytes),
      blob: async () => new Blob([bytes]),
      json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      writeHttpMetadata: () => undefined,
    }
  }

  async put(key: string, value: unknown, options?: { httpMetadata?: Record<string, unknown>; customMetadata?: Record<string, string> }) {
    let bytes: Uint8Array
    if (typeof value === 'string') bytes = new TextEncoder().encode(value)
    else if (value instanceof Uint8Array) bytes = value.slice()
    else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value.slice(0))
    else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
    else if (value instanceof Blob) bytes = new Uint8Array(await value.arrayBuffer())
    else if (value === null || value === undefined) bytes = new Uint8Array(0)
    else bytes = new Uint8Array(await new Response(value as BodyInit).arrayBuffer())
    const object: StoredObject = {
      bytes,
      httpMetadata: options?.httpMetadata,
      customMetadata: options?.customMetadata,
    }
    this.objects.set(key, object)
    return this.meta(key, object)
  }

  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key)
  }

  async list(options?: { prefix?: string; limit?: number; cursor?: string }) {
    const prefix = options?.prefix ?? ''
    const limit = Math.min(options?.limit ?? 1000, 1000)
    const start = options?.cursor ? Number(decodeCursor(options.cursor)) || 0 : 0
    const keys = [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort()
    const page = keys.slice(start, start + limit)
    const truncated = start + page.length < keys.length
    return {
      objects: page.map(key => this.meta(key, this.objects.get(key)!)),
      truncated,
      cursor: truncated ? encodeCursor(String(start + page.length)) : undefined,
      delimitedPrefixes: [],
    }
  }
}

let r2: FakeR2
let env: Env

beforeEach(() => {
  resetAuthCacheForTests()
  r2 = new FakeR2()
  env = {
    MEDIA: r2 as unknown as R2Bucket,
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_ANON_KEY: 'anon-test-key',
    MEDIA_SIGNING_SECRET: 'test-signing-secret-that-is-long-enough',
  }
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://supabase.test/auth/v1/user') {
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      if (auth === `Bearer ${TOKEN_A}`) return new Response(JSON.stringify({ id: USER_A }), { status: 200 })
      if (auth === `Bearer ${TOKEN_B}`) return new Response(JSON.stringify({ id: USER_B }), { status: 200 })
      return new Response(JSON.stringify({ message: 'invalid token' }), { status: 401 })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = originalFetch
})

interface RequestOptions {
  token?: string
  body?: unknown
  rawBody?: BodyInit
  headers?: Record<string, string>
  origin?: string
}

async function call(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.origin) headers.Origin = options.origin
  let body: BodyInit | undefined
  if (options.rawBody !== undefined) body = options.rawBody
  else if (options.body !== undefined) {
    headers['Content-Type'] ??= 'application/json'
    body = JSON.stringify(options.body)
  }
  const request = new Request(`https://media.test${path}`, { method, headers, body })
  return worker.fetch(request, env)
}

function uploadPath(userId: string, entryId: string, name: string): string {
  return `${userId}/${entryId}/${name}`
}

function apiPath(path: string): string {
  return `/v1/object?path=${encodeURIComponent(path)}`
}

function encodeCursor(value: string): string {
  return btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeCursor(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  return atob(padded)
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function upload(token: string, path: string, bytes: Uint8Array): Promise<Response> {
  return call('PUT', apiPath(path), {
    token,
    rawBody: bytes as unknown as BodyInit,
    headers: { 'Content-Type': 'image/jpeg' },
  })
}

async function sign(token: string, paths: string[]): Promise<Response> {
  return call('POST', '/v1/sign', { token, body: { paths } })
}

describe('health and auth', () => {
  it('reports health without auth', async () => {
    const res = await call('GET', '/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, service: 'remember-me-media' })
  })

  it('rejects missing and invalid tokens on every private endpoint', async () => {
    const path = uploadPath(USER_A, 'e1', 'p.jpg')
    const requests: Array<[string, string, RequestOptions]> = [
      ['PUT', apiPath(path), { rawBody: new Uint8Array([1, 2, 3]) as unknown as BodyInit, headers: { 'Content-Type': 'image/jpeg' } }],
      ['POST', '/v1/sign', { body: { paths: [path] } }],
      ['POST', '/v1/delete', { body: { paths: [path] } }],
      ['POST', '/v1/exists', { body: { paths: [path] } }],
      ['POST', '/v1/verify', { body: { items: [{ path }] } }],
      ['GET', `/v1/list?prefix=${encodeURIComponent(`${USER_A}/e1/`)}`, {}],
    ]
    for (const [method, url, options] of requests) {
      expect((await call(method, url, options)).status, `${method} ${url} no token`).toBe(401)
      expect((await call(method, url, { ...options, token: 'bad-token' })).status, `${method} ${url} bad token`).toBe(401)
    }
  })
})

describe('upload, sign and download', () => {
  const path = uploadPath(USER_A, 'entry-1', 'photo-1.jpg')
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5])

  it('uploads once, signs, streams, and refuses overwrite', async () => {
    const first = await upload(TOKEN_A, path, bytes)
    expect(first.status).toBe(201)
    const created = await first.json() as { size: number; sha256: string; path: string }
    expect(created.path).toBe(path)
    expect(created.size).toBe(bytes.byteLength)
    expect(created.sha256).toBe(await sha256(bytes))

    const replaced = await upload(TOKEN_A, path, new Uint8Array([9, 9, 9]))
    expect(replaced.status).toBe(409)
    expect(r2.objects.get(path)?.bytes).toEqual(bytes)

    const signedRes = await sign(TOKEN_A, [path, uploadPath(USER_A, 'entry-1', 'missing.jpg')])
    expect(signedRes.status).toBe(200)
    const signed = await signedRes.json() as { urls: Record<string, string | null> }
    const url = signed.urls[path]
    expect(typeof url).toBe('string')
    expect(signed.urls[uploadPath(USER_A, 'entry-1', 'missing.jpg')]).toBeNull()

    const mediaUrl = new URL(url!)
    const media = await call('GET', `${mediaUrl.pathname}${mediaUrl.search}`)
    expect(media.status).toBe(200)
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(bytes)
    expect(media.headers.get('Content-Type')).toBe('image/jpeg')
    expect(media.headers.get('Cache-Control')).toBe('private, max-age=300')
    expect(media.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const head = await call('HEAD', `${mediaUrl.pathname}${mediaUrl.search}`)
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe(String(bytes.byteLength))
  })

  it('rejects wrong type, empty, and oversized uploads', async () => {
    expect((await call('PUT', apiPath(path), {
      token: TOKEN_A,
      rawBody: bytes as unknown as BodyInit,
      headers: { 'Content-Type': 'image/png' },
    })).status).toBe(415)
    expect((await upload(TOKEN_A, path, new Uint8Array(0))).status).toBe(400)
    const tooBig = new Uint8Array(10 * 1024 * 1024 + 1)
    expect((await upload(TOKEN_A, path, tooBig)).status).toBe(413)
    expect(r2.objects.size).toBe(0)
  })

  it('rejects bad paths and invalid bodies', async () => {
    const badPaths = [
      `${USER_A}/../${USER_B}/x.jpg`,
      `/${USER_A}/e1/x.jpg`,
      `${USER_A}/e1/x.jpg/`,
      `${USER_A}\\e1\\x.jpg`,
      'single-segment',
      `${USER_A}/e1/bad name.jpg`,
    ]
    for (const bad of badPaths) {
      const res = await upload(TOKEN_A, bad, bytes)
      expect([400, 403], bad).toContain(res.status)
    }
    expect((await sign(TOKEN_A, [uploadPath(USER_B, 'e1', 'x.jpg')])).status).toBe(403)
    expect((await call('POST', '/v1/sign', { token: TOKEN_A, body: { paths: 'nope' } })).status).toBe(400)
    expect((await call('POST', '/v1/sign', { token: TOKEN_A, rawBody: '{bad json', headers: { 'Content-Type': 'application/json' } })).status).toBe(400)
  })

  it('rejects tampered, expired and unsigned media URLs', async () => {
    await upload(TOKEN_A, path, bytes)
    const signed = await (await sign(TOKEN_A, [path])).json() as { urls: Record<string, string> }
    const url = new URL(signed.urls[path])
    const exp = url.searchParams.get('exp')!
    const sig = url.searchParams.get('sig')!

    const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`
    expect((await call('GET', `/v1/media?path=${encodeURIComponent(path)}&exp=${exp}&sig=${tamperedSig}`)).status).toBe(403)

    const otherPath = uploadPath(USER_A, 'entry-1', 'other.jpg')
    expect((await call('GET', `/v1/media?path=${encodeURIComponent(otherPath)}&exp=${exp}&sig=${sig}`)).status).toBe(403)

    const expired = String(Math.floor(Date.now() / 1000) - 5)
    expect((await call('GET', `/v1/media?path=${encodeURIComponent(path)}&exp=${expired}&sig=${sig}`)).status).toBe(403)
    expect((await call('GET', `/v1/media?path=${encodeURIComponent(path)}`)).status).toBe(403)

    const missing = uploadPath(USER_A, 'entry-1', 'missing.jpg')
    const missingSigned = await (await sign(TOKEN_A, [missing])).json() as { urls: Record<string, string | null> }
    expect(missingSigned.urls[missing]).toBeNull()
    expect((await call('GET', `/v1/media?path=${encodeURIComponent(missing)}&exp=${exp}&sig=${sig}`)).status).toBe(403)
  })
})

describe('cross-account isolation', () => {
  const pathA = uploadPath(USER_A, 'ea', 'a.jpg')
  const pathB = uploadPath(USER_B, 'eb', 'b.jpg')
  const bytesA = new Uint8Array([1, 1, 1, 1])
  const bytesB = new Uint8Array([2, 2, 2, 2, 2])

  beforeEach(async () => {
    expect((await upload(TOKEN_A, pathA, bytesA)).status).toBe(201)
    expect((await upload(TOKEN_B, pathB, bytesB)).status).toBe(201)
  })

  it('blocks A from uploading, signing, verifying, listing or deleting B paths', async () => {
    expect((await upload(TOKEN_A, pathB, new Uint8Array([7]))).status).toBe(403)
    expect((await sign(TOKEN_A, [pathB])).status).toBe(403)
    expect((await sign(TOKEN_A, [pathA, pathB])).status).toBe(403)
    expect((await call('POST', '/v1/verify', { token: TOKEN_A, body: { items: [{ path: pathB }] } })).status).toBe(403)
    expect((await call('POST', '/v1/verify', { token: TOKEN_A, body: { items: [{ path: pathA }, { path: pathB }] } })).status).toBe(403)
    expect((await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: [pathB] } })).status).toBe(403)
    expect((await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: [pathA, pathB] } })).status).toBe(403)
    expect((await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [pathB] } })).status).toBe(403)
    expect((await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [pathA, pathB] } })).status).toBe(403)

    const prefixes = [USER_B, `${USER_B}/`, `${USER_B}/eb/`]
    for (const prefix of prefixes) {
      expect((await call('GET', `/v1/list?prefix=${encodeURIComponent(prefix)}`, { token: TOKEN_A })).status, prefix).toBe(403)
    }
    expect((await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_B}extra/`)}`, { token: TOKEN_A })).status).toBe(403)
    expect((await call('GET', `/v1/list?prefix=${encodeURIComponent(`../${USER_B}/`)}`, { token: TOKEN_A })).status).toBe(400)
  })

  it('leaves both accounts untouched after the forged requests', async () => {
    await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [pathA, pathB] } })
    expect(r2.objects.get(pathA)?.bytes).toEqual(bytesA)
    expect(r2.objects.get(pathB)?.bytes).toEqual(bytesB)

    const signedB = await (await sign(TOKEN_B, [pathB])).json() as { urls: Record<string, string> }
    const url = new URL(signedB.urls[pathB])
    const media = await call('GET', `${url.pathname}${url.search}`)
    expect(media.status).toBe(200)
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(bytesB)

    const listA = await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_A}/`)}`, { token: TOKEN_A })
    const listedA = await listA.json() as { keys: string[] }
    expect(listedA.keys).toEqual([pathA])
    const listB = await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_B}/`)}`, { token: TOKEN_B })
    const listedB = await listB.json() as { keys: string[] }
    expect(listedB.keys).toEqual([pathB])
  })
})

describe('delete, list and verify', () => {
  it('deletes only explicitly listed owned paths and is idempotent', async () => {
    const one = uploadPath(USER_A, 'e1', 'one.jpg')
    const two = uploadPath(USER_A, 'e1', 'two.jpg')
    const keep = uploadPath(USER_A, 'e2', 'keep.jpg')
    await upload(TOKEN_A, one, new Uint8Array([1]))
    await upload(TOKEN_A, two, new Uint8Array([2]))
    await upload(TOKEN_A, keep, new Uint8Array([3]))

    const del = await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [one, two] } })
    expect(del.status).toBe(200)
    expect(await del.json()).toEqual({ ok: true, deleted: 2 })
    expect(r2.objects.has(one)).toBe(false)
    expect(r2.objects.has(two)).toBe(false)
    expect(r2.objects.has(keep)).toBe(true)

    const again = await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [one] } })
    expect(again.status).toBe(200)
    const empty = await call('POST', '/v1/delete', { token: TOKEN_A, body: { paths: [] } })
    expect(empty.status).toBe(200)
  })

  it('lists folders with cursor pagination within the owner prefix', async () => {
    const keys = [
      uploadPath(USER_A, 'e1', 'a.jpg'),
      uploadPath(USER_A, 'e1', 'b.jpg'),
      uploadPath(USER_A, 'e1', 'c.jpg'),
      uploadPath(USER_A, 'e2', 'd.jpg'),
    ]
    for (let i = 0; i < keys.length; i += 1) await upload(TOKEN_A, keys[i], new Uint8Array([i]))

    const first = await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_A}/e1/`)}&limit=2`, { token: TOKEN_A })
    const page1 = await first.json() as { keys: string[]; truncated: boolean; cursor: string | null }
    expect(page1.keys).toHaveLength(2)
    expect(page1.truncated).toBe(true)
    expect(page1.cursor).toBeTruthy()
    const second = await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_A}/e1/`)}&limit=2&cursor=${encodeURIComponent(page1.cursor!)}`, { token: TOKEN_A })
    const page2 = await second.json() as { keys: string[]; truncated: boolean; cursor: string | null }
    expect(page2.keys).toHaveLength(1)
    expect(page2.truncated).toBe(false)
    expect(page2.cursor).toBeNull()
    expect([...page1.keys, ...page2.keys].sort()).toEqual(keys.slice(0, 3).sort())

    const all = await call('GET', `/v1/list?prefix=${encodeURIComponent(`${USER_A}/`)}`, { token: TOKEN_A })
    const allBody = await all.json() as { keys: string[] }
    expect(allBody.keys.sort()).toEqual(keys.sort())
  })

  it('reports existence for owned paths only and rejects foreign paths', async () => {
    const present = uploadPath(USER_A, 'e1', 'present.jpg')
    const missing = uploadPath(USER_A, 'e1', 'missing.jpg')
    await upload(TOKEN_A, present, new Uint8Array([1, 2, 3]))
    const res = await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: [present, missing] } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ exists: { [present]: true, [missing]: false } })

    const foreign = uploadPath(USER_B, 'e1', 'b.jpg')
    expect((await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: [foreign] } })).status).toBe(403)
    expect((await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: 'nope' } })).status).toBe(400)
    const tooMany = Array.from({ length: 101 }, (_, i) => uploadPath(USER_A, 'e1', `p${i}.jpg`))
    expect((await call('POST', '/v1/exists', { token: TOKEN_A, body: { paths: tooMany } })).status).toBe(400)
  })

  it('verifies stored bytes against expected size and sha256', async () => {
    const path = uploadPath(USER_A, 'e1', 'v.jpg')
    const bytes = new Uint8Array([5, 4, 3, 2, 1, 0])
    const digest = await sha256(bytes)
    await upload(TOKEN_A, path, bytes)

    const ok = await call('POST', '/v1/verify', {
      token: TOKEN_A,
      body: { items: [{ path, sha256: digest, size: bytes.byteLength }] },
    })
    const okBody = await ok.json() as { results: Record<string, { exists: boolean; matches: boolean; sha256: string; size: number }> }
    expect(okBody.results[path]).toMatchObject({ exists: true, matches: true, sha256: digest, size: bytes.byteLength })

    const wrong = await call('POST', '/v1/verify', {
      token: TOKEN_A,
      body: { items: [{ path, sha256: '0'.repeat(64), size: bytes.byteLength }] },
    })
    const wrongBody = await wrong.json() as { results: Record<string, { exists: boolean; matches: boolean }> }
    expect(wrongBody.results[path]).toMatchObject({ exists: true, matches: false })

    const missing = uploadPath(USER_A, 'e1', 'missing.jpg')
    const miss = await call('POST', '/v1/verify', { token: TOKEN_A, body: { items: [{ path: missing }] } })
    const missBody = await miss.json() as { results: Record<string, { exists: boolean; matches: boolean }> }
    expect(missBody.results[missing]).toEqual({ exists: false, matches: false })

    const tooMany = await call('POST', '/v1/verify', {
      token: TOKEN_A,
      body: { items: Array.from({ length: 5 }, () => ({ path })) },
    })
    expect(tooMany.status).toBe(400)

    const badHash = await call('POST', '/v1/verify', { token: TOKEN_A, body: { items: [{ path, sha256: 'nope' }] } })
    expect(badHash.status).toBe(400)
  })
})

describe('CORS', () => {
  it('allows the production site and localhost, rejects other origins on preflight', async () => {
    const preflight = await call('OPTIONS', '/v1/sign', { origin: PROD_ORIGIN })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(PROD_ORIGIN)
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')

    const local = await call('OPTIONS', '/v1/sign', { origin: 'http://localhost:5173' })
    expect(local.status).toBe(204)
    expect(local.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173')

    const evil = await call('OPTIONS', '/v1/sign', { origin: 'https://evil.example' })
    expect(evil.status).toBe(403)
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull()

    const health = await call('GET', '/health', { origin: PROD_ORIGIN })
    expect(health.headers.get('Access-Control-Allow-Origin')).toBe(PROD_ORIGIN)
    expect(health.headers.get('Vary')).toBe('Origin')

    const healthEvil = await call('GET', '/health', { origin: 'https://evil.example' })
    expect(healthEvil.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
})
