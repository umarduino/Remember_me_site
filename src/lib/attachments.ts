import { v4 as uuidv4 } from 'uuid'
import { supabase } from './supabase'
import {
  ATTACHMENT_BUCKET,
  ATTACHMENT_JPEG_QUALITY,
  ATTACHMENT_MAX_EDGE,
  ATTACHMENT_SIGNED_URL_TTL_SECONDS,
  ATTACHMENT_THUMB_EDGE,
  ATTACHMENT_THUMB_QUALITY,
  MAX_ATTACHMENT_SOURCE_BYTES,
  attachmentPathsOf,
  isSafeStoragePath,
  sanitizeAttachmentFileName,
} from './attachmentModel'
import type { EntryAttachment } from '@/types'
import {
  gatewayDeletePaths,
  gatewayListAll,
  gatewaySignUrls,
  gatewayUploadObject,
  isR2MediaEnabled,
} from './mediaGateway'

export class AttachmentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AttachmentError'
  }
}

export interface UploadablePhoto {
  id: string
  name: string
  main: Blob
  thumb: Blob
  width: number
  height: number
  createdAt: string
}

export interface PendingPhoto extends UploadablePhoto {
  localId: string
  /** Object URL of the compressed thumbnail, for instant local previews. */
  previewUrl: string
  originalSize: number
}

export function revokePendingPhoto(photo: PendingPhoto): void {
  try { URL.revokeObjectURL(photo.previewUrl) } catch {}
}

export function revokePendingPhotos(photos: readonly PendingPhoto[]): void {
  for (const photo of photos) revokePendingPhoto(photo)
}

export function attachmentStoragePaths(ownerId: string, entryId: string, attachmentId: string): { path: string; thumbPath: string } {
  return {
    path: `${ownerId}/${entryId}/${attachmentId}.jpg`,
    thumbPath: `${ownerId}/${entryId}/${attachmentId}.thumb.jpg`,
  }
}

function friendlyStorageError(err: unknown): string {
  const raw = err && typeof err === 'object' && 'message' in err
    ? String((err as { message?: unknown }).message ?? '')
    : err instanceof Error
      ? err.message
      : String(err ?? '')
  const message = raw || 'Unknown error'
  if (/bucket not found/i.test(message)) return 'Photo storage is not set up yet.'
  if (/row-level security|not authorized|unauthorized|forbidden|401|403/i.test(message)) return 'You do not have permission to change these photos.'
  if (/payload too large|maximum allowed size|exceeded|too_large|413/i.test(message)) return 'That photo is too large to upload.'
  if (/failed to fetch|network|offline|load failed/i.test(message)) return 'Could not reach photo storage. Check your connection and try again.'
  return 'Photo storage could not complete that request. Please try again.'
}

// ─── Image preparation ────────────────────────────────────────────────────────

interface DecodedImage {
  source: CanvasImageSource
  width: number
  height: number
  close: () => void
}

async function decodeImage(blob: Blob): Promise<DecodedImage> {
  if (typeof document === 'undefined') throw new AttachmentError('Photos can only be prepared in the browser.')
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
      if (bitmap.width > 0 && bitmap.height > 0) {
        return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
      }
      bitmap.close()
    } catch {
      // Some browsers reject certain formats/options here; try <img> below.
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    if (typeof img.decode === 'function') {
      await img.decode()
    } else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = () => reject(new Error('Image could not be decoded'))
      })
    }
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('Image could not be decoded')
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new AttachmentError('This photo could not be prepared.')),
      'image/jpeg',
      quality,
    )
  })
}

async function renderJpeg(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxEdge: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const { width, height } = fitWithin(sourceWidth, sourceHeight, maxEdge)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new AttachmentError('Your browser cannot prepare photos.')
  // Flatten transparent pixels onto white and re-encode as JPEG, which also
  // strips EXIF/GPS metadata from the stored copy.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, width, height)
  return { blob: await canvasToJpeg(canvas, quality), width, height }
}

/**
 * Validate, resize, strip metadata, and create a thumbnail for a chosen file.
 * Runs locally in the browser before anything is uploaded.
 */
