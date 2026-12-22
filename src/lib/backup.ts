import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { EntryAttachment, JournalEntry, MoodKey } from '@/types'
import {
  MAX_ATTACHMENTS_PER_ENTRY,
  attachmentBelongsToOwner,
  attachmentPathsOf,
  normalizeAttachments,
} from './attachmentModel'
import {
  AttachmentError,
  downloadAttachmentBlobs,
  prepareImportedPhoto,
  removeAttachmentPaths,
  uploadPreparedPhotos,
  type UploadablePhoto,
} from './attachments'
import { useStore } from '@/store/useStore'
import { requestSyncNow } from './syncEvents'
import { countWords } from './utils'

export const BACKUP_FORMAT_VERSION = 2

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  // Copy into a fresh ArrayBuffer-backed view so Blob accepts it under strict TS lib types.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy.buffer], { type })
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeMarkdownAlt(value: string): string {
  return value.replace(/[[\]\\\r\n]/g, ' ')
}

function friendlyFileError(error: unknown, fallback: string): Error {
  if (error instanceof BackupError) return error
  console.warn('[backup] operation failed:', error)
  return new BackupError(fallback)
}

/** Sealed time capsules: content and photos stay hidden in Markdown/PDF (ZIP keeps them). */
export function isSealedCapsule(entry: Pick<JournalEntry, 'timeCapsuleDate'>): boolean {
  if (!entry.timeCapsuleDate) return false
  return new Date(entry.timeCapsuleDate).getTime() > Date.now()
}

// ─── Backup export (.zip with entries.json + media/<attachmentId>.jpg) ────────

export async function buildBackupZip(entries: readonly JournalEntry[]): Promise<{ blob: Blob; photoCount: number }> {
  const exportEntries = entries.map(entry => ({
    ...entry,
    attachments: normalizeAttachments(entry.attachments),
  }))
  const allAttachments = exportEntries.flatMap(entry => entry.attachments)

  let blobs = new Map<string, Blob>()
  if (allAttachments.length > 0) {
    try {
      blobs = await downloadAttachmentBlobs(allAttachments.map(att => att.path))
    } catch (err) {
      throw friendlyFileError(err, 'Could not download your photos for the backup. Nothing was exported. Check your connection and try again.')
    }
  }

  const files: Zippable = {}
  files['entries.json'] = strToU8(JSON.stringify({
    version: BACKUP_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    entries: exportEntries,
  }, null, 2))

  for (const att of allAttachments) {
    const blob = blobs.get(att.path)
    if (!blob) {
      throw new BackupError('One of your photos could not be found for the backup. Nothing was exported.')
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await blob.arrayBuffer())
    } catch (err) {
      throw friendlyFileError(err, 'Could not read one of your photos for the backup. Nothing was exported.')
    }
    // JPEG data is already compressed, so store it without deflating again.
    files[`media/${att.id}.jpg`] = [bytes, { level: 0 }]
  }

  let zipped: Uint8Array
  try {
    zipped = zipSync(files)
  } catch (err) {
    throw friendlyFileError(err, 'Could not create the backup file. Nothing was exported.')
  }
  return { blob: bytesToBlob(zipped, 'application/zip'), photoCount: allAttachments.length }
}

// ─── Markdown export (thumbnails embedded as data URIs) ───────────────────────

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('Photo could not be read')))
    reader.onerror = () => reject(new Error('Photo could not be read'))
    reader.readAsDataURL(blob)
  })
}

