import { useCallback, useEffect, useRef } from 'react'
import { useStore } from '@/store/useStore'
import {
  supabase, isSupabaseConfigured,
  fetchEntries, upsertEntry, deleteEntryRemote,
  fetchProfile, fetchCollections, upsertCollection, dbRowToEntry,
} from '@/lib/supabase'
import type { JournalEntry } from '@/types'
import type { RealtimeChannel } from '@supabase/supabase-js'

// Entries whose upload failed while offline (keyed by entry ID)
const pendingUpserts = new Set<string>()
// Entry IDs whose remote delete failed while offline
const pendingDeletes = new Set<string>()
// `id-updatedAt` keys known to be safely synced this session
const syncedThisSession = new Set<string>()

async function pushPendingEntries(userId: string) {
  const { entries } = useStore.getState()
  for (const id of [...pendingUpserts]) {
    const entry = entries.find(e => e.id === id)
    if (!entry) { pendingUpserts.delete(id); continue }
    try {
      await upsertEntry({ ...entry, userId })
      pendingUpserts.delete(id)
      syncedThisSession.add(`${entry.id}-${entry.updatedAt}`)
    } catch { /* still offline */ }
  }
  for (const id of [...pendingDeletes]) {
    try {
      await deleteEntryRemote(id)
      pendingDeletes.delete(id)
    } catch { /* still offline */ }
  }
}

// Track deleted IDs with timestamps, auto-clean after 90 days
const DELETED_KEY = 'rm-deleted-ids'
function getDeletedIds(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DELETED_KEY) ?? '{}') as Record<string, number> | string[]
    if (Array.isArray(raw)) {
      // Migrate legacy array format to timestamped object
      const stamped: Record<string, number> = {}
      const now = Date.now()
      raw.forEach(id => { stamped[id] = now })
      localStorage.setItem(DELETED_KEY, JSON.stringify(stamped))
      return new Set(raw)
    }
    const now = Date.now()
    const ninetyDays = 90 * 24 * 60 * 60 * 1000
    const cleaned: Record<string, number> = {}
    for (const [id, ts] of Object.entries(raw)) {
      if (now - ts < ninetyDays) cleaned[id] = ts
    }
    localStorage.setItem(DELETED_KEY, JSON.stringify(cleaned))
    return new Set(Object.keys(cleaned))
  } catch { return new Set() }
}
function addDeletedId(id: string) {
  try {
    const raw = JSON.parse(localStorage.getItem(DELETED_KEY) ?? '{}') as Record<string, number>
    raw[id] = Date.now()
    localStorage.setItem(DELETED_KEY, JSON.stringify(raw))
  } catch {}
}