export async function preparePhotoFromFile(file: File): Promise<PendingPhoto> {
  const label = sanitizeAttachmentFileName(file?.name || 'photo')
  if (!file || file.size <= 0) throw new AttachmentError('That file is empty.')
  const type = (file.type || '').toLowerCase()
  if (type === 'image/svg+xml') throw new AttachmentError('SVG files are not supported. Choose a JPEG or PNG photo.')
  if (type && !type.startsWith('image/')) throw new AttachmentError(`"${label}" is not an image.`)
  if (file.size > MAX_ATTACHMENT_SOURCE_BYTES) {
    throw new AttachmentError(`"${label}" is larger than 10 MB. Choose a smaller photo.`)
  }

  let decoded: DecodedImage | null = null
  try {
    decoded = await decodeImage(file)
    const main = await renderJpeg(decoded.source, decoded.width, decoded.height, ATTACHMENT_MAX_EDGE, ATTACHMENT_JPEG_QUALITY)
    const thumb = await renderJpeg(decoded.source, decoded.width, decoded.height, ATTACHMENT_THUMB_EDGE, ATTACHMENT_THUMB_QUALITY)
    return {
      localId: uuidv4(),
      id: uuidv4(),
      name: label,
      previewUrl: URL.createObjectURL(thumb.blob),
      main: main.blob,
      thumb: thumb.blob,
      width: main.width,
      height: main.height,
      originalSize: file.size,
      createdAt: new Date().toISOString(),
    }
  } catch (err) {
    if (err instanceof AttachmentError) throw err
    throw new AttachmentError(`Couldn't read "${label}". Try a JPEG or PNG photo.`)
  } finally {
    decoded?.close()
  }
}

/** Turn a file-picker selection into prepared photos, respecting remaining room. */
export async function preparePhotoSelection(
  files: FileList | readonly File[],
  room: number,
): Promise<{ photos: PendingPhoto[]; errors: string[] }> {
  const all = Array.from(files)
  const errors: string[] = []
  const allowed = Math.max(0, room)
  if (all.length > allowed) {
    errors.push(allowed === 0
      ? 'You already have the maximum of 4 photos for this entry.'
      : `You can add ${allowed} more photo${allowed === 1 ? '' : 's'} (up to 4 per entry).`)
  }
  const photos: PendingPhoto[] = []
  for (const file of all.slice(0, allowed)) {
    try {
      photos.push(await preparePhotoFromFile(file))
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Could not prepare that photo.')
    }
  }
  return { photos, errors }
}

/** Prepare a photo bundled inside a Remember Me ZIP backup for upload. */
export async function prepareImportedPhoto(
  mainBytes: Uint8Array,
  meta: { id: string; name: string; createdAt: string },
): Promise<UploadablePhoto> {
  const label = sanitizeAttachmentFileName(meta.name || 'photo.jpg')
  // Copy into a fresh ArrayBuffer-backed view so Blob accepts it under strict TS lib types.
  const mainCopy = new Uint8Array(mainBytes.byteLength)
  mainCopy.set(mainBytes)
  const mainBlob = new Blob([mainCopy.buffer], { type: 'image/jpeg' })
  let decoded: DecodedImage | null = null
  try {
    decoded = await decodeImage(mainBlob)
    const thumb = await renderJpeg(decoded.source, decoded.width, decoded.height, ATTACHMENT_THUMB_EDGE, ATTACHMENT_THUMB_QUALITY)
    return {
      id: meta.id,
      name: label,
      main: mainBlob,
      thumb: thumb.blob,
      width: decoded.width,
      height: decoded.height,
      createdAt: meta.createdAt || new Date().toISOString(),
    }
  } catch (err) {
    if (err instanceof AttachmentError) throw err
    throw new AttachmentError(`The photo "${label}" in this backup could not be read. Nothing was imported.`)
  } finally {
    decoded?.close()
  }
}

// ─── Storage operations (R2 gateway with Supabase fallback) ───────────────────

async function uploadStorageObject(ownerId: string, path: string, body: Blob, contentType = 'image/jpeg'): Promise<void> {
  if (!supabase) throw new AttachmentError('Cloud storage is not configured.')
  if (isR2MediaEnabled()) {
    const bytes = new Uint8Array(await body.arrayBuffer())
    await gatewayUploadObject(ownerId, path, bytes, contentType)
    return
  }
  const { error } = await supabase.storage.from(ATTACHMENT_BUCKET).upload(path, body, {
    contentType,
    cacheControl: '31536000',
    upsert: false,
  })
  if (error) throw error
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const runners = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      for (;;) {
        const index = next
        if (index >= items.length) return
        next += 1
        await worker(items[index])
      }
    },
  )
  await Promise.all(runners)
}

/**
 * Upload prepared photos for one entry. On any failure, every object uploaded
 * so far in this call is removed so the entry metadata never points at a
 * missing file. Returns metadata using deterministic per-account paths.
 */
