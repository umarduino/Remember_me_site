import { useCallback, useEffect } from 'react'
import { useStore, switchToScope, claimGuestIntoAccount, applyThemeToDocument, flushPendingMediaDeletes, queueOwnedMediaDeletes } from '@/store/useStore'
import {
  supabase, isSupabaseConfigured,
  fetchEntries, upsertEntry, deleteEntryRemote,
  fetchProfile, upsertProfile, fetchCollections, upsertCollection, deleteCollectionRemote,
  savePreferences, saveEarnedStickers, dbRowToEntry,
} from '@/lib/supabase'
import { deleteEntryAttachmentFolder } from '@/lib/attachments'
import { entryAttachmentPaths } from '@/lib/attachmentModel'
import { requestMediaMigration } from '@/lib/mediaMigration'
import { GUEST_SCOPE, pruneTombstones, type PreferencesPatch } from '@/lib/scopeStorage'
import { setSyncTrigger, setSyncSignOutControl, requestSyncNow } from '@/lib/syncEvents'
import { THEMES } from '@/lib/constants'
import type { Collection, JournalEntry, StickerKey, ThemeKey, UserProfile } from '@/types'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'

type SbUser = { id: string; email?: string; created_at?: string; user_metadata?: Record<string, unknown> }

// `id-updatedAt` keys known to be safely synced in this account session.
const syncedKeysRef = { current: new Set<string>() }
// Keys whose direct push just failed. Full sync owns their retries (manual
// "Try sync now" or the scheduled retry) so re-renders from a sync pass cannot
// retrigger the push effect in a tight failure loop.
const failedPushKeysRef = { current: new Set<string>() }
// Direct pushes started by the push effect that have not settled yet. Sign-out
// waits for them (briefly) before revoking the session token.
const pendingPushPromises = new Set<Promise<void>>()

function keyOf(entry: { id: string; updatedAt: string }): string {
  return `${entry.id}-${entry.updatedAt}`
}

// PostgREST returns `timestamptz` values as `2026-12-21T16:12:41.625+00:00`
// while entries written on this device use `...625Z`. Comparing those as raw
// strings treats the same instant as different (`Z` > `+`), which made every
// full sync re-upload every entry last written locally. Compare instants.
function compareUpdatedAt(a: string, b: string): number {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta === tb ? 0 : (ta > tb ? 1 : -1)
  return a === b ? 0 : (a > b ? 1 : -1)
}

function errorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return err instanceof Error ? err.message : String(err)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function resolveTheme(candidate: string | undefined | null, fallback: ThemeKey): ThemeKey {
  return candidate && THEMES.some(t => t.key === candidate) ? (candidate as ThemeKey) : fallback
}