export async function buildMarkdownExport(entries: readonly JournalEntry[]): Promise<string> {
  const rows = entries.map(entry => ({
    entry,
    attachments: normalizeAttachments(entry.attachments),
    locked: isSealedCapsule(entry),
  }))
  const thumbPaths = [...new Set(rows.flatMap(row => (row.locked ? [] : row.attachments.map(att => att.thumbPath))))]

  let blobs = new Map<string, Blob>()
  if (thumbPaths.length > 0) {
    try {
      blobs = await downloadAttachmentBlobs(thumbPaths)
    } catch (err) {
      throw friendlyFileError(err, 'Could not download your photos for the Markdown export. Nothing was exported. Check your connection and try again.')
    }
  }

  const dataUrls = new Map<string, string>()
  for (const path of thumbPaths) {
    const blob = blobs.get(path)
    if (!blob) {
      throw new BackupError('One of your photos could not be found for the Markdown export. Nothing was exported.')
    }
    try {
      dataUrls.set(path, await blobToDataUrl(blob))
    } catch (err) {
      throw friendlyFileError(err, 'Could not read one of your photos for the Markdown export. Nothing was exported.')
    }
  }

  const lines = ['# Remember Me — Journal Export', `Exported: ${new Date().toLocaleDateString()}`, '']
  for (const { entry: e, attachments, locked } of rows) {
    const d = new Date(e.createdAt)
    lines.push(`## ${d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`)
    if (e.subject) lines.push(`### ${e.subject}`)
    if (e.mood) lines.push(`*Mood: ${e.mood}*`)
    if (locked) {
      lines.push('', `> Time capsule — unlocks ${new Date(e.timeCapsuleDate!).toLocaleDateString()}`, '')
    } else {
      lines.push('', e.content, '')
      // Sealed capsule photos stay hidden; open entries embed thumbnails.
      if (attachments.length > 0) {
        for (const att of attachments) {
          const dataUrl = dataUrls.get(att.thumbPath)
          if (dataUrl) lines.push(`![${escapeMarkdownAlt(att.name)}](${dataUrl})`)
        }
        lines.push('')
      }
    }
    if (e.tags.length) lines.push(`Tags: ${e.tags.join(' ')}`)
    lines.push('\n---\n')
  }
  return lines.join('\n')
}

// ─── PDF export (signed photo URLs, prints after images load) ─────────────────

export interface PdfPalette {
  bgColor: string
  textColor: string
  borderColor: string
  mutedColor: string
}

