import { create } from 'zustand'
import { v4 as uuidv4 } from 'uuid'
import type { JournalEntry, UserProfile, MoodKey, StickerKey, Collection, ThemeKey } from '@/types'
import { countWords, calculateStreak, checkNewStickers, getAllEarnedStickers, extractTags } from '@/lib/utils'
import { getAiNudge } from '@/lib/ai'
import { STICKERS, THEMES, THEMES_DARK } from '@/lib/constants'
import { saveEarnedStickers, savePreferences } from '@/lib/supabase'
import { requestSyncNow } from '@/lib/syncEvents'
import {
  GUEST_SCOPE,
  type PreferencesPatch,
  type ScopeSnapshot,
  loadScope,
  saveScope,
  migrateLegacyStorage,
  transferGuestScope,
} from '@/lib/scopeStorage'

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error'

interface AppState {
  // Account / local scope
  activeScope: string
  authResolved: boolean
  syncStatus: SyncStatus
  syncError: string | null

  user: UserProfile | null
  isAuthenticated: boolean
  entries: JournalEntry[]
  collections: Collection[]
  isLoadingEntries: boolean
  earnedStickers: StickerKey[]
  wordCountGoal: number
  theme: ThemeKey
  pinnedEntryId: string | null
  displayName: string

  // Persisted sync metadata, isolated per account scope
  tombstones: Record<string, number>
  collectionTombstones: Record<string, number>
  pendingCollections: Record<string, Collection>
  pendingPreferences: PreferencesPatch

  // Editor
  draftContent: string
  draftSubject: string
  draftMood: MoodKey | null
  draftCollectionId: string | null
  draftTimeCapsuleDate: string | null
  isSaving: boolean
  currentNudge: string | null
  currentTags: string[]
  isAnalyzing: boolean
  isSyncReady: boolean

  // Edit mode
  editingEntryId: string | null
  editContent: string
  editSubject: string
  editMood: MoodKey | null

  // Garden
  selectedGardenMonth: { year: number; month: number }

  // UI
  activeTab: 'write' | 'garden' | 'entries' | 'settings'
  searchQuery: string
  newStickerUnlocked: StickerKey | null
  darkMode: boolean
  selectedEntryId: string | null
  activeCollection: string | null
  showFavoritesOnly: boolean
  dateFilter: 'all' | '7d' | '30d' | '90d' | 'custom'
  dateFilterFrom: string | null
  dateFilterTo: string | null

  // Actions
  setUser: (u: UserProfile | null) => void
  setEntries: (e: JournalEntry[]) => void
  addEntry: (e: JournalEntry) => void
  updateEntry: (id: string, patch: Partial<JournalEntry>) => void
  deleteEntry: (id: string) => void
  toggleFavorite: (id: string) => void
  setDraftContent: (c: string) => void
  setDraftSubject: (s: string) => void
  setDraftMood: (m: MoodKey | null) => void
  setDraftCollection: (id: string | null) => void
  setDraftTimeCapsuleDate: (d: string | null) => void
  analyzeContent: (content: string, mood: MoodKey | null) => Promise<void>
  saveEntry: () => Promise<JournalEntry | null>
  resetDraft: () => void
  setGardenMonth: (y: number, m: number) => void
  setActiveTab: (t: AppState['activeTab']) => void
  setSearchQuery: (q: string) => void
  clearNewSticker: () => void
  toggleDarkMode: () => void
  setTheme: (t: ThemeKey) => void
  setWordCountGoal: (n: number) => void
  setDisplayName: (n: string) => void
  setReminderPreference: (t: string | null) => void
  setSelectedEntry: (id: string | null) => void
  startEditing: (id: string) => void
  cancelEditing: () => void
  setEditContent: (c: string) => void
  setEditSubject: (s: string) => void
  setEditMood: (m: MoodKey | null) => void
  saveEdit: () => void
  addCollection: (name: string, emoji: string) => void
  deleteCollection: (id: string) => void
  setActiveCollection: (id: string | null) => void
  setShowFavoritesOnly: (v: boolean) => void
  setDateFilter: (f: AppState['dateFilter']) => void
  setDateFilterFrom: (d: string | null) => void
  setDateFilterTo: (d: string | null) => void

