import { create } from 'zustand'
import { v4 as uuidv4 } from 'uuid'
import type { EntryAttachment, JournalEntry, UserProfile, MoodKey, StickerKey, Collection, ThemeKey } from '@/types'
import { countWords, calculateStreak, checkNewStickers, getAllEarnedStickers, extractTags } from '@/lib/utils'
import { getAiNudge } from '@/lib/ai'
import { STICKERS, THEMES, THEMES_DARK } from '@/lib/constants'
import { saveEarnedStickers, savePreferences } from '@/lib/supabase'
import { requestSyncNow } from '@/lib/syncEvents'
import {
  AttachmentError,
  clearAttachmentUrlCache,
  removeAttachmentPaths,
  revokePendingPhoto,
  revokePendingPhotos,
  uploadPreparedPhotos,
  type PendingPhoto,
} from '@/lib/attachments'
import {
  MAX_ATTACHMENTS_PER_ENTRY,
  attachmentBelongsToOwner,
  attachmentOwnerFromPath,
  attachmentPathsOf,
} from '@/lib/attachmentModel'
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
  pendingMediaDeletes: string[]

  // Editor
  draftContent: string
  draftSubject: string
  draftMood: MoodKey | null
  draftCollectionId: string | null
  draftTimeCapsuleDate: string | null
  draftPhotos: PendingPhoto[]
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
  editAttachments: EntryAttachment[]
  editRemovedAttachments: EntryAttachment[]
  editNewPhotos: PendingPhoto[]
  isSavingEdit: boolean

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
  addDraftPhotos: (photos: PendingPhoto[]) => void
  removeDraftPhoto: (localId: string) => void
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
  addEditPhotos: (photos: PendingPhoto[]) => void
  removeEditNewPhoto: (localId: string) => void
  removeEditAttachment: (attachmentId: string) => void
  saveEdit: () => Promise<{ ok: boolean; error?: string }>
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
  pendingMediaDeletes: initialSnapshot.pendingMediaDeletes,

  draftContent: '', draftSubject: '', draftMood: null, draftCollectionId: null, draftTimeCapsuleDate: null,
  draftPhotos: [],
  isSaving: false, currentNudge: null, currentTags: [], isAnalyzing: false, isSyncReady: false,
  editingEntryId: null, editContent: '', editSubject: '', editMood: null,
  editAttachments: [], editRemovedAttachments: [], editNewPhotos: [], isSavingEdit: false,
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

  addDraftPhotos: (photos: PendingPhoto[]) => {
    if (photos.length === 0) return
    const current = get().draftPhotos
    const room = Math.max(0, MAX_ATTACHMENTS_PER_ENTRY - current.length)
    const accepted = photos.slice(0, room)
    const rejected = photos.slice(room)
    if (accepted.length > 0) set({ draftPhotos: [...current, ...accepted] })
    if (rejected.length > 0) revokePendingPhotos(rejected)
  },

  removeDraftPhoto: (localId: string) => {
    const current = get().draftPhotos
    const photo = current.find(p => p.localId === localId)
    if (!photo) return
    set({ draftPhotos: current.filter(p => p.localId !== localId) })
    revokePendingPhoto(photo)
  },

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
      const snapshot = get()
      const {
        draftContent, draftSubject, draftMood, draftCollectionId, draftTimeCapsuleDate,
        currentTags, currentNudge, draftPhotos, user, isAuthenticated, activeScope,
      } = snapshot
      if (!draftContent.trim()) return null
      const signedIn = isAuthenticated && !!user && activeScope === user.id
      if (draftPhotos.length > 0) {
        if (!signedIn || !user) throw new AttachmentError('Sign in to add photos to an entry.')
        if (draftPhotos.length > MAX_ATTACHMENTS_PER_ENTRY) {
          throw new AttachmentError(`You can add up to ${MAX_ATTACHMENTS_PER_ENTRY} photos to an entry.`)
        }
      }

      const entryId = uuidv4()
      let attachments: EntryAttachment[] = []
      if (draftPhotos.length > 0) {
        attachments = await uploadPreparedPhotos(user!.id, entryId, draftPhotos)
      }

      // The account may change (or the user may sign out) while photos upload.
      // Never write an entry or photo metadata into a different scope.
      const after = get()
      if (signedIn && (after.activeScope !== user!.id || !after.isAuthenticated || after.user?.id !== user!.id)) {
        if (attachments.length > 0) await removeAttachmentPaths(attachments.flatMap(attachmentPathsOf))
        return null
      }

      const nowIso = new Date().toISOString()
      const newEntry: JournalEntry = {
        id: entryId, userId: signedIn ? user!.id : 'local',
        subject: draftSubject, content: draftContent, mood: draftMood,
        tags: currentTags, aiNudge: currentNudge,
        timeCapsuleDate: draftTimeCapsuleDate, timeCapsuleDelivered: false,
        isFavorite: false, collectionId: draftCollectionId,
        attachments: signedIn ? attachments.filter(a => attachmentBelongsToOwner(a, user!.id)) : [],
        wordCount: countWords(draftContent),
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      const updatedEntries = [newEntry, ...after.entries]
      set({ entries: updatedEntries })

      const streak = calculateStreak(updatedEntries.map(e => e.createdAt))
      const usedMoods = new Set(updatedEntries.map(e => e.mood).filter(Boolean) as MoodKey[])
      const allTags = updatedEntries.flatMap(e => e.tags)
      const latest = get()
      const newlyUnlocked = checkNewStickers(
        updatedEntries.length, streak, usedMoods, allTags,
        new Date().getHours(), newEntry.wordCount,
        latest.earnedStickers, !!draftTimeCapsuleDate
      )
      if (newlyUnlocked.length > 0) {
        const nextStickers = [...new Set([...latest.earnedStickers, ...newlyUnlocked])]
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

  resetDraft: () => {
    const photos = get().draftPhotos
    set({ draftContent: '', draftSubject: '', draftMood: null, draftCollectionId: null, draftTimeCapsuleDate: null, draftPhotos: [], currentNudge: null, currentTags: [], isAnalyzing: false })
    revokePendingPhotos(photos)
  },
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
    const s = get()
    const entry = s.entries.find((e: JournalEntry) => e.id === id)
    if (!entry) return
    const stalePhotos = s.editNewPhotos
    set({
      editingEntryId: id, editContent: entry.content, editSubject: entry.subject ?? '', editMood: entry.mood,
      editAttachments: [...(entry.attachments ?? [])],
      editRemovedAttachments: [],
      editNewPhotos: [],
    })
    if (stalePhotos.length > 0) revokePendingPhotos(stalePhotos)
  },
  cancelEditing: () => {
    const photos = get().editNewPhotos
    set({
      editingEntryId: null, editContent: '', editSubject: '', editMood: null,
      editAttachments: [], editRemovedAttachments: [], editNewPhotos: [],
    })
    if (photos.length > 0) revokePendingPhotos(photos)
  },
  setEditContent: (editContent: string) => set({ editContent }),
  setEditSubject: (editSubject: string) => set({ editSubject }),
  setEditMood: (editMood: MoodKey | null) => set({ editMood }),

  addEditPhotos: (photos: PendingPhoto[]) => {
    if (photos.length === 0) return
    const s = get()
    if (!s.editingEntryId) { revokePendingPhotos(photos); return }
    const room = Math.max(0, MAX_ATTACHMENTS_PER_ENTRY - s.editAttachments.length - s.editNewPhotos.length)
    const accepted = photos.slice(0, room)
    const rejected = photos.slice(room)
    if (accepted.length > 0) set({ editNewPhotos: [...s.editNewPhotos, ...accepted] })
    if (rejected.length > 0) revokePendingPhotos(rejected)
  },

  removeEditNewPhoto: (localId: string) => {
    const s = get()
    const photo = s.editNewPhotos.find(p => p.localId === localId)
    if (!photo) return
    set({ editNewPhotos: s.editNewPhotos.filter(p => p.localId !== localId) })
    revokePendingPhoto(photo)
  },

  removeEditAttachment: (attachmentId: string) => {
    const s = get()
    const target = s.editAttachments.find(a => a.id === attachmentId)
    if (!target) return
    set({
      editAttachments: s.editAttachments.filter(a => a.id !== attachmentId),
      editRemovedAttachments: [...s.editRemovedAttachments, target],
    })
  },

  saveEdit: async () => {
    const s = get()
    const entry = s.entries.find((e: JournalEntry) => e.id === s.editingEntryId)
    if (!entry || !s.editContent.trim() || s.isSavingEdit) return { ok: false }
    const signedIn = s.isAuthenticated && !!s.user && s.activeScope === s.user.id
    const ownerId = signedIn ? s.user!.id : null
    const newPhotos = s.editNewPhotos
    const keptExisting = signedIn
      ? s.editAttachments.filter(a => attachmentBelongsToOwner(a, ownerId!))
      : s.editAttachments
    if (keptExisting.length + newPhotos.length > MAX_ATTACHMENTS_PER_ENTRY) {
      return { ok: false, error: `You can add up to ${MAX_ATTACHMENTS_PER_ENTRY} photos to an entry.` }
    }
    if (newPhotos.length > 0 && (!signedIn || !ownerId)) {
      return { ok: false, error: 'Sign in to add photos to an entry.' }
    }

    const startScope = s.activeScope
    const startUserId = s.user?.id ?? null
    set({ isSavingEdit: true })
    let uploaded: EntryAttachment[] = []
    let committed = false
    try {
      if (newPhotos.length > 0) {
        uploaded = await uploadPreparedPhotos(ownerId!, entry.id, newPhotos)
      }
      const now = get()
      const sameSession = now.editingEntryId === entry.id
        && now.activeScope === startScope
        && (now.user?.id ?? null) === startUserId
        && now.isAuthenticated === s.isAuthenticated
      if (!sameSession) return { ok: false }
      if (!now.editContent.trim()) return { ok: false, error: 'Write something before saving.' }
      // If the entry was deleted while photos were uploading, do not resurrect
      // it; the finally block removes the freshly uploaded objects.
      if (!now.entries.some(e => e.id === entry.id)) return { ok: false }

      const kept = signedIn ? now.editAttachments.filter(a => attachmentBelongsToOwner(a, ownerId!)) : now.editAttachments
      const removed = signedIn ? now.editRemovedAttachments.filter(a => attachmentBelongsToOwner(a, ownerId!)) : now.editRemovedAttachments
      const attachments = [...kept, ...uploaded]

      now.updateEntry(entry.id, {
        subject: now.editSubject, content: now.editContent, mood: now.editMood,
        wordCount: countWords(now.editContent), tags: extractTags(now.editContent),
        attachments,
      })
      committed = true

      const removedPaths = signedIn && ownerId ? removed.flatMap(attachmentPathsOf) : []
      const latest = get()
      set({
        editingEntryId: null, editContent: '', editSubject: '', editMood: null,
        editAttachments: [], editRemovedAttachments: [], editNewPhotos: [],
        ...(removedPaths.length > 0
          ? { pendingMediaDeletes: [...new Set([...latest.pendingMediaDeletes, ...removedPaths])] }
          : {}),
      })
      revokePendingPhotos(newPhotos)
      // A full sync pushes the updated metadata first, then removes the
      // queued photo files, so another device never points at deleted objects.
      if (removedPaths.length > 0) requestSyncNow('edit-media')
      return { ok: true }
    } catch (err) {
      if (err instanceof AttachmentError) return { ok: false, error: err.message }
      console.warn('[attachments] save edit failed:', err)
      return { ok: false, error: 'Could not save your changes. Please try again.' }
    } finally {
      if (!committed && uploaded.length > 0) {
        // Edit was closed, cancelled, or failed after upload: remove new objects.
        await removeAttachmentPaths(uploaded.flatMap(attachmentPathsOf))
      }
      set({ isSavingEdit: false })
    }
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
    pendingMediaDeletes: s.pendingMediaDeletes,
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
    || a.pendingMediaDeletes !== b.pendingMediaDeletes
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
  const previous = useStore.getState()
  clearAttachmentUrlCache()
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
      pendingMediaDeletes: snapshot.pendingMediaDeletes,
      isSyncReady: false,
      syncStatus: 'idle',
      syncError: null,
      // Transient UI/editor state must not leak across accounts.
      draftContent: '',
      draftSubject: '',
      draftMood: null,
      draftCollectionId: null,
      draftTimeCapsuleDate: null,
      draftPhotos: [],
      isSaving: false,
      currentNudge: null,
      currentTags: [],
      isAnalyzing: false,
      editingEntryId: null,
      editContent: '',
      editSubject: '',
      editMood: null,
      editAttachments: [],
      editRemovedAttachments: [],
      editNewPhotos: [],
      isSavingEdit: false,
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
  revokePendingPhotos(previous.draftPhotos)
  revokePendingPhotos(previous.editNewPhotos)
  applyThemeToDocument(snapshot.theme, snapshot.darkMode)
  return snapshot
}

// ─── Photo storage cleanup queue ──────────────────────────────────────────────

/** Queue verified owner-only object paths for deletion after metadata sync. */
export function queueOwnedMediaDeletes(userId: string, paths: readonly string[]): void {
  if (!userId) return
  const clean = [...new Set(paths.filter(path => attachmentOwnerFromPath(path) === userId))]
  if (clean.length === 0) return
  useStore.setState(s => {
    if (s.activeScope !== userId) return s
    return { pendingMediaDeletes: [...new Set([...s.pendingMediaDeletes, ...clean])] }
  })
}

/**
 * Delete queued photo objects for this account. Call only after the matching
 * entry metadata has synced (or its remote row was confirmed deleted), so a
 * remote entry can never be left pointing at deleted files. Any path still
 * referenced by a live entry is kept (and dropped from the queue).
 *
 * `confirmedVersions` maps entry id -> updatedAt that this sync pass confirmed
 * on the server (pushed or merged). A queued file is removed only when the
 * entry's current live version matches what the server has, or the entry is
 * gone with its row deletion already reconciled. This protects against an edit
 * that lands while a sync pass is in flight.
 */
export async function flushPendingMediaDeletes(
  userId: string,
  confirmedVersions: ReadonlyMap<string, string>,
): Promise<void> {
  if (!userId) return
  const state = useStore.getState()
  if (!state.isAuthenticated || !state.user || state.user.id !== userId || state.activeScope !== userId) return
  const queue = state.pendingMediaDeletes.filter(path => attachmentOwnerFromPath(path) === userId)
  if (queue.length === 0) return

  const referenced = new Set<string>()
  const liveById = new Map<string, JournalEntry>()
  for (const entry of state.entries) {
    liveById.set(entry.id, entry)
    for (const attachment of entry.attachments ?? []) {
      referenced.add(attachment.path)
      referenced.add(attachment.thumbPath)
    }
  }
  // Paths are `<owner>/<entry>/<file>`. Keep files while the entry's row delete
  // is still pending, or while the server has not confirmed the live version
  // that detached them.
  const tombstonedEntryIds = new Set(Object.keys(state.tombstones))
  const stillReferenced: string[] = []
  const toDelete: string[] = []
  for (const path of queue) {
    if (referenced.has(path)) {
      stillReferenced.push(path)
      continue
    }
    const entryId = path.split('/')[1] ?? ''
    if (tombstonedEntryIds.has(entryId)) continue
    const live = liveById.get(entryId)
    if (live && confirmedVersions.get(entryId) !== live.updatedAt) continue
    toDelete.push(path)
  }

  const dropQueued = new Set(stillReferenced)
  if (dropQueued.size > 0) {
    useStore.setState(s => s.activeScope === userId
      ? { pendingMediaDeletes: s.pendingMediaDeletes.filter(path => !dropQueued.has(path)) }
      : s)
  }
  if (toDelete.length === 0) return

  const failed = new Set(await removeAttachmentPaths(toDelete))
  const removed = new Set(toDelete.filter(path => !failed.has(path)))
  if (removed.size === 0) return
  useStore.setState(s => s.activeScope === userId
    ? { pendingMediaDeletes: s.pendingMediaDeletes.filter(path => !removed.has(path)) }
    : s)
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
