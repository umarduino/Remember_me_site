import { useSyncExternalStore } from 'react'
import { supabase } from './supabase'
import {
  ATTACHMENT_BUCKET,
  attachmentOwnerFromPath,
  attachmentPathsOf,
  isSafeStoragePath,
  normalizeAttachments,
} from './attachmentModel'
import {
  MediaGatewayError,
  gatewayDeletePaths,
  gatewayExists,
  gatewayUploadObject,
  gatewayVerify,
  isR2MediaEnabled,
  mediaProviderLabel,
} from './mediaGateway'

/**
 * Copy-first migration of existing Supabase Storage photos into Cloudflare R2.
 *
 * The migration runs in the browser as the signed-in owner (no service-role
 * key exists in any client). For every attachment path referenced by the
 * account's entries it checks whether the R2 copy already exists; missing
 * objects are downloaded from Supabase Storage, uploaded to R2 through the
 * Worker, and verified by SHA-256 and byte size before being counted. Supabase
 * originals are never deleted here. The process is resumable and idempotent.
 */

export type MediaMigrationPhase = 'disabled' | 'idle' | 'checking' | 'copying' | 'verified' | 'error'

export interface MediaMigrationStatus {
  userId: string | null
  phase: MediaMigrationPhase
  total: number
  copied: number
  alreadyInR2: number
  failed: number
  updatedAt: number
}

function initialStatus(): MediaMigrationStatus {
  return {
    userId: null,
    phase: isR2MediaEnabled() ? 'idle' : 'disabled',
    total: 0,
    copied: 0,
    alreadyInR2: 0,
    failed: 0,
    updatedAt: 0,
  }
}

let status: MediaMigrationStatus = initialStatus()
const listeners = new Set<() => void>()
let runSeq = 0
let activeRun: { userId: string; key: string; promise: Promise<void> } | null = null
let lastVerified: { userId: string; key: string } | null = null
let lastAttemptAt = 0

function emit(): void {
  for (const listener of listeners) listener()
}

function updateStatus(runId: number, patch: Partial<MediaMigrationStatus>): void {
  if (runId !== runSeq) return
  status = { ...status, ...patch, updatedAt: Date.now() }
  emit()
}

export function getMediaMigrationStatus(): MediaMigrationStatus {
  return status
}

export function subscribeMediaMigration(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useMediaMigrationStatus(): MediaMigrationStatus {
  return useSyncExternalStore(subscribeMediaMigration, getMediaMigrationStatus, getMediaMigrationStatus)
}

/** Human-readable provider + progress line for Settings / You screens. */
export function mediaStorageSummary(migration: MediaMigrationStatus, userId?: string | null): string {
  const provider = mediaProviderLabel()
  if (!isR2MediaEnabled()) return provider
  const current = userId == null ? migration : (migration.userId === userId ? migration : null)
  if (!current || current.phase === 'idle' || current.phase === 'disabled') {
    return `${provider} · ready to back up photos`
  }
  const total = current.total
  const done = current.alreadyInR2 + current.copied
  const files = (n: number) => `${n} photo ${n === 1 ? 'file' : 'files'}`
  if (current.phase === 'checking') return `${provider} · checking ${files(total)}…`
  if (current.phase === 'copying') return `${provider} · backing up photos… ${done}/${total}`
  if (current.phase === 'verified') {
    return total === 0
      ? `${provider} · no photos yet`
      : `${provider} · all ${files(total)} backed up (verified)`
  }
  return `${provider} · backup paused (${done}/${total} backed up), retrying soon`
}

/**
 * Target object paths for one account, derived from its live entries. Every
 * attachment (including sealed capsule photos) belongs to the same owner and is
 * copied so backups/restores remain complete for the owner only.
 */
export function migrationPathsForEntries(
  userId: string,
  entries: readonly { attachments?: readonly unknown[] | null }[],
): string[] {
  const paths = new Set<string>()
  for (const entry of entries) {
    for (const attachment of normalizeAttachments(entry.attachments)) {
      for (const path of attachmentPathsOf(attachment)) {
        if (isSafeStoragePath(path) && attachmentOwnerFromPath(path) === userId) paths.add(path)
      }
    }
  }
  return [...paths].sort()
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)
  const view = new Uint8Array(digest)
  let out = ''
  for (let i = 0; i < view.length; i += 1) out += view[i].toString(16).padStart(2, '0')
  return out
}