export function buildPdfHtml(
  entries: readonly JournalEntry[],
  signedUrls: ReadonlyMap<string, string>,
  palette: PdfPalette,
): string {
  const { bgColor, textColor, borderColor, mutedColor } = palette
  const moodColors: Record<string, string> = {
    joy: '#F6C95E', calm: '#8AB49A', sad: '#89A8C8',
    love: '#E8A0B4', fire: '#E8825A', dream: '#B8A0D8',
  }

  const renderContent = (text: string) =>
    text
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/__(.+?)__/g, '<u>$1</u>')
      .replace(/^> (.+)$/gm, '<blockquote style="border-left:3px solid #8AB49A;padding-left:12px;color:#9A8A9A;font-style:italic;margin:6px 0">$1</blockquote>')
      .replace(/^---$/gm, '<hr style="border:none;border-top:1px solid #E2D9CE;margin:12px 0">')
      .replace(/\n/g, '<br>')

  const entryRows = entries.map(e => {
    const d = new Date(e.createdAt)
    const dot = e.mood ? moodColors[e.mood] ?? '#E2D9CE' : '#E2D9CE'
    const mood = e.mood ? e.mood.charAt(0).toUpperCase() + e.mood.slice(1) : ''
    const dateStr = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    const subject = e.subject ? '<div class="subject">' + escapeHtml(e.subject) + '</div>' : ''
    const locked = isSealedCapsule(e)
    const content = locked
      ? '<span style="color:' + mutedColor + ';font-style:italic">Time capsule — unlocks '
        + escapeHtml(new Date(e.timeCapsuleDate!).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }))
        + '</span>'
      : renderContent(e.content)
    // Sealed capsule photos are never signed or embedded in the PDF.
    const attachments = locked ? [] : normalizeAttachments(e.attachments)
    let photos = ''
    if (attachments.length > 0) {
      const imgs = attachments.map(att => {
        const url = signedUrls.get(att.path)
        if (!url) {
          throw new BackupError('Could not prepare your photos for the PDF. Nothing was exported.')
        }
        return '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(att.name) + '">'
      }).join('')
      photos = '<div class="photos' + (attachments.length === 1 ? ' single' : '') + '">' + imgs + '</div>'
    }
    return (
      '<div class="entry">' +
      '<div class="meta"><span class="dot" style="background:' + dot + '"></span>' + dateStr + ' &middot; ' + timeStr + (mood ? ' &middot; ' + mood : '') + '</div>' +
      subject +
      '<div class="body">' + content + '</div>' +
      photos +
      '<div class="words">' + e.wordCount + ' words</div>' +
      '</div>'
    )
  }).join('')

  const exportDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Remember Me</title>' +
    '<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">' +
    '<style>' +
    '* { margin:0; padding:0; box-sizing:border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; color-adjust: exact !important; }' +
    'body { font-family: Manrope, sans-serif; background: ' + bgColor + '; color: ' + textColor + '; padding: 48px; max-width: 680px; margin: 0 auto; }' +
    '.cover { text-align:center; padding: 60px 0 48px; border-bottom: 1px solid ' + borderColor + '; margin-bottom: 48px; }' +
    '.cover h1 { font-family: Fraunces, Georgia, serif; font-size: 36px; font-weight: 600; letter-spacing: -0.02em; margin-bottom: 8px; color: ' + textColor + '; }' +
    '.cover p { font-size: 12px; letter-spacing: 0.03em; color: ' + mutedColor + '; font-family: Manrope, sans-serif; }' +
    '.entry { margin-bottom: 48px; padding-bottom: 48px; border-bottom: 1px solid ' + borderColor + '; page-break-inside: avoid; }' +
    '.entry:last-child { border-bottom: none; }' +
    '.meta { font-family: Manrope, sans-serif; font-size: 10px; font-weight: 700; color: ' + mutedColor + '; text-transform: uppercase; letter-spacing: 0.12em; margin-bottom: 8px; display: flex; align-items: center; gap: 8px; }' +
    '.dot { width: 8px; height: 8px; border-radius: 50% 50% 0 50%; display: inline-block; flex-shrink: 0; }' +
    '.subject { font-family: Fraunces, Georgia, serif; font-size: 23px; font-weight: 600; letter-spacing: -0.01em; margin-bottom: 12px; line-height: 1.3; color: ' + textColor + '; }' +
    '.body { font-family: Fraunces, Georgia, serif; font-size: 16px; line-height: 1.85; color: ' + textColor + '; }' +
    '.photos { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 16px; }' +
    '.photos.single { grid-template-columns: 1fr; }' +
    '.photos img { display: block; width: 100%; height: 190px; object-fit: cover; border-radius: 10px; border: 1px solid ' + borderColor + '; }' +
    '.photos.single img { height: 280px; object-fit: contain; background: ' + borderColor + '22; }' +
    '.words { font-family: Manrope, sans-serif; font-size: 10px; font-weight: 600; color: ' + mutedColor + '; margin-top: 10px; }' +
    '@media print { body { background: ' + bgColor + ' !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }' +
    '</style></head><body>' +
    '<div class="cover"><h1>Remember Me ✿</h1><p>Exported ' + exportDate + '</p><p style="margin-top:4px">' + entries.length + ' entries</p></div>' +
    entryRows +
    '<script>(function(){var printed=false;function go(){if(printed)return;printed=true;setTimeout(function(){try{window.focus();window.print();}catch(e){}},250);}function wait(){var imgs=Array.prototype.slice.call(document.images||[]);if(!imgs.length){go();return;}var left=imgs.length;function one(){left-=1;if(left<=0)go();}imgs.forEach(function(img){if(img.complete){one();return;}img.addEventListener("load",one,{once:true});img.addEventListener("error",one,{once:true});});}if(document.readyState==="complete"){wait();}else{window.addEventListener("load",wait);}setTimeout(go,20000);})();</script>' +
    '</body></html>'
}

