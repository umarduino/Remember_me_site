import type { EntryAttachment, JournalEntry } from '@/types'

// Shared attachment constants. Keep these in sync with the Android app when
// it gains picture attachments; metadata stored in journal_entries.attachments
// uses this shape.
export const ATTACHMENT_BUCKET = 'journal-media'
export const MAX_ATTACHMENTS_PER_ENTRY = 4
export const MAX_ATTACHMENT_SOURCE_BYTES = 10 * 1024 * 1024 // 10 MB source limit
export const ATTACHMENT_MAX_EDGE = 1600
export const ATTACHMENT_THUMB_EDGE = 480
export const ATTACHMENT_JPEG_QUALITY = 0.82
export const ATTACHMENT_THUMB_QUALITY = 0.75
export const ATTACHMENT_SIGNED_URL_TTL_SECONDS = 60 * 60
export const ATTACHMENT_URL_REFRESH_MS = (ATTACHMENT_SIGNED_URL_TTL_SECONDS - 10 * 60) * 1000

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const SAFE_STORAGE_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Storage object paths are opaque keys; reject traversal or odd characters. */
export function isSafeStoragePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 320) return false
  if (value.startsWith('/') || value.includes('\\') || value.includes('..')) return false
  if (!SAFE_STORAGE_PATH.test(value)) return false
  return value.split('/').every(segment => segment !== '.' && segment !== '..' && SAFE_SEGMENT.test(segment))
}

export function isSafeAttachmentId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value)
}

export function attachmentOwnerFromPath(path: string): string | null {
  if (!isSafeStoragePath(path)) return null
  const owner = path.split('/')[0]
  return owner ? owner : null
}

export function sanitizeAttachmentFileName(name: unknown): string {
  const fallback = 'photo.jpg'
  if (typeof name !== 'string') return fallback
  // Browsers may send a fake path like "C:\fakepath\photo.jpg".
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120)
  return clean || fallback
}

function finiteNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0
}

function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export function normalizeAttachment(raw: unknown): EntryAttachment | null {
  if (!isRecord(raw)) return null
  const id = isSafeAttachmentId(raw.id) ? raw.id : null
  if (!id) return null
  if (!isSafeStoragePath(raw.path) || !isSafeStoragePath(raw.thumbPath)) return null
  if (raw.path === raw.thumbPath) return null
  return {
    id,
    path: raw.path,
    thumbPath: raw.thumbPath,
    name: sanitizeAttachmentFileName(raw.name),
    mimeType: optionalText(raw.mimeType, 80) ?? 'image/jpeg',
    size: finiteNonNegative(raw.size),
    width: finiteNonNegative(raw.width),
    height: finiteNonNegative(raw.height),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  }
}

/** Validate whatever came from SQLite/Postgres/localStorage without dropping valid data. */
export function normalizeAttachments(value: unknown): EntryAttachment[] {
  if (!Array.isArray(value)) return []
  const seenIds = new Set<string>()
  const seenPaths = new Set<string>()
  const result: EntryAttachment[] = []
  for (const raw of value) {
    const attachment = normalizeAttachment(raw)
    if (!attachment) continue
    if (seenIds.has(attachment.id) || seenPaths.has(attachment.path) || seenPaths.has(attachment.thumbPath)) continue
    seenIds.add(attachment.id)
    seenPaths.add(attachment.path)
    seenPaths.add(attachment.thumbPath)
    result.push(attachment)
  }
  return result
}

export function attachmentBelongsToOwner(attachment: EntryAttachment, ownerId: string): boolean {
  return attachmentOwnerFromPath(attachment.path) === ownerId
    && attachmentOwnerFromPath(attachment.thumbPath) === ownerId
}

export function attachmentPathsOf(attachment: Pick<EntryAttachment, 'path' | 'thumbPath'>): string[] {
  return [attachment.path, attachment.thumbPath]
}

export function entryAttachmentPaths(entry: Pick<JournalEntry, 'attachments'>): string[] {
  return (entry.attachments ?? []).flatMap(attachmentPathsOf)
}