function canSyncNow(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

function profileFromSession(sbUser: SbUser, cached: UserProfile | null): UserProfile {
  const meta = sbUser.user_metadata ?? {}
  const metaName = readString(meta.full_name) ?? readString(meta.name)
  const metaAvatar = readString(meta.avatar_url) ?? readString(meta.picture)
  const email = sbUser.email ?? cached?.email ?? ''
  return {
    id: sbUser.id,
    email,
    displayName: cached?.displayName || metaName || email.split('@')[0] || 'User',
    avatarUrl: cached?.avatarUrl ?? metaAvatar ?? null,
    streakCount: 0,
    longestStreak: 0,
    totalEntries: 0,
    earnedStickers: cached?.earnedStickers ?? [],
    wordCountGoal: cached?.wordCountGoal ?? 0,
    theme: cached?.theme ?? 'vanilla',
    fontSize: 'md',
    darkMode: cached?.darkMode ?? false,
    reminderTime: cached?.reminderTime ?? null,
    createdAt: cached?.createdAt ?? sbUser.created_at ?? new Date().toISOString(),
    preferences: cached?.preferences ?? { lofiMode: 'off', showAiNudges: true, darkMode: false, fontSize: 'md' },
  }
}

function sortEntries(entries: JournalEntry[]): JournalEntry[] {
  return [...entries].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

function foreignEntry(entry: JournalEntry, userId: string): boolean {
  return !!entry.userId && entry.userId !== 'local' && entry.userId !== userId
}

export function useSupabaseSync() {
  const entries = useStore(s => s.entries)
  const user = useStore(s => s.user)
  const isSyncReady = useStore(s => s.isSyncReady)
  const isAuthenticated = useStore(s => s.isAuthenticated)
  const activeScope = useStore(s => s.activeScope)

  useEffect(() => {
    const sb = supabase
    if (!isSupabaseConfigured || !sb) {
      useStore.setState({ authResolved: true, syncStatus: 'idle' })
      return
    }

    let disposed = false
    let generation = 0
    let currentUserId: string | null = null
    let activeSbUser: SbUser | null = null
    let hasResolved = false
    let channel: RealtimeChannel | null = null
    let runningGen: number | null = null
    let syncQueued = false
    let suspended = false
    let activeRun: Promise<void> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const remoteDeletedIds = new Set<string>()

    const alive = (gen: number, userId: string) =>
      !disposed && gen === generation && currentUserId === userId

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    }

    const startRealtime = (gen: number, userId: string) => {
      const channelName = `entries:${userId}:${gen}:${Date.now()}`
      const ch = sb
        .channel(channelName)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'journal_entries', filter: `user_id=eq.${userId}` },
          (payload) => {
            if (disposed || gen !== generation || currentUserId !== userId) return
            const store = useStore.getState()
            if (store.activeScope !== userId || !store.isAuthenticated || store.user?.id !== userId) return
            const { eventType, new: newRow, old: oldRow } = payload
            if (eventType === 'INSERT' || eventType === 'UPDATE') {
              const entry = dbRowToEntry(newRow as Record<string, unknown>)
              if (entry.userId !== userId) return
              if (remoteDeletedIds.has(entry.id)) return
              syncedKeysRef.current.add(keyOf(entry))
              useStore.setState(s => {
                if (s.activeScope !== userId) return s
                if (s.tombstones[entry.id]) return s
                const existing = s.entries.find(e => e.id === entry.id)
                if (existing && compareUpdatedAt(existing.updatedAt, entry.updatedAt) >= 0) return s
                const updated = existing
                  ? s.entries.map(e => e.id === entry.id ? entry : e)
                  : [entry, ...s.entries]
                return { entries: sortEntries(updated) }
              })
            } else if (eventType === 'DELETE') {
              const id = (oldRow as Record<string, unknown>)?.id
              if (typeof id !== 'string') return
              remoteDeletedIds.add(id)
              useStore.setState(s => {
                if (s.activeScope !== userId) return s
                return { entries: s.entries.filter(e => e.id !== id) }
              })
            }
          }
        )
      channel = ch
      ch.subscribe((status) => {
        if (disposed || gen !== generation) return
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('[sync] realtime channel status:', status)
        }
      })
    }

    const haltActiveWork = () => {
      generation += 1
      clearRetry()
      syncQueued = false
      if (channel) {
        const old = channel
        channel = null
        try { void sb.removeChannel(old) } catch {}
      }
      syncedKeysRef.current = new Set()
      failedPushKeysRef.current.clear()
      remoteDeletedIds.clear()
    }

    const stopActiveSync = () => {
      haltActiveWork()
      suspended = false
      currentUserId = null
      activeSbUser = null
    }

    // Pause sync for sign-out: stop the loop and timers, then give any write
    // already on the wire (bounded) a chance to finish before the token is
    // revoked. If sign-out cannot complete, resumeSync restarts the session.
    const suspendSync = async () => {
      if (disposed || !currentUserId) return
      suspended = true
      haltActiveWork()
      const pending: Promise<unknown>[] = [...pendingPushPromises]
      if (activeRun) pending.push(activeRun)
      if (pending.length === 0) return
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 3000) }),
        ])
      } finally {
        if (timer !== null) clearTimeout(timer)
      }
    }

    const resumeSync = () => {
      if (disposed || !suspended) return
      suspended = false
      if (!currentUserId || !activeSbUser) return
      if (useStore.getState().activeScope !== currentUserId) return
      const gen = generation
      startRealtime(gen, currentUserId)
      useStore.setState({ syncStatus: 'syncing', syncError: null })
      void runFullSync(gen, 'signout-cancelled')
    }

    const scheduleRetry = (gen: number, delay: number) => {
      clearRetry()
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (disposed || gen !== generation || !currentUserId || !activeSbUser) return
        if (!canSyncNow()) {
          if (useStore.getState().activeScope === currentUserId) {
            useStore.setState({ syncStatus: 'offline', syncError: null })
          }
          scheduleRetry(gen, 15000)
          return
        }
        void runFullSync(gen, 'retry')
      }, delay)
    }

    const reconcileEntryTombstone = async (
      id: string,
      userId: string,
      gen: number,
      remoteById: Map<string, JournalEntry>,
      noteError: (err: unknown, context: string) => void,
    ) => {
      if (!alive(gen, userId)) return false
      try {
        await deleteEntryRemote(id, userId)
        if (!alive(gen, userId)) return false
        remoteById.delete(id)
        // The row is gone, so its private photo folder can be removed. Any
        // failure here leaves harmless orphans at worst; the entry stays deleted.
        await deleteEntryAttachmentFolder(userId, id)
        return true
      } catch (err) {
        noteError(err, 'deleteEntryRemote')
        return false
      }
    }

    const syncUser = async (gen: number, userId: string, sbUser: SbUser): Promise<{ hadErrors: boolean; error?: string }> => {
      let hadErrors = false
      let firstError: string | undefined
      let entryMutationFailed = false
      // Entry id -> updatedAt confirmed on the server during this sync pass.
      const confirmedEntryVersions = new Map<string, string>()
      const noteError = (err: unknown, context: string) => {
        hadErrors = true
        if (context === 'deleteEntryRemote' || context === 'upsertEntry') entryMutationFailed = true
        if (!firstError) firstError = errorMessage(err)
        console.warn(`[sync] ${context} failed:`, err)
      }

      let state = useStore.getState()
      if (!alive(gen, userId) || state.activeScope !== userId) return { hadErrors }

      // 1. Flush queued profile preferences first.
      const pendingPrefs = { ...state.pendingPreferences }
      if (Object.keys(pendingPrefs).length > 0) {
        try {
          await savePreferences(userId, pendingPrefs)
          if (!alive(gen, userId)) return { hadErrors }
          const current = useStore.getState()
          const remaining = { ...current.pendingPreferences }
          for (const key of Object.keys(pendingPrefs) as (keyof PreferencesPatch)[]) {
            if (remaining[key] === pendingPrefs[key]) delete remaining[key]
          }
          useStore.setState({ pendingPreferences: remaining })
        } catch (err) {
          noteError(err, 'savePreferences')
        }
      }
      if (!alive(gen, userId)) return { hadErrors }

      // 2. Fetch this account's profile, entries, and notebooks.
      const [profileResult, entriesResult, collectionsResult] = await Promise.allSettled([
        fetchProfile(userId),
        fetchEntries(userId),
        fetchCollections(userId),
      ])
      if (!alive(gen, userId)) return { hadErrors }
      if (entriesResult.status === 'rejected') throw entriesResult.reason

      let profile = profileResult.status === 'fulfilled' ? profileResult.value : null
      if (profileResult.status === 'rejected') noteError(profileResult.reason, 'fetchProfile')
      if (collectionsResult.status === 'rejected') noteError(collectionsResult.reason, 'fetchCollections')

      // If the profile trigger didn't create a row, create one safely.
      if (profileResult.status === 'fulfilled' && !profile) {
        try {
          const meta = sbUser.user_metadata ?? {}
          const metaName = readString(meta.full_name) ?? readString(meta.name)
          const metaAvatar = readString(meta.avatar_url) ?? readString(meta.picture)
          const local = useStore.getState()
          await upsertProfile({
            id: userId,
            email: sbUser.email ?? '',
            displayName: metaName ?? sbUser.email?.split('@')[0] ?? 'User',
            avatarUrl: metaAvatar ?? null,
            earnedStickers: local.earnedStickers,
          })
          if (!alive(gen, userId)) return { hadErrors }
          profile = await fetchProfile(userId)
          if (!alive(gen, userId)) return { hadErrors }
        } catch (err) {
          noteError(err, 'createProfile')
        }
      }

      // 3. Process entry deletions made offline or on another device first.
      state = useStore.getState()
      if (!alive(gen, userId) || state.activeScope !== userId) return { hadErrors }
      const tombstones: Record<string, number> = pruneTombstones(state.tombstones)
      const remoteById = new Map<string, JournalEntry>()
      for (const entry of entriesResult.value) {
        if (entry.userId !== userId) continue
        if (remoteDeletedIds.has(entry.id)) continue
        remoteById.set(entry.id, entry)
      }
      const attemptedTombstones = new Set<string>()
      const reconciledTombstones: Record<string, number> = {}
      for (const id of Object.keys(tombstones)) {
        const ts = tombstones[id]
        attemptedTombstones.add(id)
        const ok = await reconcileEntryTombstone(id, userId, gen, remoteById, noteError)
        if (!alive(gen, userId)) return { hadErrors }
        if (ok) {
          reconciledTombstones[id] = ts
          delete tombstones[id]
        }
      }

      // 4. Push local-only and locally-newer entries (strictly owned by this account).
      const localSnapshot = useStore.getState().entries
      for (const entry of localSnapshot) {
        if (!alive(gen, userId)) return { hadErrors }
        if (tombstones[entry.id] || foreignEntry(entry, userId)) continue
        const owned: JournalEntry = entry.userId === userId ? entry : { ...entry, userId }
        const remote = remoteById.get(entry.id)
        if (!remote || compareUpdatedAt(owned.updatedAt, remote.updatedAt) > 0) {
          try {
            await upsertEntry(owned)
            if (!alive(gen, userId)) return { hadErrors }
            syncedKeysRef.current.add(keyOf(owned))
            failedPushKeysRef.current.delete(keyOf(owned))
            confirmedEntryVersions.set(owned.id, owned.updatedAt)
          } catch (err) {
            noteError(err, 'upsertEntry')
          }
        }
      }

      // Pick up any tombstones added while the pushes above were running.
      state = useStore.getState()
      if (!alive(gen, userId) || state.activeScope !== userId) return { hadErrors }
      for (const [id, ts] of Object.entries(state.tombstones)) {
        if (!tombstones[id]) tombstones[id] = ts
        if (!attemptedTombstones.has(id)) {
          attemptedTombstones.add(id)
          const ok = await reconcileEntryTombstone(id, userId, gen, remoteById, noteError)
          if (!alive(gen, userId)) return { hadErrors }
          if (ok) {
            reconciledTombstones[id] = tombstones[id] ?? ts
            delete tombstones[id]
          }
        }
      }

      // 5. Merge entries using the latest local state so edits made during
      //    network awaits are preserved and never overwritten by stale data.
      const liveAfterPush = useStore.getState()
      if (!alive(gen, userId) || liveAfterPush.activeScope !== userId) return { hadErrors }
      const liveTombstones = pruneTombstones({ ...tombstones, ...liveAfterPush.tombstones })
      // Tombstones we just confirmed deleted still sit in the store snapshot
      // above; drop them unless a newer tombstone for the same id appeared.
      for (const [id, ts] of Object.entries(reconciledTombstones)) {
        if (liveTombstones[id] === ts) delete liveTombstones[id]
      }
      const mergedMap = new Map<string, JournalEntry>()
      for (const entry of liveAfterPush.entries) {
        if (liveTombstones[entry.id] || foreignEntry(entry, userId)) continue
        mergedMap.set(entry.id, entry.userId === userId ? entry : { ...entry, userId })
      }
      for (const [id, remote] of remoteById.entries()) {
        if (liveTombstones[id] || remoteDeletedIds.has(id) || remote.userId !== userId) continue
        const local = mergedMap.get(id)
        if (!local || compareUpdatedAt(remote.updatedAt, local.updatedAt) >= 0) {
          mergedMap.set(id, remote)
          syncedKeysRef.current.add(keyOf(remote))
          confirmedEntryVersions.set(remote.id, remote.updatedAt)
        }
      }
      useStore.setState({ entries: sortEntries([...mergedMap.values()]), tombstones: liveTombstones })

      // 5b. Remove photo files that were detached from entries only once this
      //     sync has confirmed every entry push and tombstone delete succeeded,
      //     and the server holds the current version of the entry that detached
      //     them. If anything failed or is still in flight, keep them queued for
      //     the next sync so a remote entry is never left referencing deleted
      //     objects.
      if (!entryMutationFailed && alive(gen, userId)) {
        try {
          await flushPendingMediaDeletes(userId, confirmedEntryVersions)
        } catch (err) {
          console.warn('[sync] media cleanup failed (kept for retry):', err)
        }
      }
      if (!alive(gen, userId)) return { hadErrors }

      // 6. Reconcile notebooks. Remote collection tombstones first, then queue
      //    uploads; pending entries stay local/pending until the server confirms.
      if (collectionsResult.status === 'fulfilled') {
        state = useStore.getState()
        if (!alive(gen, userId) || state.activeScope !== userId) return { hadErrors }
        const initialColTombstones = pruneTombstones(state.collectionTombstones)
        const pendingAtStart = { ...state.pendingCollections }
        const deletedTombstones: Record<string, number> = {}
        const remoteCols = new Map<string, Collection>()
        for (const col of collectionsResult.value) remoteCols.set(col.id, col)

        for (const [id, ts] of Object.entries(initialColTombstones)) {
          try {
            await deleteCollectionRemote(id, userId)
            if (!alive(gen, userId)) return { hadErrors }
            deletedTombstones[id] = ts
            remoteCols.delete(id)
          } catch (err) {
            noteError(err, 'deleteCollectionRemote')
          }
        }

        const uploadedCols = new Set<string>()
        for (const [id, col] of Object.entries(pendingAtStart)) {
          if (initialColTombstones[id]) continue
          try {
            await upsertCollection(userId, col)
            if (!alive(gen, userId)) return { hadErrors }
            uploadedCols.add(id)
            remoteCols.set(id, col)
          } catch (err) {
            noteError(err, 'upsertCollection')
          }
        }
        if (!alive(gen, userId)) return { hadErrors }

        const latest = useStore.getState()
        if (latest.activeScope !== userId) return { hadErrors }
        const nextTombstones = pruneTombstones({ ...initialColTombstones, ...latest.collectionTombstones })
        for (const [id, ts] of Object.entries(deletedTombstones)) {
          if (nextTombstones[id] === ts) delete nextTombstones[id]
        }
        const nextPending = { ...latest.pendingCollections }
        for (const id of uploadedCols) delete nextPending[id]
        for (const id of Object.keys(nextPending)) {
          if (nextTombstones[id]) delete nextPending[id]
        }
        const mergedCols = new Map<string, Collection>()
        for (const col of remoteCols.values()) {
          if (!nextTombstones[col.id]) mergedCols.set(col.id, col)
        }
        for (const [id, col] of Object.entries(nextPending)) {
          if (!nextTombstones[id] && !mergedCols.has(id)) mergedCols.set(id, col)
        }
        useStore.setState({
          collections: [...mergedCols.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
          collectionTombstones: nextTombstones,
          pendingCollections: nextPending,
        })
      }

      // 7. Merge profile, preferences, and stickers without overwriting pending
      //    local edits made before or during this sync.
      state = useStore.getState()
      if (!alive(gen, userId) || state.activeScope !== userId) return { hadErrors }
      if (profile) {
        const unionStickers = [...new Set<StickerKey>([
          ...(state.earnedStickers ?? []),
          ...(profile.earnedStickers ?? []),
        ])]
        const profileStickers = new Set<StickerKey>(profile.earnedStickers ?? [])
        if (unionStickers.some(s => !profileStickers.has(s))) {
          try {
            await saveEarnedStickers(userId, unionStickers)
            if (!alive(gen, userId)) return { hadErrors }
          } catch (err) {
            noteError(err, 'saveEarnedStickers')
          }
        }
        const latest = useStore.getState()
        if (!alive(gen, userId) || latest.activeScope !== userId) return { hadErrors }
        const pendingNow = latest.pendingPreferences
        const baseUser = profileFromSession(sbUser, latest.user)
        const finalStickers = [...new Set<StickerKey>([...(latest.earnedStickers ?? []), ...unionStickers])]
        const nextTheme = pendingNow.theme ?? resolveTheme(profile.theme, latest.theme)
        const nextDark = pendingNow.darkMode ?? profile.darkMode ?? latest.darkMode
        const nextGoal = pendingNow.wordCountGoal ?? profile.wordCountGoal ?? latest.wordCountGoal
        const nextDisplayName = pendingNow.displayName ?? (profile.displayName || latest.displayName || baseUser.displayName)
        const nextReminder = pendingNow.reminderTime !== undefined
          ? pendingNow.reminderTime
          : (profile.reminderTime ?? baseUser.reminderTime ?? null)
        const nextUser: UserProfile = {
          ...baseUser,
          ...profile,
          displayName: nextDisplayName,
          wordCountGoal: nextGoal,
          theme: nextTheme,
          darkMode: nextDark,
          reminderTime: nextReminder,
          earnedStickers: finalStickers,
          preferences: { ...baseUser.preferences, ...(profile.preferences ?? {}), darkMode: nextDark },
        }
        applyThemeToDocument(nextTheme, nextDark)
        useStore.setState({
          user: nextUser,
          isAuthenticated: true,
          earnedStickers: finalStickers,
          wordCountGoal: nextGoal,
          displayName: nextDisplayName,
          theme: nextTheme,
          darkMode: nextDark,
        })
      } else {
        const latest = useStore.getState()
        if (!alive(gen, userId) || latest.activeScope !== userId) return { hadErrors }
        const pendingNow = latest.pendingPreferences
        const baseUser = profileFromSession(sbUser, latest.user)
        const nextTheme = pendingNow.theme ?? latest.theme
        const nextDark = pendingNow.darkMode ?? latest.darkMode
        const nextUser: UserProfile = {
          ...baseUser,
          displayName: pendingNow.displayName ?? (latest.displayName || baseUser.displayName),
          wordCountGoal: pendingNow.wordCountGoal ?? latest.wordCountGoal,
          theme: nextTheme,
          darkMode: nextDark,
          reminderTime: pendingNow.reminderTime !== undefined
            ? pendingNow.reminderTime
            : (latest.user?.reminderTime ?? null),
          earnedStickers: latest.earnedStickers,
        }
        if (!alive(gen, userId)) return { hadErrors }
        applyThemeToDocument(nextTheme, nextDark)
        useStore.setState({
          user: nextUser,
          isAuthenticated: true,
          theme: nextTheme,
          darkMode: nextDark,
        })
      }

      return { hadErrors, error: firstError }
    }

    async function runFullSyncInner(gen: number, reason: string, userId: string, sbUser: SbUser) {
      runningGen = gen
      clearRetry()
      if (useStore.getState().activeScope === userId) {
        useStore.setState({ syncStatus: 'syncing', syncError: null })
      }
      try {
        const result = await syncUser(gen, userId, sbUser)
        if (!alive(gen, userId)) return
        if (result.hadErrors) {
          const offline = !canSyncNow()
          useStore.setState({
            isSyncReady: true,
            syncStatus: offline ? 'offline' : 'error',
            syncError: result.error ?? 'Some changes are saved on this device and will sync shortly.',
          })
          console.warn(`[sync] ${reason}: completed with pending changes for`, userId)
          scheduleRetry(gen, 15000)
        } else {
          useStore.setState({ isSyncReady: true, syncStatus: 'synced', syncError: null })
          console.log(`[sync] ${reason}: synced`, userId)
          // Background copy-first backup of legacy Supabase photos to R2. Safe
          // to call repeatedly: unchanged verified photo sets are skipped.
          void requestMediaMigration(userId, useStore.getState().entries, () =>
            alive(gen, userId)
            && useStore.getState().activeScope === userId
            && useStore.getState().isAuthenticated
            && useStore.getState().user?.id === userId)
        }
      } catch (err) {
        if (!alive(gen, userId)) return
        const message = errorMessage(err)
        const offline = !canSyncNow()
        console.error(`[sync] ${reason}: failed`, err)
        useStore.setState({
          isSyncReady: false,
          syncStatus: offline ? 'offline' : 'error',
          syncError: message,
        })
        scheduleRetry(gen, offline ? 15000 : 5000)
      } finally {
        if (runningGen === gen) runningGen = null
        if (syncQueued && !disposed && !suspended) {
          syncQueued = false
          if (currentUserId && activeSbUser) {
            setTimeout(() => { void runFullSync(generation, 'queued') }, 50)
          }
        }
      }
    }

    function runFullSync(gen: number, reason: string): Promise<void> {
      if (disposed || suspended || gen !== generation) return Promise.resolve()
      const userId = currentUserId
      const sbUser = activeSbUser
      if (!userId || !sbUser) return Promise.resolve()
      if (runningGen === gen) {
        syncQueued = true
        return Promise.resolve()
      }
      const run = runFullSyncInner(gen, reason, userId, sbUser)
      activeRun = run
      const clearActive = () => { if (activeRun === run) activeRun = null }
      run.then(clearActive, clearActive)
      return run
    }

    setSyncTrigger(() => {
      if (disposed || suspended || !currentUserId || !activeSbUser) return
      if (!canSyncNow()) {
        if (useStore.getState().activeScope === currentUserId) {
          useStore.setState({ syncStatus: 'offline', syncError: null })
        }
        return
      }
      void runFullSync(generation, 'requested')
    })
    setSyncSignOutControl({ suspend: suspendSync, resume: resumeSync })

    const applySession = (session: Session | null) => {
      if (disposed) return
      const sbUser = (session?.user ?? null) as unknown as SbUser | null
      const nextUserId = sbUser?.id ?? null
      if (hasResolved && nextUserId === currentUserId) {
        if (sbUser && currentUserId) activeSbUser = sbUser
        return
      }
      const previousUserId = currentUserId
      hasResolved = true

      if (!nextUserId || !sbUser) {
        if (previousUserId !== null) {
          stopActiveSync()
          switchToScope(GUEST_SCOPE)
        }
        currentUserId = null
        activeSbUser = null
        useStore.setState({
          authResolved: true,
          isAuthenticated: false,
          user: null,
          isSyncReady: false,
          syncStatus: 'idle',
          syncError: null,
        })
        return
      }

      stopActiveSync()
      if (previousUserId === null) {
        // Claim guest-authored content only when coming from the signed-out
        // scope, and clear the guest journal so no later account inherits it.
        claimGuestIntoAccount(nextUserId)
      }
      const snapshot = switchToScope(nextUserId)
      const sessionProfile = profileFromSession(sbUser, snapshot.user)
      currentUserId = nextUserId
      activeSbUser = sbUser
      useStore.setState({
        authResolved: true,
        isAuthenticated: true,
        user: sessionProfile,
        isSyncReady: false,
        syncStatus: 'syncing',
        syncError: null,
      })
      const gen = generation
      startRealtime(gen, nextUserId)
      void runFullSync(gen, 'auth')
    }

    const handleAuthEvent = (event: string, session: Session | null) => {
      if (disposed) return
      const userId = session?.user?.id ?? null
      if (hasResolved && userId === currentUserId) {
        if (session?.user && currentUserId) activeSbUser = session.user as unknown as SbUser
        return
      }
      void event
      applySession(session)
    }

    // Never await or call Supabase data APIs inside onAuthStateChange: supabase-js
    // holds its auth lock while notifying subscribers, which deadlocks queries
    // during session restore / OAuth return. Defer to a fresh task instead.
    const deferAuth = (event: string, session: Session | null) => {
      setTimeout(() => {
        if (!disposed) handleAuthEvent(event, session)
      }, 0)
    }

    const handleOnline = () => {
      if (disposed || !currentUserId || !activeSbUser) return
      void runFullSync(generation, 'online')
    }
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return
      if (disposed || !currentUserId || !activeSbUser) return
      if (!canSyncNow()) {
        if (useStore.getState().activeScope === currentUserId) useStore.setState({ syncStatus: 'offline' })
        return
      }
      void runFullSync(generation, 'foreground')
    }

    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', handleVisibility)
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (disposed || !currentUserId || !activeSbUser) return
      if (!canSyncNow()) return
      void runFullSync(generation, 'interval')
    }, 60000)

    const { data: { subscription } } = sb.auth.onAuthStateChange((event, session) => {
      deferAuth(event, session)
    })

    sb.auth.getSession()
      .then(({ data }) => deferAuth('GET_SESSION', data.session))
      .catch(() => deferAuth('GET_SESSION', null))

    return () => {
      disposed = true
      generation += 1
      subscription.unsubscribe()
      setSyncTrigger(null)
      setSyncSignOutControl(null)
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.clearInterval(intervalId)
      if (retryTimer !== null) clearTimeout(retryTimer)
      retryTimer = null
      if (channel) {
        const old = channel
        channel = null
        try { void sb.removeChannel(old) } catch {}
      }
      syncedKeysRef.current = new Set()
      failedPushKeysRef.current.clear()
    }
  }, [])

  // Push newly created/edited entries for the active account.
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return
    if (!isAuthenticated || !user || !isSyncReady) return
    if (activeScope !== user.id) return
    const userId = user.id
    const state = useStore.getState()
    const tombstones = state.tombstones
    const synced = syncedKeysRef.current
    for (const entry of entries) {
      if (tombstones[entry.id]) continue
      if (foreignEntry(entry, userId)) continue
      const key = keyOf(entry)
      if (synced.has(key) || failedPushKeysRef.current.has(key)) continue
      synced.add(key)
      const owned: JournalEntry = entry.userId === userId ? entry : { ...entry, userId }
      const push: Promise<void> = upsertEntry(owned)
        .then(() => {
          failedPushKeysRef.current.delete(key)
          const current = useStore.getState()
          if (current.activeScope !== userId) return
          if (current.tombstones[entry.id] || !current.entries.some(e => e.id === entry.id)) {
            // Entry was deleted while its upload was in flight. Keep a
            // tombstone and reconcile so the late upload cannot resurrect it.
            useStore.setState(s => {
              if (s.activeScope !== userId || s.tombstones[entry.id]) return s
              return { tombstones: { ...s.tombstones, [entry.id]: Date.now() } }
            })
            requestSyncNow('push-compensate')
            return
          }
          if (owned !== entry) {
            useStore.setState(s => {
              if (s.activeScope !== userId) return s
              return {
                entries: s.entries.map(e =>
                  e.id === entry.id && e.updatedAt === entry.updatedAt ? { ...e, userId } : e
                ),
              }
            })
          }
          // A pushed entry can bring photo paths with it (new entries, restored
          // capsules); keep the R2 backup status in step without waiting for
          // the next full sync.
          const stillActive = () => {
            const s = useStore.getState()
            return s.activeScope === userId && s.isAuthenticated && s.user?.id === userId
          }
          if (stillActive()) {
            void requestMediaMigration(userId, useStore.getState().entries, stillActive)
          }
        })
        .catch((err) => {
          synced.delete(key)
          const alreadyFailed = failedPushKeysRef.current.has(key)
          failedPushKeysRef.current.add(key)
          console.warn('[sync] entry push failed:', err)
          const current = useStore.getState()
          if (current.activeScope === userId) {
            useStore.setState({
              syncStatus: canSyncNow() ? 'error' : 'offline',
              syncError: errorMessage(err),
            })
            if (!alreadyFailed) requestSyncNow('push-retry')
          }
        })
      pendingPushPromises.add(push)
      const clearPendingPush = () => { pendingPushPromises.delete(push) }
      push.then(clearPendingPush, clearPendingPush)
    }
  }, [entries, user, isAuthenticated, isSyncReady, activeScope])
}