async function syncUser(sbUser: { id: string; email?: string; created_at: string; user_metadata?: Record<string, string> }) {
  const { setUser } = useStore.getState()
  console.log('[syncUser] fetching profile...')
  const profile = await fetchProfile(sbUser.id)
  const userId = sbUser.id

  setUser({
    id: userId,
    email: sbUser.email ?? '',
    displayName: profile?.displayName ?? sbUser.user_metadata?.full_name ?? sbUser.email?.split('@')[0] ?? 'User',
    avatarUrl: profile?.avatarUrl ?? sbUser.user_metadata?.avatar_url ?? null,
    streakCount: 0, longestStreak: 0, totalEntries: 0,
    earnedStickers: profile?.earnedStickers ?? [],
    wordCountGoal: profile?.wordCountGoal ?? 0,
    theme: profile?.theme ?? 'vanilla',
    fontSize: 'md',
    createdAt: sbUser.created_at,
    preferences: { lofiMode: 'off', showAiNudges: true, darkMode: false, fontSize: 'md' },
  })

  console.log('[syncUser] fetching entries...')
  const remote = await fetchEntries(userId)
  const allLocal = useStore.getState().entries
  const deletedIds = getDeletedIds()
  const remoteIds = new Set(remote.map(e => e.id))
  console.log(`[syncUser] found ${remote.length} remote entries, ${allLocal.length} local`)

  // Push ALL local entries not on remote — do this directly here, not in the effect
  const notOnRemote = allLocal.filter(e => !remoteIds.has(e.id) && !deletedIds.has(e.id))
  console.log(`[syncUser] pushing ${notOnRemote.length} local-only entries...`)
  for (const e of notOnRemote) {
    try {
      await upsertEntry({ ...e, userId })
      syncedThisSession.add(`${e.id}-${e.updatedAt}`)
    } catch {
      pendingUpserts.add(e.id)
    }
  }
  console.log('[syncUser] local-only pushes complete')

  // Mark all remote entries as already synced so the effect doesn't re-push them
  remote.forEach(e => syncedThisSession.add(`${e.id}-${e.updatedAt}`))

  // Safe merge: local first, remote wins on conflict (newer updatedAt)
  console.log('[syncUser] merging state...')
  useStore.setState(s => {
    const mergedMap = new Map<string, JournalEntry>()
    s.entries.filter(e => !deletedIds.has(e.id)).forEach(e => mergedMap.set(e.id, e))
    remote.filter(e => !deletedIds.has(e.id)).forEach(e => {
      const local = mergedMap.get(e.id)
      if (!local || e.updatedAt >= local.updatedAt) mergedMap.set(e.id, e)
    })
    return {
      entries: [...mergedMap.values()].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      )
    }
  })
  console.log('[syncUser] state merged')

  // Restore earnedStickers
  if (profile?.earnedStickers?.length) {
    useStore.setState(s => ({
      earnedStickers: [...new Set([...s.earnedStickers, ...profile.earnedStickers])]
    }))
  }

  // Restore preferences
  if (profile) {
    const updates: Record<string, unknown> = {}
    if (profile.wordCountGoal !== undefined) updates.wordCountGoal = profile.wordCountGoal
    if ((profile as { darkMode?: boolean }).darkMode !== undefined) {
      updates.darkMode = (profile as { darkMode?: boolean }).darkMode
      document.documentElement.classList.toggle('dark', !!(profile as { darkMode?: boolean }).darkMode)
    }
    if ((profile as { theme?: string }).theme) {
      updates.theme = (profile as { theme?: string }).theme
      import('@/store/useStore').then(({ useStore: s }) => {
        s.getState().setTheme((profile as { theme?: string }).theme as import('@/types').ThemeKey)
      })
    }
    const localName = useStore.getState().displayName
    if (profile.displayName && !localName) updates.displayName = profile.displayName
    if (Object.keys(updates).length) useStore.setState(updates as Parameters<typeof useStore.setState>[0])
  }

  // Restore collections
  console.log('[syncUser] fetching collections...')
  const remoteCollections = await fetchCollections(userId)
  console.log(`[syncUser] found ${remoteCollections.length} remote collections`)
  if (remoteCollections.length > 0) {
    const remoteColIds = new Set(remoteCollections.map(c => c.id))
    const localOnly = useStore.getState().collections.filter(c => !remoteColIds.has(c.id))
    for (const c of localOnly) {
      try { await upsertCollection(userId, c) } catch {}
    }
    useStore.setState(s => {
      return { collections: [...remoteCollections, ...s.collections.filter(c => !remoteColIds.has(c.id))] }
    })
  } else {
    const localCols = useStore.getState().collections
    for (const col of localCols) {
      try { await upsertCollection(userId, col) } catch {}
    }
  }
  useStore.setState({ isSyncReady: true })
  console.log('[syncUser] FINISHED')
}