export async function uploadPreparedPhotos(
  ownerId: string,
  entryId: string,
  photos: readonly UploadablePhoto[],
): Promise<EntryAttachment[]> {
  if (photos.length === 0) return []
  if (!supabase) throw new AttachmentError('Cloud storage is not configured.')
  if (!isSafeStoragePath(`${ownerId}/${entryId}/probe.jpg`)) {
    throw new AttachmentError('Could not prepare safe storage paths for these photos.')
  }
  const uploadedPaths: string[] = []
  const result: EntryAttachment[] = []
  try {
    for (const photo of photos) {
      const { path, thumbPath } = attachmentStoragePaths(ownerId, entryId, photo.id)
      if (!isSafeStoragePath(path) || !isSafeStoragePath(thumbPath)) {
        throw new AttachmentError('Could not prepare safe storage paths for these photos.')
      }
      await uploadStorageObject(ownerId, path, photo.main)
      uploadedPaths.push(path)

      await uploadStorageObject(ownerId, thumbPath, photo.thumb)
      uploadedPaths.push(thumbPath)

      result.push({
        id: photo.id,
        path,
        thumbPath,
        name: sanitizeAttachmentFileName(photo.name),
        mimeType: 'image/jpeg',
        size: photo.main.size,
        width: photo.width,
        height: photo.height,
        createdAt: photo.createdAt,
      })
    }
    return result
  } catch (err) {
    if (uploadedPaths.length > 0) await removeAttachmentPaths(uploadedPaths)
    if (err instanceof AttachmentError) throw err
    throw new AttachmentError(friendlyStorageError(err))
  }
}

/**
 * Remove storage objects by path. Returns the paths that could NOT be confirmed
 * removed so callers can keep them queued for a later retry. When R2 is active
 * the primary copy is removed there and any legacy Supabase copy is cleaned up
 * best-effort; a path only counts as done when both removals succeeded.
 */
export async function removeAttachmentPaths(paths: readonly string[]): Promise<string[]> {
  const clean = [...new Set(paths.filter(isSafeStoragePath))]
  if (clean.length === 0) return []
  if (!supabase) return clean
  const failed = new Set<string>()

  if (isR2MediaEnabled()) {
    const byOwner = new Map<string, string[]>()
    for (const path of clean) {
      const owner = path.split('/')[0]
      const group = byOwner.get(owner)
      if (group) group.push(path)
      else byOwner.set(owner, [path])
    }
    for (const [owner, group] of byOwner) {
      try {
        const r2Failed = await gatewayDeletePaths(owner, group)
        for (const path of r2Failed) failed.add(path)
      } catch (err) {
        console.warn('[attachments] could not remove R2 photo files:', err instanceof Error ? err.message : err)
        for (const path of group) failed.add(path)
      }
    }
  }

  // Legacy Supabase cleanup (and the only cleanup when R2 is not enabled).
  const bucket = supabase.storage.from(ATTACHMENT_BUCKET)
  for (let i = 0; i < clean.length; i += 100) {
    const chunk = clean.slice(i, i + 100)
    try {
      const { error } = await bucket.remove(chunk)
      if (error) {
        console.warn('[attachments] could not remove photo files:', error.message)
        for (const path of chunk) failed.add(path)
      }
    } catch (err) {
      console.warn('[attachments] could not remove photo files:', err)
      for (const path of chunk) failed.add(path)
    }
  }
  return clean.filter(path => failed.has(path))
}

async function listR2Folder(ownerId: string, folder: string): Promise<string[]> {
  if (!isR2MediaEnabled()) return []
  try {
    return await gatewayListAll(ownerId, `${folder}/`)
  } catch (err) {
    console.warn('[attachments] could not list R2 photo folder:', err instanceof Error ? err.message : err)
    return []
  }
}

async function listSupabaseFolder(folder: string): Promise<string[]> {
  if (!supabase) return []
  const bucket = supabase.storage.from(ATTACHMENT_BUCKET)
  const found: string[] = []
  try {
    for (let offset = 0; offset < 2000; offset += 100) {
      const { data, error } = await bucket.list(folder, { limit: 100, offset })
      if (error) {
        console.warn('[attachments] could not list photo folder:', error.message)
        break
      }
      const rows = data ?? []
      for (const item of rows) {
        if (item && typeof item.name === 'string' && item.name) found.push(`${folder}/${item.name}`)
      }
      if (rows.length < 100) break
    }
  } catch (err) {
    console.warn('[attachments] could not list photo folder:', err)
  }
  return found
}