  // Derived
  getFilteredEntries: () => JournalEntry[]
  getStreakCount: () => number
  getDisplayStickers: () => StickerKey[]
  getOnThisDay: () => JournalEntry | null
  getWeeklyRecap: () => { totalWords: number; topMood: MoodKey | null; streak: number; entryCount: number } | null
}

export function applyThemeToDocument(theme: ThemeKey, dark: boolean) {
  const t = THEMES.find(x => x.key === theme) ?? THEMES[0]
  const d = dark ? (THEMES_DARK[theme] ?? {}) : {}
  const root = document.documentElement
  root.style.setProperty('--vanilla',    d.vanilla    ?? t.vanilla)
  root.style.setProperty('--cream',      d.cream      ?? t.cream)
  root.style.setProperty('--sage',       d.sage       ?? t.sage)
  root.style.setProperty('--sage-light', d.sageLight  ?? t.sageLight)
  root.style.setProperty('--rose',       d.rose       ?? t.rose)
  root.classList.toggle('dark', dark)
}

function sortedEntries(entries: JournalEntry[]): JournalEntry[] {
  return [...entries].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

migrateLegacyStorage()
const initialSnapshot = loadScope(GUEST_SCOPE)

export const useStore = create<AppState>()((set, get) => ({
  activeScope: GUEST_SCOPE,
  authResolved: false,
  syncStatus: 'idle',
  syncError: null,

  // Auth state is never restored from localStorage: only a verified Supabase
  // session can mark the user as signed in.
  user: null,
  isAuthenticated: false,
  entries: initialSnapshot.entries,
  collections: initialSnapshot.collections,
  isLoadingEntries: false,
  earnedStickers: initialSnapshot.earnedStickers,
  wordCountGoal: initialSnapshot.wordCountGoal,
  theme: initialSnapshot.theme,
  pinnedEntryId: null,
  displayName: initialSnapshot.displayName,
  tombstones: initialSnapshot.tombstones,
  collectionTombstones: initialSnapshot.collectionTombstones,
  pendingCollections: initialSnapshot.pendingCollections,
  pendingPreferences: initialSnapshot.pendingPreferences,

  draftContent: '', draftSubject: '', draftMood: null, draftCollectionId: null, draftTimeCapsuleDate: null,
  isSaving: false, currentNudge: null, currentTags: [], isAnalyzing: false, isSyncReady: false,
  editingEntryId: null, editContent: '', editSubject: '', editMood: null,
  selectedGardenMonth: { year: new Date().getFullYear(), month: new Date().getMonth() },
  activeTab: 'write', searchQuery: '',
  newStickerUnlocked: null, darkMode: initialSnapshot.darkMode, selectedEntryId: null,
  activeCollection: null, showFavoritesOnly: false,
  dateFilter: 'all', dateFilterFrom: null, dateFilterTo: null,

  setUser: (user: UserProfile | null) => set({ user, isAuthenticated: !!user }),
  setEntries: (entries: JournalEntry[]) => set({ entries }),
  addEntry: (entry: JournalEntry) => set((s: AppState) => ({ entries: [entry, ...s.entries] })),
  updateEntry: (id: string, patch: Partial<JournalEntry>) => set((s: AppState) => ({
    entries: s.entries.map((e: JournalEntry) => e.id === id ? { ...e, ...patch, updatedAt: new Date().toISOString() } : e)
  })),
  deleteEntry: (id: string) => set((s: AppState) => ({
    entries: s.entries.filter((e: JournalEntry) => e.id !== id),
    tombstones: { ...s.tombstones, [id]: Date.now() },
    selectedEntryId: s.selectedEntryId === id ? null : s.selectedEntryId,
    editingEntryId: s.editingEntryId === id ? null : s.editingEntryId,
  })),
  toggleFavorite: (id: string) => set((s: AppState) => ({
    entries: s.entries.map((e: JournalEntry) =>
      e.id === id ? { ...e, isFavorite: !e.isFavorite, updatedAt: new Date().toISOString() } : e
    )
  })),

  setDraftContent: (draftContent: string) => set({ draftContent }),
  setDraftSubject: (draftSubject: string) => set({ draftSubject }),
  setDraftMood: (draftMood: MoodKey | null) => set({ draftMood }),
  setDraftCollection: (draftCollectionId: string | null) => set({ draftCollectionId }),
  setDraftTimeCapsuleDate: (draftTimeCapsuleDate: string | null) => set({ draftTimeCapsuleDate }),

  analyzeContent: async (content: string, mood: MoodKey | null) => {
    if (content.length < 20) { set({ currentNudge: null, currentTags: [] }); return }
    set({ isAnalyzing: true })
    try {
      const { nudge, tags } = await getAiNudge(content, mood)
      set({ currentNudge: nudge, currentTags: tags, isAnalyzing: false })
    } catch {
      set({ currentTags: extractTags(content), isAnalyzing: false })
    }
  },

  saveEntry: async () => {
    set({ isSaving: true })
    try {
      const { draftContent, draftSubject, draftMood, draftCollectionId, draftTimeCapsuleDate, currentTags, currentNudge, entries, earnedStickers, user, isAuthenticated, activeScope } = get()
      if (!draftContent.trim()) return null
      const signedIn = isAuthenticated && !!user && activeScope === user.id
      const newEntry: JournalEntry = {
        id: uuidv4(), userId: signedIn ? user!.id : 'local',
        subject: draftSubject, content: draftContent, mood: draftMood,
        tags: currentTags, aiNudge: currentNudge,
        timeCapsuleDate: draftTimeCapsuleDate, timeCapsuleDelivered: false,
        isFavorite: false, collectionId: draftCollectionId,
        wordCount: countWords(draftContent),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      const updatedEntries = [newEntry, ...entries]
      set({ entries: updatedEntries })

      const streak = calculateStreak(updatedEntries.map(e => e.createdAt))
      const usedMoods = new Set(updatedEntries.map(e => e.mood).filter(Boolean) as MoodKey[])
      const allTags = updatedEntries.flatMap(e => e.tags)
      const newlyUnlocked = checkNewStickers(
        updatedEntries.length, streak, usedMoods, allTags,
        new Date().getHours(), newEntry.wordCount,
        earnedStickers, !!draftTimeCapsuleDate
      )
      if (newlyUnlocked.length > 0) {
        const nextStickers = [...new Set([...earnedStickers, ...newlyUnlocked])]
        set({
          earnedStickers: nextStickers,
          newStickerUnlocked: newlyUnlocked[0],
        })
        // Persist stickers to Supabase so they survive cross-device login
        if (signedIn) {
          saveStickersRemote(user!.id, nextStickers)
        }
      }
      return newEntry
    } finally { set({ isSaving: false }) }
  },

  resetDraft: () => set({ draftContent: '', draftSubject: '', draftMood: null, draftCollectionId: null, draftTimeCapsuleDate: null, currentNudge: null, currentTags: [], isAnalyzing: false }),
  setGardenMonth: (year: number, month: number) => set({ selectedGardenMonth: { year, month } }),
  setActiveTab: (activeTab: AppState['activeTab']) => set({ activeTab }),
  setSearchQuery: (searchQuery: string) => set({ searchQuery }),
  clearNewSticker: () => set({ newStickerUnlocked: null }),
  setSelectedEntry: (selectedEntryId: string | null) => set({ selectedEntryId }),
  setShowFavoritesOnly: (showFavoritesOnly: boolean) => set({ showFavoritesOnly }),
  setActiveCollection: (activeCollection: string | null) => set({ activeCollection }),
  setDateFilter: (dateFilter) => set({ dateFilter }),
  setDateFilterFrom: (dateFilterFrom) => set({ dateFilterFrom }),
  setDateFilterTo: (dateFilterTo) => set({ dateFilterTo }),

  toggleDarkMode: () => {
    const next = !get().darkMode
    set((s: AppState) => ({
      darkMode: next,
      pendingPreferences: { ...s.pendingPreferences, darkMode: next },
    }))
    applyThemeToDocument(get().theme, next)
    queuePreferencesSave({ darkMode: next })
  },

  setTheme: (theme: ThemeKey) => {
    set((s: AppState) => ({
      theme,
      pendingPreferences: { ...s.pendingPreferences, theme },
    }))
    applyThemeToDocument(theme, get().darkMode)
    queuePreferencesSave({ theme })
  },

  setWordCountGoal: (wordCountGoal: number) => {
    set((s: AppState) => ({
      wordCountGoal,
      pendingPreferences: { ...s.pendingPreferences, wordCountGoal },
    }))
    queuePreferencesSave({ wordCountGoal })
  },

  setDisplayName: (displayName: string) => {
    set((s: AppState) => ({
      displayName,
      user: s.user ? { ...s.user, displayName } : s.user,
      pendingPreferences: { ...s.pendingPreferences, displayName },
    }))
    queuePreferencesSave({ displayName })
  },

  setReminderPreference: (reminderTime: string | null) => {
    set((s: AppState) => ({
      user: s.user ? { ...s.user, reminderTime } : s.user,
      pendingPreferences: { ...s.pendingPreferences, reminderTime },
    }))
    queuePreferencesSave({ reminderTime })
  },

  startEditing: (id: string) => {
    const entry = get().entries.find((e: JournalEntry) => e.id === id)
    if (!entry) return
    set({ editingEntryId: id, editContent: entry.content, editSubject: entry.subject ?? '', editMood: entry.mood })
  },
  cancelEditing: () => set({ editingEntryId: null, editContent: '', editSubject: '', editMood: null }),
  setEditContent: (editContent: string) => set({ editContent }),
  setEditSubject: (editSubject: string) => set({ editSubject }),
  setEditMood: (editMood: MoodKey | null) => set({ editMood }),
  saveEdit: () => {
    const { editingEntryId, editContent, editSubject, editMood } = get()
    if (!editingEntryId || !editContent.trim()) return
    get().updateEntry(editingEntryId, {
      subject: editSubject, content: editContent, mood: editMood,
      wordCount: countWords(editContent), tags: extractTags(editContent),
    })
    set({ editingEntryId: null, editContent: '', editSubject: '', editMood: null })
  },

  addCollection: (name: string, emoji: string) => {
    const newCol: Collection = { id: uuidv4(), name, emoji, color: '#8AB49A', createdAt: new Date().toISOString() }
    const { collections, earnedStickers, user, isAuthenticated, activeScope } = get()
    const updated = [...collections, newCol]
    const unlockCollector = updated.length >= 3 && !earnedStickers.includes('collector')
    const nextStickers = unlockCollector ? ([...earnedStickers, 'collector'] as StickerKey[]) : earnedStickers
    const signedIn = isAuthenticated && !!user && activeScope === user.id

    set((s: AppState) => ({
      collections: updated,
      pendingCollections: { ...s.pendingCollections, [newCol.id]: newCol },
      ...(unlockCollector ? { earnedStickers: nextStickers, newStickerUnlocked: 'collector' as StickerKey } : {}),
    }))

    if (!signedIn) return
    const userId = user!.id
    if (unlockCollector) saveStickersRemote(userId, nextStickers)
    // The pending queue is only cleared by a successful full sync after the
    // remote upsert; this keeps quick create→delete sequences ordered.
    requestSyncNow('collection-add')
  },

  deleteCollection: (id: string) => {
    const { user, isAuthenticated, activeScope } = get()
    const signedIn = isAuthenticated && !!user && activeScope === user.id
    const userId = signedIn ? user!.id : null
    const nowIso = new Date().toISOString()

    set((s: AppState) => {
      const pending = { ...s.pendingCollections }
      delete pending[id]
      return {
        collections: s.collections.filter((c: Collection) => c.id !== id),
        entries: s.entries.map((e: JournalEntry) => e.collectionId === id ? { ...e, collectionId: null, updatedAt: nowIso } : e),
        activeCollection: s.activeCollection === id ? null : s.activeCollection,
        collectionTombstones: { ...s.collectionTombstones, [id]: Date.now() },
        pendingCollections: pending,
      }
    })

    if (!userId) return
    // Tombstone stays until sync confirms the remote delete, so a late upload
    // for the same collection cannot leave an orphan behind.
    requestSyncNow('collection-delete')
  },

  getFilteredEntries: () => {
    const { entries, searchQuery, activeCollection, showFavoritesOnly, dateFilter, dateFilterFrom, dateFilterTo } = get()
    let result: JournalEntry[] = entries

    // Date filter
    if (dateFilter !== 'all') {
      const now = new Date()
      let from: Date | null = null
      if (dateFilter === '7d')  { from = new Date(); from.setDate(now.getDate() - 7) }
      if (dateFilter === '30d') { from = new Date(); from.setDate(now.getDate() - 30) }
      if (dateFilter === '90d') { from = new Date(); from.setDate(now.getDate() - 90) }
      if (dateFilter === 'custom') {
        if (dateFilterFrom) from = new Date(dateFilterFrom)
        const to = dateFilterTo ? new Date(dateFilterTo) : null
        if (to) to.setHours(23, 59, 59)
        result = result.filter((e: JournalEntry) => {
          const d = new Date(e.createdAt)
          return (!from || d >= from) && (!to || d <= to)
        })
      } else if (from) {
        result = result.filter((e: JournalEntry) => new Date(e.createdAt) >= from!)
      }
    }
    if (showFavoritesOnly) result = result.filter((e: JournalEntry) => e.isFavorite)
    if (activeCollection) result = result.filter((e: JournalEntry) => e.collectionId === activeCollection)
    if (!searchQuery.trim()) return result
    const q = searchQuery.toLowerCase()
    return result.filter((e: JournalEntry) =>
      e.content.toLowerCase().includes(q) ||
      e.subject?.toLowerCase().includes(q) ||
      e.tags.some((t: string) => t.toLowerCase().includes(q))
    )
  },

  getStreakCount: () => calculateStreak(get().entries.map((e: JournalEntry) => e.createdAt)),

  getDisplayStickers: () => {
    const { entries, earnedStickers } = get()
    const streak = calculateStreak(entries.map((e: JournalEntry) => e.createdAt))
    const usedMoods = new Set(entries.map((e: JournalEntry) => e.mood).filter(Boolean) as MoodKey[])
    const allTags = entries.flatMap((e: JournalEntry) => e.tags)
    return getAllEarnedStickers(entries.length, streak, usedMoods, allTags, earnedStickers)
  },

  getOnThisDay: () => {
    const { entries } = get()
    const today = new Date()
    const thisMonth = today.getMonth(), thisDay = today.getDate()
    return entries.find((e: JournalEntry) => {
      const d = new Date(e.createdAt)
      return d.getMonth() === thisMonth && d.getDate() === thisDay &&
        d.getFullYear() < today.getFullYear()
    }) ?? null
  },

  getWeeklyRecap: () => {
    const { entries } = get()
    const oneWeekAgo = new Date(); oneWeekAgo.setDate(oneWeekAgo.getDate() - 7)
    const weekEntries = entries.filter((e: JournalEntry) => new Date(e.createdAt) >= oneWeekAgo)
    if (weekEntries.length === 0) return null
    const totalWords = weekEntries.reduce((a: number, e: JournalEntry) => a + e.wordCount, 0)
    const moodCounts = weekEntries.reduce((acc: Record<string, number>, e: JournalEntry) => {
      if (e.mood) acc[e.mood] = (acc[e.mood] ?? 0) + 1
      return acc
    }, {} as Record<string, number>)
    const sorted = Object.entries(moodCounts).sort((a, b) => (b[1] as number) - (a[1] as number))
    const topMood = (sorted[0]?.[0] ?? null) as MoodKey | null
    return { totalWords, topMood, streak: calculateStreak(entries.map((e: JournalEntry) => e.createdAt)), entryCount: weekEntries.length }
  },
}))

// ─── Per-account persistence ──────────────────────────────────────────────────
let currentPersistScope = GUEST_SCOPE
let switchingScope = false

function saveStickersRemote(userId: string, stickers: StickerKey[]) {
  saveEarnedStickers(userId, stickers).catch((err) => {
    console.warn('[sync] sticker save failed (will union on next sync):', err)
    requestSyncNow('stickers')
  })
}

function queuePreferencesSave(patch: PreferencesPatch) {
  const state = useStore.getState()
  if (!state.isAuthenticated || !state.user || state.activeScope !== state.user.id) return
  const userId = state.user.id
  const scope = state.activeScope
  savePreferences(userId, patch).then(() => {
    const current = useStore.getState()
    if (current.activeScope !== scope) return
    const pending = { ...current.pendingPreferences }
    for (const key of Object.keys(patch) as (keyof PreferencesPatch)[]) {
      if (pending[key] === patch[key]) delete pending[key]
    }
    useStore.setState({ pendingPreferences: pending })
  }).catch((err) => {
    // Kept in pendingPreferences for the sync loop to retry.
    console.warn('[sync] preference save failed (queued for retry):', err)
    requestSyncNow('preferences')
  })
}

function snapshotFromState(s: AppState): ScopeSnapshot {
  return {
    entries: s.entries,
    collections: s.collections,
    earnedStickers: s.earnedStickers,
    wordCountGoal: s.wordCountGoal,
    displayName: s.displayName,
    theme: s.theme,
    darkMode: s.darkMode,
    user: s.user,
    tombstones: s.tombstones,
    collectionTombstones: s.collectionTombstones,
    pendingCollections: s.pendingCollections,
    pendingPreferences: s.pendingPreferences,
  }
}

function persistedStateChanged(a: AppState, b: AppState): boolean {
  return a.entries !== b.entries
    || a.collections !== b.collections
    || a.earnedStickers !== b.earnedStickers
    || a.wordCountGoal !== b.wordCountGoal
    || a.displayName !== b.displayName
    || a.theme !== b.theme
    || a.darkMode !== b.darkMode
    || a.user !== b.user
    || a.tombstones !== b.tombstones
    || a.collectionTombstones !== b.collectionTombstones
    || a.pendingCollections !== b.pendingCollections
    || a.pendingPreferences !== b.pendingPreferences
}

applyThemeToDocument(initialSnapshot.theme, initialSnapshot.darkMode)

useStore.subscribe((state, prev) => {
  if (switchingScope) return
  if (!persistedStateChanged(state, prev)) return
  saveScope(currentPersistScope, snapshotFromState(state))
})

/**
 * Replace the in-memory journal with the given scope's isolated snapshot.
 * Persistence is paused during the swap so one account's state can never be
 * written into another account's storage key.
 */
export function switchToScope(scope: string): ScopeSnapshot {
  const snapshot = loadScope(scope)
  switchingScope = true
  try {
    useStore.setState({
      activeScope: scope,
      entries: snapshot.entries,
      collections: snapshot.collections,
      earnedStickers: snapshot.earnedStickers,
      wordCountGoal: snapshot.wordCountGoal,
      displayName: snapshot.displayName,
      theme: snapshot.theme,
      darkMode: snapshot.darkMode,
      user: scope === GUEST_SCOPE ? null : snapshot.user,
      isAuthenticated: false,
      tombstones: snapshot.tombstones,
      collectionTombstones: snapshot.collectionTombstones,
      pendingCollections: snapshot.pendingCollections,
      pendingPreferences: snapshot.pendingPreferences,
      isSyncReady: false,
      syncStatus: 'idle',
      syncError: null,
      // Transient UI/editor state must not leak across accounts.
      draftContent: '',
      draftSubject: '',
      draftMood: null,
      draftCollectionId: null,
      draftTimeCapsuleDate: null,
      isSaving: false,
      currentNudge: null,
      currentTags: [],
      isAnalyzing: false,
      editingEntryId: null,
      editContent: '',
      editSubject: '',
      editMood: null,
      selectedEntryId: null,
      newStickerUnlocked: null,
      searchQuery: '',
      activeCollection: null,
      showFavoritesOnly: false,
      dateFilter: 'all',
      dateFilterFrom: null,
      dateFilterTo: null,
      selectedGardenMonth: { year: new Date().getFullYear(), month: new Date().getMonth() },
    })
  } finally {
    currentPersistScope = scope
    switchingScope = false
  }
  applyThemeToDocument(snapshot.theme, snapshot.darkMode)
  return snapshot
}

/** Move guest-authored notebook/entries into the just-signed-in account. */
export function claimGuestIntoAccount(accountId: string): boolean {
  const moved = transferGuestScope(accountId)
  // If guest content moved while guest was the active scope, the in-memory
  // guest state will be replaced by switchToScope(accountId) right after this.
  return moved
}

export { sortedEntries }
export const getStickerMeta = (key: StickerKey) =>
  STICKERS.find(s => s.key === key) ?? STICKERS[0]