export function useSupabaseSync() {
  const { setUser, setEntries } = useStore()
  const entries = useStore(s => s.entries)
  const user = useStore(s => s.user)
  const handledRef = useRef(false)
  const realtimeRef = useRef<RealtimeChannel | null>(null)

  useEffect(() => {
    const sb = supabase
    if (!isSupabaseConfigured || !sb) return

    useStore.setState({ isSyncReady: false })

    const startSessionSync = async (sbUser: { id: string; email?: string; created_at: string; user_metadata?: Record<string, string> }) => {
      if (handledRef.current) {
        console.log('[sync] startSessionSync skipped (already handled)')
        return
      }
      handledRef.current = true
      const userId = sbUser.id
      console.log('[sync] startSessionSync running for', userId)

      // Buffer realtime events during initial sync
      type BEvent = { eventType: string; newRow: Record<string, unknown>; oldRow: Record<string, unknown> }
      const buffer: BEvent[] = []
      let syncDone = false

      const applyEvent = (eventType: string, newRow: Record<string, unknown>, oldRow: Record<string, unknown>) => {
        if (eventType === 'INSERT' || eventType === 'UPDATE') {
          const entry = dbRowToEntry(newRow)
          syncedThisSession.add(`${entry.id}-${entry.updatedAt}`)
          useStore.setState(s => {
            const exists = s.entries.find(e => e.id === entry.id)
            if (exists && exists.updatedAt >= entry.updatedAt) return s
            const updated = exists
              ? s.entries.map(e => e.id === entry.id ? entry : e)
              : [entry, ...s.entries]
            return { entries: updated.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()) }
          })
        }
        if (eventType === 'DELETE') {
          const deletedId = oldRow.id as string
          if (deletedId) {
            addDeletedId(deletedId)
            useStore.setState(s => ({ entries: s.entries.filter(e => e.id !== deletedId) }))
          }
        }
      }

      // Start realtime BEFORE fetch
      const channel = sb
        .channel(`entries:${userId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'journal_entries', filter: `user_id=eq.${userId}` },
          (payload) => {
            const { eventType, new: newRow, old: oldRow } = payload
            if (!syncDone) {
              buffer.push({ eventType, newRow: newRow as Record<string, unknown>, oldRow: oldRow as Record<string, unknown> })
            } else {
              applyEvent(eventType, newRow as Record<string, unknown>, oldRow as Record<string, unknown>)
            }
          }
        )
        .subscribe()

      realtimeRef.current = channel

      // Initial sync
      try {
        await syncUser(sbUser)
        console.log('[sync] syncUser completed, isSyncReady =', useStore.getState().isSyncReady)
      } catch (err) {
        console.error('[sync] syncUser FAILED:', err)
        useStore.setState({ isSyncReady: true })
      }
      syncDone = true

      // Apply buffered events
      buffer.forEach(e => applyEvent(e.eventType, e.newRow, e.oldRow))
    }

    const { data: { subscription } } = sb.auth.onAuthStateChange(async (event, session) => {
      console.log('[sync] onAuthStateChange:', event, !!session?.user)
      if (event === 'SIGNED_OUT') {
        setUser(null)
        setEntries([])
        useStore.setState({ isSyncReady: false })
        handledRef.current = false
        syncedThisSession.clear()
        pendingUpserts.clear()
        pendingDeletes.clear()
        if (realtimeRef.current) { sb.removeChannel(realtimeRef.current); realtimeRef.current = null }
        return
      }

      if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN') && session?.user) {
        await startSessionSync(session.user as Parameters<typeof syncUser>[0])
      }
    })

    sb.auth.getSession().then(({ data }) => {
      if (data.session?.user) startSessionSync(data.session.user as Parameters<typeof syncUser>[0])
    })

    return () => {
      subscription.unsubscribe()
      if (realtimeRef.current) sb.removeChannel(realtimeRef.current)
    }
  }, [setUser, setEntries])

  const isSyncReady = useStore(s => s.isSyncReady)

  // Push NEW entries written this session (not already synced by syncUser)
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return
    if (!isSyncReady) {
      console.log('[sync] reactive effect: skipped (isSyncReady=false)')
      return
    }
    if (!user) {
      console.log('[sync] reactive effect: skipped (no user)')
      return
    }
    console.log('[sync] reactive effect: checking', entries.length, 'entries')
    entries.forEach(entry => {
      const key = `${entry.id}-${entry.updatedAt}`
      if (!syncedThisSession.has(key)) {
        syncedThisSession.add(key)
        upsertEntry({ ...entry, userId: user.id }).catch(() => {
          pendingUpserts.add(entry.id)
          syncedThisSession.delete(key) // allow retry
        })
      }
    })
  }, [entries, user, isSyncReady])

  // Push pending when back online
  useEffect(() => {
    if (!isSupabaseConfigured) return
    const handleOnline = async () => {
      const { user: currentUser } = useStore.getState()
      if (!currentUser) return
      if (pendingUpserts.size === 0 && pendingDeletes.size === 0) return
      await pushPendingEntries(currentUser.id)
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [])

  return { isSupabaseConfigured }
}

export function useDeleteEntry() {
  const { deleteEntry, user } = useStore()
  return useCallback(async (id: string) => {
    addDeletedId(id)
    deleteEntry(id)
    pendingUpserts.delete(id)
    if (user && isSupabaseConfigured) {
      try {
        await deleteEntryRemote(id)
      } catch {
        pendingDeletes.add(id)
      }
    }
  }, [deleteEntry, user])
}