// ─── Backup parsing (legacy JSON or ZIP) ──────────────────────────────────────

export interface BackupAttachmentRef {
  id: string
  name: string
  createdAt: string
}

export interface ParsedBackupEntry {
  id: string
  /** Account that owned this entry when the backup was exported (null if the file didn't say). */
  sourceUserId: string | null
  subject: string
  content: string
  mood: MoodKey | null
  tags: string[]
  aiNudge: string | null
  timeCapsuleDate: string | null
  timeCapsuleDelivered: boolean
  isFavorite: boolean
  collectionId: string | null
  wordCount: number
  createdAt: string
  updatedAt: string
  /** Photos that actually have files to restore (ZIP backups only). */
  attachments: BackupAttachmentRef[]
  /** How many valid attachment entries the source file listed, even if only as metadata. */
  attachmentMetadataCount: number
}

export interface ParsedBackup {
  isZip: boolean
  entries: ParsedBackupEntry[]
  /** Bundled photo files (ZIP only) keyed by attachment id. */
  media: Map<string, Uint8Array>
}

const MAX_ENTRIES_JSON_BYTES = 100 * 1024 * 1024
const MAX_MEDIA_BYTES = 25 * 1024 * 1024
const MEDIA_NAME = /^media\/([A-Za-z0-9_-]{1,80})\.jpg$/

function extractRawEntries(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed
  if (isRecord(parsed) && Array.isArray(parsed.entries)) return parsed.entries
  throw new BackupError("File format not recognized. Nothing was imported.")
}

function buildParsedEntries(raw: unknown[], media: Map<string, Uint8Array>, isZip: boolean): ParsedBackupEntry[] {
  const seenIds = new Set<string>()
  const entries: ParsedBackupEntry[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (typeof item.id !== 'string' || typeof item.content !== 'string' || typeof item.createdAt !== 'string') continue
    if (seenIds.has(item.id)) continue
    seenIds.add(item.id)

    const normalized = normalizeAttachments(item.attachments)
    let attachments: BackupAttachmentRef[] = []
    if (isZip && normalized.length > 0) {
      attachments = normalized.slice(0, MAX_ATTACHMENTS_PER_ENTRY).map(att => {
        if (!media.has(att.id)) {
          throw new BackupError('This backup is missing a photo for one of its entries. Nothing was imported.')
        }
        return { id: att.id, name: att.name, createdAt: att.createdAt }
      })
    }

    const content = item.content
    entries.push({
      id: item.id,
      sourceUserId: typeof item.userId === 'string' ? item.userId : null,
      subject: typeof item.subject === 'string' ? item.subject : '',
      content,
      mood: (typeof item.mood === 'string' ? item.mood : null) as MoodKey | null,
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
      aiNudge: typeof item.aiNudge === 'string' ? item.aiNudge : null,
      timeCapsuleDate: typeof item.timeCapsuleDate === 'string' ? item.timeCapsuleDate : null,
      timeCapsuleDelivered: item.timeCapsuleDelivered === true,
      isFavorite: item.isFavorite === true,
      collectionId: typeof item.collectionId === 'string' ? item.collectionId : null,
      wordCount: typeof item.wordCount === 'number' && Number.isFinite(item.wordCount) ? item.wordCount : countWords(content),
      createdAt: item.createdAt,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : item.createdAt,
      attachments,
      attachmentMetadataCount: normalized.length,
    })
  }
  if (entries.length === 0 && raw.length > 0) {
    throw new BackupError("File format not recognized. Nothing was imported.")
  }
  return entries
}