/** Remove every object under an entry's folder (used only after the row delete succeeds). */
export async function deleteEntryAttachmentFolder(ownerId: string, entryId: string): Promise<void> {
  if (!supabase || !ownerId || !entryId) return
  const folder = `${ownerId}/${entryId}`
  if (!isSafeStoragePath(`${folder}/probe.jpg`)) return
  try {
    const [r2Keys, supaKeys] = await Promise.all([listR2Folder(ownerId, folder), listSupabaseFolder(folder)])
    const toRemove = [...new Set([...r2Keys, ...supaKeys])]
    if (toRemove.length > 0) await removeAttachmentPaths(toRemove)
  } catch (err) {
    console.warn('[attachments] could not clean photo folder:', err)
  }
}

function groupPathsByOwner(paths: readonly string[]): Map<string, string[]> {
  const byOwner = new Map<string, string[]>()
  for (const path of paths) {
    const owner = path.split('/')[0]
    const group = byOwner.get(owner)
    if (group) group.push(path)
    else byOwner.set(owner, [path])
  }
  return byOwner
}

/** R2 signed URLs for owned groups. Groups whose R2 call fails are omitted so callers fall back to Supabase. */
async function signR2Paths(paths: readonly string[]): Promise<Map<string, string | null>> {
  const signed = new Map<string, string | null>()
  for (const [owner, group] of groupPathsByOwner(paths)) {
    try {
      const result = await gatewaySignUrls(owner, group, ATTACHMENT_SIGNED_URL_TTL_SECONDS)
      for (const path of group) {
        if (result.has(path)) signed.set(path, result.get(path) ?? null)
      }
    } catch (err) {
      console.warn('[attachments] could not sign R2 photo links:', err instanceof Error ? err.message : err)
    }
  }
  return signed
}

async function fetchSignedBlob(url: string): Promise<Blob> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.blob()
      lastError = new Error(`Photo download failed (${response.status}).`)
      if (response.status === 403 || response.status === 404) break
    } catch (err) {
      lastError = err
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Photo download failed.')
}

export async function downloadAttachmentBlobs(paths: readonly string[], concurrency = 4): Promise<Map<string, Blob>> {
  if (!supabase) throw new AttachmentError('Cloud storage is not configured.')
  const unique = [...new Set(paths.filter(isSafeStoragePath))]
  const out = new Map<string, Blob>()
  if (unique.length === 0) return out

  const fallback: string[] = []
  if (isR2MediaEnabled()) {
    const signed = await signR2Paths(unique)
    const r2Paths = unique.filter(path => typeof signed.get(path) === 'string')
    await runPool(r2Paths, concurrency, async path => {
      try {
        out.set(path, await fetchSignedBlob(signed.get(path)!))
      } catch (err) {
        // Dual-read: fall through to the legacy Supabase copy for this path.
        console.warn('[attachments] R2 photo download failed, trying Supabase copy:', err instanceof Error ? err.message : err)
      }
    })
    for (const path of unique) if (!out.has(path)) fallback.push(path)
  } else {
    fallback.push(...unique)
  }

  const bucket = supabase.storage.from(ATTACHMENT_BUCKET)
  await runPool(fallback, concurrency, async path => {
    const { data, error } = await bucket.download(path)
    if (error || !data) throw new AttachmentError(friendlyStorageError(error ?? new Error('Photo download failed.')))
    out.set(path, data)
  })
  return out
}

/** Sign paths for display: R2 first, then Supabase for missing/legacy/failed ones. */
async function signPathsForDisplay(paths: readonly string[]): Promise<Map<string, string | null>> {
  const signed = new Map<string, string | null>()
  const remaining: string[] = []
  if (isR2MediaEnabled()) {
    const r2 = await signR2Paths(paths)
    for (const path of paths) {
      const url = r2.get(path)
      if (typeof url === 'string' && url) signed.set(path, url)
      else remaining.push(path)
    }
  } else {
    remaining.push(...paths)
  }
  if (remaining.length > 0 && supabase) {
    const bucket = supabase.storage.from(ATTACHMENT_BUCKET)
    try {
      const { data, error } = await bucket.createSignedUrls(remaining, ATTACHMENT_SIGNED_URL_TTL_SECONDS)
      if (error) {
        console.warn('[attachments] could not sign photo links:', error.message)
      } else {
        const rows = data ?? []
        remaining.forEach((path, index) => {
          const row = rows[index]
          signed.set(path, row && !row.error && row.signedUrl ? row.signedUrl : null)
        })
      }
    } catch (err) {
      console.warn('[attachments] could not sign photo links:', err)
    }
  }
  return signed
}