async function downloadSupabaseSource(path: string): Promise<Uint8Array> {
  if (!supabase) throw new Error('Cloud storage is not configured.')
  const bucket = supabase.storage.from(ATTACHMENT_BUCKET)
  let lastError: unknown = null
  try {
    const { data, error } = await bucket.download(path)
    if (!error && data) return new Uint8Array(await data.arrayBuffer())
    lastError = error ?? new Error('Photo download failed.')
  } catch (err) {
    lastError = err
  }
  try {
    const { data, error } = await bucket.createSignedUrl(path, 60)
    if (!error && data?.signedUrl) {
      const response = await fetch(data.signedUrl)
      if (response.ok) return new Uint8Array(await response.arrayBuffer())
      lastError = new Error(`Photo download failed (${response.status}).`)
    } else if (error) {
      lastError = error
    }
  } catch (err) {
    lastError = err
  }
  throw lastError instanceof Error ? lastError : new Error('Photo download failed.')
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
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
 * Request a background migration pass for the active account. Safe to call
 * after every successful sync: unchanged photo sets that already verified are
 * skipped, concurrent calls share one run, and an account switch stops the old
 * run before its next step.
 */
export function requestMediaMigration(
  userId: string,
  entries: readonly { attachments?: readonly unknown[] | null }[],
  isActive: () => boolean,
): Promise<void> {
  if (!isR2MediaEnabled() || !supabase || !userId) return Promise.resolve()
  if (!isActive()) return Promise.resolve()

  const paths = migrationPathsForEntries(userId, entries)
  const key = paths.join('\n')
  if (activeRun) {
    if (activeRun.userId === userId) {
      if (activeRun.key === key) return activeRun.promise
      // The live photo set changed while a pass was running (for example a new
      // entry was saved mid-pass): queue one follow-up for the newer set.
      return activeRun.promise.then(() => requestMediaMigration(userId, entries, isActive))
    }
    // Different account started while an old run was winding down: invalidate
    // the old run's status writes and start fresh below.
  }
  if (lastVerified && lastVerified.userId === userId && lastVerified.key === key) return Promise.resolve()
  if (status.userId === userId && status.phase === 'error' && Date.now() - lastAttemptAt < 10_000) {
    return activeRun?.userId === userId ? activeRun.promise : Promise.resolve()
  }

  runSeq += 1
  const runId = runSeq
  lastAttemptAt = Date.now()
  const total = paths.length
  updateStatus(runId, {
    userId,
    phase: total === 0 ? 'verified' : 'checking',
    total,
    copied: 0,
    alreadyInR2: 0,
    failed: 0,
  })
  if (total === 0) {
    lastVerified = { userId, key }
    return Promise.resolve()
  }

  const promise = (async () => {
    let existingCount = 0
    let missing: string[] = []
    try {
      const existence = await gatewayExists(userId, paths)
      for (const path of paths) {
        if (existence.get(path) === true) existingCount += 1
        else missing.push(path)
      }
    } catch (err) {
      if (runId === runSeq && isActive()) {
        console.warn('[mediaMigration] could not check R2 backups:', err instanceof Error ? err.message : err)
        updateStatus(runId, { phase: 'error', failed: total })
      }
      return
    }
    if (runId !== runSeq || !isActive()) return

    if (missing.length === 0) {
      updateStatus(runId, { phase: 'verified', alreadyInR2: existingCount, copied: 0, failed: 0 })
      lastVerified = { userId, key }
      return
    }
    updateStatus(runId, { phase: 'copying', alreadyInR2: existingCount, copied: 0, failed: 0 })

    const counts = { copied: 0, failed: 0 }
    const pushProgress = () => {
      if (runId !== runSeq || !isActive()) return
      updateStatus(runId, {
        phase: 'copying',
        alreadyInR2: existingCount,
        copied: counts.copied,
        failed: counts.failed,
      })
    }

    await runPool(missing, 2, async path => {
      if (runId !== runSeq || !isActive()) return
      let bytes: Uint8Array
      try {
        bytes = await downloadSupabaseSource(path)
      } catch (err) {
        console.warn('[mediaMigration] could not download source photo:', err instanceof Error ? err.message : err)
        counts.failed += 1
        pushProgress()
        return
      }
      if (runId !== runSeq || !isActive()) return

      let sha256: string
      try {
        sha256 = await sha256Hex(bytes)
      } catch {
        counts.failed += 1
        pushProgress()
        return
      }

      let uploadSha256: string | undefined
      try {
        const uploaded = await gatewayUploadObject(userId, path, bytes, 'image/jpeg')
        uploadSha256 = uploaded.sha256
      } catch (err) {
        // 409 means another pass/device already copied this immutable path;
        // verify it below instead of treating it as a failure.
        if (!(err instanceof MediaGatewayError && err.status === 409)) {
          console.warn('[mediaMigration] could not upload R2 copy:', err instanceof Error ? err.message : err)
          counts.failed += 1
          pushProgress()
          return
        }
      }
      if (runId !== runSeq || !isActive()) return

      if (uploadSha256 && uploadSha256 !== sha256) {
        console.warn('[mediaMigration] uploaded R2 copy hash did not match source')
        counts.failed += 1
        await gatewayDeletePaths(userId, [path])
        pushProgress()
        return
      }

      try {
        const verified = await gatewayVerify(userId, [{ path, sha256, size: bytes.byteLength }])
        const result = verified.get(path)
        if (result?.exists && result.matches) {
          counts.copied += 1
        } else {
          counts.failed += 1
          // Remove only the bad R2 target copy so a retry re-copies it. The
          // Supabase source object is never touched by migration.
          await gatewayDeletePaths(userId, [path])
        }
      } catch (err) {
        console.warn('[mediaMigration] could not verify R2 copy:', err instanceof Error ? err.message : err)
        counts.failed += 1
        // Do not leave an unverified copy behind; a later pass will re-copy it.
        await gatewayDeletePaths(userId, [path])
      }
      pushProgress()
    })

    if (runId !== runSeq || !isActive()) return
    const failed = counts.failed
    updateStatus(runId, {
      phase: failed > 0 ? 'error' : 'verified',
      alreadyInR2: existingCount,
      copied: counts.copied,
      failed,
    })
    if (failed === 0) lastVerified = { userId, key }
  })()

  activeRun = { userId, key, promise }
  const clearRun = () => {
    if (activeRun && activeRun.promise === promise) activeRun = null
  }
  promise.then(clearRun, clearRun)
  return promise
}

/** Test helper: reset module state between runs. */
export function resetMediaMigrationForTests(): void {
  runSeq += 1
  activeRun = null
  lastVerified = null
  lastAttemptAt = 0
  status = initialStatus()
  emit()
}