function parseZipBackup(bytes: Uint8Array): ParsedBackup {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, {
      filter: file => {
        if (file.name === 'entries.json') return file.originalSize <= MAX_ENTRIES_JSON_BYTES
        return MEDIA_NAME.test(file.name) && file.originalSize <= MAX_MEDIA_BYTES
      },
    })
  } catch (err) {
    console.warn('[backup] zip could not be opened:', err)
    throw new BackupError("This ZIP doesn't look like a Remember Me backup. Nothing was imported.")
  }
  const entriesBytes = files['entries.json']
  if (!entriesBytes) {
    throw new BackupError("This ZIP doesn't contain a Remember Me journal backup. Nothing was imported.")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(entriesBytes))
  } catch {
    throw new BackupError("The entries in this backup couldn't be read. Nothing was imported.")
  }
  const media = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(files)) {
    const match = MEDIA_NAME.exec(name)
    if (match) media.set(match[1], data)
  }
  const raw = extractRawEntries(parsed)
  return { isZip: true, entries: buildParsedEntries(raw, media, true), media }
}

export async function parseBackupFile(file: File): Promise<ParsedBackup> {
  if (!file || file.size === 0) throw new BackupError('That backup file is empty. Nothing was imported.')
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch (err) {
    throw friendlyFileError(err, "Couldn't read that file. Nothing was imported.")
  }
  const looksLikeZip = (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
      && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07))
    || /\.zip$/i.test(file.name || '')
  if (looksLikeZip) return parseZipBackup(bytes)

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, ''))
  } catch {
    throw new BackupError("Couldn't read that file. Nothing was imported.")
  }
  const raw = extractRawEntries(parsed)
  return { isZip: false, entries: buildParsedEntries(raw, new Map(), false), media: new Map() }
}

// ─── Backup import (atomic; re-uploads photos under the importer's account) ───

export interface ImportResult {
  imported: number
  skipped: number
  photos: number
  /** Photo attachments listed in a JSON-only backup that could not be restored. */
  droppedPhotos: number
}

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

async function deriveImportedEntryId(importerKey: string, sourceEntryId: string): Promise<string> {
  const data = new TextEncoder().encode(`remember-me:import:${importerKey}:${sourceEntryId}`)
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data))
      const bytes = digest.slice(0, 16)
      bytes[6] = (bytes[6] & 0x0f) | 0x40 // UUID version 4 shape
      bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    } catch (err) {
      console.warn('[backup] could not derive a deterministic entry id:', err)
    }
  }
  return globalThis.crypto.randomUUID()
}

async function resolveImportedEntryId(entry: ParsedBackupEntry, ownerId: string | null): Promise<string> {
  // `journal_entries.id` is a global primary key and RLS only allows an account
  // to update its own rows, so an entry from another account can never keep its
  // original id. Entries that belong to the signed-in importer keep their id
  // (merging cleanly with existing rows); everything else gets a deterministic
  // id scoped to the importer so re-importing the same backup still dedupes.
  if (ownerId && entry.sourceUserId === ownerId && isUuidLike(entry.id)) return entry.id
  return deriveImportedEntryId(ownerId ?? 'guest', entry.id)
}

interface ResolvedImportEntry {
  source: ParsedBackupEntry
  targetId: string
}