// ─── Signed URL cache (viewing photos in the private bucket) ──────────────────

interface QueuedUrlRequest {
  force: boolean
  waiters: Array<(url: string | null) => void>
}

const urlCache = new Map<string, { url: string; expiresAt: number }>()
const inflightUrls = new Map<string, Promise<string | null>>()
const queuedUrls = new Map<string, QueuedUrlRequest>()
let urlFlushTimer: ReturnType<typeof setTimeout> | null = null
let urlEpoch = 0

function cachedUrl(path: string): string | null {
  const hit = urlCache.get(path)
  if (!hit) return null
  if (hit.expiresAt - Date.now() > 60_000) return hit.url
  return null
}

export function getCachedAttachmentUrl(path: string | null | undefined): string | null {
  if (!path || !isSafeStoragePath(path)) return null
  return cachedUrl(path)
}

/** Drop every signed URL when switching accounts or signing out. */
export function clearAttachmentUrlCache(): void {
  urlEpoch += 1
  urlCache.clear()
  inflightUrls.clear()
  if (urlFlushTimer !== null) {
    clearTimeout(urlFlushTimer)
    urlFlushTimer = null
  }
  for (const request of queuedUrls.values()) {
    for (const waiter of request.waiters) waiter(null)
  }
  queuedUrls.clear()
}

function scheduleUrlFlush(): void {
  if (urlFlushTimer !== null) return
  urlFlushTimer = setTimeout(() => {
    urlFlushTimer = null
    void flushQueuedUrls()
  }, 0)
}

function requestSingleUrl(path: string, force: boolean): Promise<string | null> {
  if (!isSafeStoragePath(path)) return Promise.resolve(null)
  const cached = cachedUrl(path)
  if (cached && !force) return Promise.resolve(cached)
  const pending = inflightUrls.get(path)
  if (pending) return pending
  return new Promise<string | null>(resolve => {
    const queued = queuedUrls.get(path)
    if (queued) {
      queued.force = queued.force || force
      queued.waiters.push(resolve)
    } else {
      queuedUrls.set(path, { force, waiters: [resolve] })
    }
    scheduleUrlFlush()
  })
}

async function flushQueuedUrls(): Promise<void> {
  if (queuedUrls.size === 0) return
  const epoch = urlEpoch
  const batch = [...queuedUrls.entries()]
  queuedUrls.clear()

  const deferred: Array<{ path: string; promise: Promise<string | null>; resolve: (url: string | null) => void; waiters: Array<(url: string | null) => void> }> = []
  for (const [path, request] of batch) {
    const cached = cachedUrl(path)
    if (cached && !request.force) {
      for (const waiter of request.waiters) waiter(cached)
      continue
    }
    let resolveFn!: (url: string | null) => void
    const promise = new Promise<string | null>(resolve => { resolveFn = resolve })
    inflightUrls.set(path, promise)
    deferred.push({ path, promise, resolve: resolveFn, waiters: request.waiters })
  }
  if (deferred.length === 0) return

  const signed = new Map<string, string | null>()
  if (supabase) {
    const allPaths = deferred.map(item => item.path)
    for (let i = 0; i < allPaths.length; i += 50) {
      const chunk = allPaths.slice(i, i + 50)
      const signedChunk = await signPathsForDisplay(chunk)
      for (const path of chunk) signed.set(path, signedChunk.get(path) ?? null)
    }
  }

  const expiresAt = Date.now() + ATTACHMENT_SIGNED_URL_TTL_SECONDS * 1000
  for (const item of deferred) {
    const stale = epoch !== urlEpoch
    const url = stale ? null : (signed.get(item.path) ?? null)
    if (!stale) {
      if (url) urlCache.set(item.path, { url, expiresAt })
      if (inflightUrls.get(item.path) === item.promise) inflightUrls.delete(item.path)
    }
    item.resolve(url)
    for (const waiter of item.waiters) waiter(url)
  }
}

/** Resolve signed viewing URLs for one or more private photo paths. */
export async function requestAttachmentUrls(
  paths: readonly string[],
  opts: { force?: boolean } = {},
): Promise<Map<string, string | null>> {
  const unique = [...new Set(paths.filter(isSafeStoragePath))]
  const entries = await Promise.all(unique.map(async path => [path, await requestSingleUrl(path, opts.force === true)] as const))
  return new Map(entries)
}

/** Unused re-export guard so tree-shaking keeps path helpers together. */
export { attachmentPathsOf }