export function useDeleteEntry() {
  return useCallback(async (id: string) => {
    const state = useStore.getState()
    const userId = state.isAuthenticated && state.user && state.activeScope === state.user.id
      ? state.user.id
      : null
    const deletedEntry = state.entries.find(e => e.id === id)
    const now = Date.now()
    useStore.setState(s => ({
      entries: s.entries.filter(e => e.id !== id),
      tombstones: { ...s.tombstones, [id]: now },
      selectedEntryId: s.selectedEntryId === id ? null : s.selectedEntryId,
      editingEntryId: s.editingEntryId === id ? null : s.editingEntryId,
    }))
    if (!userId || !isSupabaseConfigured || !supabase) return
    // Remember the known photo objects in this account's cleanup queue. They
    // are only removed after the remote row delete is confirmed (immediately
    // below, or by the sync loop's tombstone reconciliation after a failure).
    if (deletedEntry?.attachments?.length) {
      queueOwnedMediaDeletes(userId, entryAttachmentPaths(deletedEntry))
    }
    let remoteDeleted = false
    try {
      await deleteEntryRemote(id, userId)
      remoteDeleted = true
    } catch (err) {
      console.warn('[sync] immediate delete failed (tombstone kept for retry):', err)
    }
    if (remoteDeleted) {
      const current = useStore.getState()
      if (current.activeScope === userId && current.isAuthenticated && current.user?.id === userId) {
        await deleteEntryAttachmentFolder(userId, id)
      }
    }
    // The tombstone is cleared only by a successful full-sync reconciliation,
    // after any earlier in-flight upload for this id has had time to settle.
    requestSyncNow('delete')
  }, [])
}