export async function importParsedBackup(parsed: ParsedBackup): Promise<ImportResult> {
  const initial = useStore.getState()
  const signedIn = !!(initial.isAuthenticated && initial.user && initial.activeScope === initial.user.id)
  const ownerId = signedIn && initial.user ? initial.user.id : null
  const existingIds = new Set(initial.entries.map(e => e.id))
  const resolved: ResolvedImportEntry[] = []
  for (const source of parsed.entries) {
    resolved.push({ source, targetId: await resolveImportedEntryId(source, ownerId) })
  }
  const candidates = resolved.filter(r => !existingIds.has(r.targetId))
  const skippedBefore = resolved.length - candidates.length
  const candidateHasPhotos = candidates.some(r => r.source.attachments.length > 0)

  if (candidateHasPhotos && !ownerId) {
    throw new BackupError('Sign in to import a backup with photos. Nothing was imported.')
  }

  const uploadedByEntry = new Map<string, EntryAttachment[]>()
  const uploadedPaths: string[] = []

  try {
    for (const candidate of candidates) {
      const source = candidate.source
      if (source.attachments.length === 0) continue
      if (!ownerId) {
        throw new BackupError('Sign in to import a backup with photos. Nothing was imported.')
      }
      const live = useStore.getState()
      if (!(live.isAuthenticated && live.user?.id === ownerId && live.activeScope === ownerId)) {
        throw new BackupError('Your account changed during the import. Nothing was imported.')
      }
      if (source.attachments.length > MAX_ATTACHMENTS_PER_ENTRY) {
        throw new BackupError(`Each entry can have up to ${MAX_ATTACHMENTS_PER_ENTRY} photos. Nothing was imported.`)
      }
      const prepared: UploadablePhoto[] = []
      for (const att of source.attachments) {
        const bytes = parsed.media.get(att.id)
        if (!bytes) {
          throw new BackupError('This backup is missing a photo for one of its entries. Nothing was imported.')
        }
        prepared.push(await prepareImportedPhoto(bytes, { id: att.id, name: att.name, createdAt: att.createdAt }))
      }
      const uploaded = await uploadPreparedPhotos(ownerId, candidate.targetId, prepared)
      uploadedByEntry.set(candidate.targetId, uploaded)
      uploadedPaths.push(...uploaded.flatMap(attachmentPathsOf))
    }
  } catch (err) {
    if (uploadedPaths.length > 0) await removeAttachmentPaths(uploadedPaths)
    if (err instanceof BackupError || err instanceof AttachmentError) throw err
    console.warn('[backup] photo import failed:', err)
    throw new BackupError('Could not import the photos in this backup. Nothing was imported.')
  }

  const live = useStore.getState()
  if (ownerId && !(live.isAuthenticated && live.user?.id === ownerId && live.activeScope === ownerId)) {
    if (uploadedPaths.length > 0) await removeAttachmentPaths(uploadedPaths)
    throw new BackupError('Your account changed during the import. Nothing was imported.')
  }

  const liveExisting = new Set(live.entries.map(e => e.id))
  const newEntries: JournalEntry[] = []
  const unusedUploadedPaths: string[] = []
  let skipped = skippedBefore
  let photos = 0
  let droppedPhotos = 0

  for (const candidate of candidates) {
    const c = candidate.source
    const uploaded = uploadedByEntry.get(candidate.targetId) ?? []
    if (liveExisting.has(candidate.targetId)) {
      skipped += 1
      unusedUploadedPaths.push(...uploaded.flatMap(attachmentPathsOf))
      continue
    }
    liveExisting.add(candidate.targetId)
    const attachments = ownerId ? uploaded.filter(a => attachmentBelongsToOwner(a, ownerId)) : []
    if (c.attachments.length === 0 && c.attachmentMetadataCount > 0) {
      droppedPhotos += c.attachmentMetadataCount
    }
    photos += attachments.length
    newEntries.push({
      id: candidate.targetId,
      userId: ownerId ?? 'local',
      subject: c.subject,
      content: c.content,
      mood: c.mood,
      tags: c.tags,
      aiNudge: c.aiNudge,
      timeCapsuleDate: c.timeCapsuleDate,
      timeCapsuleDelivered: c.timeCapsuleDelivered,
      isFavorite: c.isFavorite,
      collectionId: c.collectionId,
      attachments,
      wordCount: c.wordCount,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })
  }

  if (newEntries.length === 0) {
    if (unusedUploadedPaths.length > 0) await removeAttachmentPaths(unusedUploadedPaths)
    return { imported: 0, skipped, photos: 0, droppedPhotos: 0 }
  }

  const importedIds = new Set(newEntries.map(e => e.id))
  useStore.setState(s => {
    const tombstones = { ...s.tombstones }
    for (const id of importedIds) delete tombstones[id]
    return {
      entries: [...newEntries, ...s.entries].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      tombstones,
    }
  })

  if (unusedUploadedPaths.length > 0) await removeAttachmentPaths(unusedUploadedPaths)
  if (ownerId) requestSyncNow('import')
  return { imported: newEntries.length, skipped, photos, droppedPhotos }
}
