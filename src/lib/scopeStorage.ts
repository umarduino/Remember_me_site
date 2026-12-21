import type { Collection, JournalEntry, StickerKey, ThemeKey, UserProfile } from '@/types'
import { THEMES } from '@/lib/constants'
import {
  attachmentBelongsToOwner,
  attachmentOwnerFromPath,
  isSafeStoragePath,
  normalizeAttachments,
} from '@/lib/attachmentModel'

export const GUEST_SCOPE = 'guest'

export type PreferencesPatch = {
  wordCountGoal?: number
  theme?: ThemeKey
  darkMode?: boolean
  displayName?: string
  reminderTime?: string | null
}

export interface ScopeSnapshot {
  entries: JournalEntry[]
  collections: Collection[]
  earnedStickers: StickerKey[]
  wordCountGoal: number
  displayName: string
  theme: ThemeKey
  darkMode: boolean
  user: UserProfile | null
  tombstones: Record<string, number>
  collectionTombstones: Record<string, number>
  pendingCollections: Record<string, Collection>
  pendingPreferences: PreferencesPatch
  /** Storage object paths (owned by this scope) waiting to be deleted. */
  pendingMediaDeletes: string[]
}

const SCOPE_PREFIX = 'rm-v2:scope:'
const LEGACY_STORE_KEY = 'remember-me-store'
const LEGACY_DELETED_KEY = 'rm-deleted-ids'
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function storageAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
}

export function emptyScope(): ScopeSnapshot {
  return {
    entries: [],
    collections: [],
    earnedStickers: [],
    wordCountGoal: 0,
    displayName: '',
    theme: 'vanilla',
    darkMode: false,
    user: null,
    tombstones: {},
    collectionTombstones: {},
    pendingCollections: {},
    pendingPreferences: {},
    pendingMediaDeletes: [],
  }
}

function validTheme(value: unknown): ThemeKey {
  return typeof value === 'string' && THEMES.some(t => t.key === value) ? (value as ThemeKey) : 'vanilla'
}

export function pruneTombstones(record: Record<string, number>, now = Date.now()): Record<string, number> {
  const clean: Record<string, number> = {}
  for (const [id, ts] of Object.entries(record)) {
    if (typeof ts === 'number' && Number.isFinite(ts) && now - ts < TOMBSTONE_TTL_MS) clean[id] = ts
  }
  return clean
}

function asTombstones(value: unknown, now: number): Record<string, number> {
  if (!isRecord(value)) return {}
  return pruneTombstones(value as Record<string, number>, now)
}

function normalizeEntry(raw: unknown): JournalEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.content !== 'string' || typeof raw.createdAt !== 'string') return null
  const userId = typeof raw.userId === 'string' ? raw.userId : 'local'
  // Photos live in per-account storage folders. Never keep metadata pointing at
  // another account's folder (or at photos on a signed-out local entry).
  const attachments = normalizeAttachments(raw.attachments)
    .filter(attachment => userId !== 'local' && attachmentBelongsToOwner(attachment, userId))
  return {
    id: raw.id,
    userId,
    subject: typeof raw.subject === 'string' ? raw.subject : '',
    content: raw.content,
    mood: (typeof raw.mood === 'string' ? raw.mood : null) as JournalEntry['mood'],
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
    aiNudge: typeof raw.aiNudge === 'string' ? raw.aiNudge : null,
    timeCapsuleDate: typeof raw.timeCapsuleDate === 'string' ? raw.timeCapsuleDate : null,
    timeCapsuleDelivered: raw.timeCapsuleDelivered === true,
    wordCount: typeof raw.wordCount === 'number' && Number.isFinite(raw.wordCount) ? raw.wordCount : 0,
    isFavorite: raw.isFavorite === true,
    collectionId: typeof raw.collectionId === 'string' ? raw.collectionId : null,
    attachments,
    createdAt: raw.createdAt,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : raw.createdAt,
  }
}

function normalizePendingMediaDeletes(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string' || !isSafeStoragePath(raw) || seen.has(raw)) continue
    seen.add(raw)
    result.push(raw)
  }
  return result
}

function normalizeEntries(value: unknown): JournalEntry[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const entries: JournalEntry[] = []
  for (const raw of value) {
    const entry = normalizeEntry(raw)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  return entries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

function normalizeCollection(raw: unknown): Collection | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string') return null
  return {
    id: raw.id,
    name: raw.name,
    emoji: typeof raw.emoji === 'string' ? raw.emoji : '',
    color: typeof raw.color === 'string' ? raw.color : '#8AB49A',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  }
}

function normalizeCollections(value: unknown): Collection[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const collections: Collection[] = []
  for (const raw of value) {
    const col = normalizeCollection(raw)
    if (!col || seen.has(col.id)) continue
    seen.add(col.id)
    collections.push(col)
  }
  return collections
}

function normalizePendingCollections(value: unknown): Record<string, Collection> {
  const out: Record<string, Collection> = {}
  if (!isRecord(value)) return out
  for (const [id, raw] of Object.entries(value)) {
    const col = normalizeCollection(raw)
    if (col && col.id === id) out[id] = col
  }
  return out
}

function normalizePendingPreferences(value: unknown): PreferencesPatch {
  if (!isRecord(value)) return {}
  const out: PreferencesPatch = {}
  if (typeof value.wordCountGoal === 'number' && Number.isFinite(value.wordCountGoal)) out.wordCountGoal = Math.max(0, Math.round(value.wordCountGoal))
  if (typeof value.theme === 'string' && THEMES.some(t => t.key === value.theme)) out.theme = value.theme as ThemeKey
  if (typeof value.darkMode === 'boolean') out.darkMode = value.darkMode
  if (typeof value.displayName === 'string') out.displayName = value.displayName
  if (value.reminderTime === null || typeof value.reminderTime === 'string') out.reminderTime = value.reminderTime
  return out
}

export function normalizeScope(raw: unknown): ScopeSnapshot {
  if (!isRecord(raw)) return emptyScope()
  const now = Date.now()
  const stickers = Array.isArray(raw.earnedStickers)
    ? [...new Set(raw.earnedStickers.filter((s): s is StickerKey => typeof s === 'string'))]
    : []
  const user = isRecord(raw.user) && typeof raw.user.id === 'string' ? (raw.user as unknown as UserProfile) : null
  return {
    entries: normalizeEntries(raw.entries),
    collections: normalizeCollections(raw.collections),
    earnedStickers: stickers,
    wordCountGoal: typeof raw.wordCountGoal === 'number' && Number.isFinite(raw.wordCountGoal) ? Math.max(0, Math.round(raw.wordCountGoal)) : 0,
    displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
    theme: validTheme(raw.theme),
    darkMode: raw.darkMode === true,
    user,
    tombstones: asTombstones(raw.tombstones, now),
    collectionTombstones: asTombstones(raw.collectionTombstones, now),
    pendingCollections: normalizePendingCollections(raw.pendingCollections),
    pendingPreferences: normalizePendingPreferences(raw.pendingPreferences),
    pendingMediaDeletes: normalizePendingMediaDeletes(raw.pendingMediaDeletes),
  }
}

function scopeStorageKey(scope: string): string {
  return `${SCOPE_PREFIX}${scope}`
}

export function loadScope(scope: string): ScopeSnapshot {
  if (!storageAvailable()) return emptyScope()
  try {
    const raw = localStorage.getItem(scopeStorageKey(scope))
    if (!raw) return emptyScope()
    const snapshot = normalizeScope(JSON.parse(raw))
    if (scope !== GUEST_SCOPE) {
      // Only this account's storage folder may ever be queued for deletion.
      snapshot.pendingMediaDeletes = snapshot.pendingMediaDeletes
        .filter(path => attachmentOwnerFromPath(path) === scope)
    } else {
      snapshot.pendingMediaDeletes = []
    }
    return snapshot
  } catch {
    return emptyScope()
  }
}

export function saveScope(scope: string, snapshot: ScopeSnapshot): boolean {
  if (!storageAvailable()) return false
  try {
    const normalized = normalizeScope(snapshot)
    localStorage.setItem(scopeStorageKey(scope), JSON.stringify(normalized))
    return true
  } catch (err) {
    console.warn('[storage] could not save scope', scope, err)
    return false
  }
}

export function removeScope(scope: string): void {
  if (!storageAvailable()) return
  try { localStorage.removeItem(scopeStorageKey(scope)) } catch {}
}

function newerEntry(a: JournalEntry, b: JournalEntry): JournalEntry {
  return new Date(b.updatedAt).getTime() > new Date(a.updatedAt).getTime() ? b : a
}

/**
 * Move guest-authored journal content into the account that just signed in.
 * Keeps guest preferences/stickers separate and clears the guest journal content
 * so a later sign-in to a different account can never upload the first account's
 * or guest's entries again.
 */
export function transferGuestScope(accountId: string): boolean {
  const guest = loadScope(GUEST_SCOPE)
  if (guest.entries.length === 0 && guest.collections.length === 0) return false

  const account = loadScope(accountId)
  const entryMap = new Map(account.entries.map(e => [e.id, e]))
  for (const entry of guest.entries) {
    if (!entryMap.has(entry.id)) {
      entryMap.set(entry.id, { ...entry, userId: accountId })
    }
  }

  const collectionMap = new Map(account.collections.map(c => [c.id, c]))
  const pendingCollections = { ...account.pendingCollections }
  for (const col of guest.collections) {
    if (!collectionMap.has(col.id)) {
      collectionMap.set(col.id, col)
      if (!pendingCollections[col.id]) pendingCollections[col.id] = col
    }
  }

  if (!saveScope(accountId, {
    ...account,
    entries: [...entryMap.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    collections: [...collectionMap.values()],
    pendingCollections,
  })) {
    // Could not hand the guest content over; leave it where it is rather than
    // risk showing it as belonging to an account that does not own it yet.
    return false
  }

  // Guest journal content is now owned by that account. Keep guest-only
  // cosmetic preferences/stickers for when the user signs out again.
  const clearedGuest: ScopeSnapshot = {
    ...emptyScope(),
    earnedStickers: guest.earnedStickers,
    wordCountGoal: guest.wordCountGoal,
    displayName: guest.displayName,
    theme: guest.theme,
    darkMode: guest.darkMode,
  }
  if (!saveScope(GUEST_SCOPE, clearedGuest)) {
    // Setting the cleared snapshot may fail if storage is full; removing the
    // key frees space and prevents a later account from inheriting guest data.
    removeScope(GUEST_SCOPE)
  }
  return true
}

/**
 * Old builds stored one global `remember-me-store` and one global
 * `rm-deleted-ids` key. Split that data into account-owned scopes (routing
 * entries by their stored userId where possible) and put the rest in the
 * guest scope. The legacy keys are removed only after the scoped copies are
 * written, so a mid-migration refresh cannot lose data.
 */
export function migrateLegacyStorage(): void {
  if (!storageAvailable()) return
  const rawStore = localStorage.getItem(LEGACY_STORE_KEY)
  const rawDeleted = localStorage.getItem(LEGACY_DELETED_KEY)
  if (!rawStore && !rawDeleted) return

  let state: Record<string, unknown> = {}
  if (rawStore) {
    try {
      const parsed = JSON.parse(rawStore) as unknown
      if (isRecord(parsed) && isRecord(parsed.state)) state = parsed.state
      else if (isRecord(parsed)) state = parsed
    } catch {
      state = {}
    }
  }

  const legacyEntries = normalizeEntries(state.entries)
  const legacyCollections = normalizeCollections(state.collections)
  const legacyUser = isRecord(state.user) && typeof state.user.id === 'string'
    ? (state.user as unknown as UserProfile)
    : null

  const legacyTombstones: Record<string, number> = {}
  const now = Date.now()
  if (rawDeleted) {
    try {
      const parsed = JSON.parse(rawDeleted) as unknown
      if (Array.isArray(parsed)) {
        for (const id of parsed) if (typeof id === 'string') legacyTombstones[id] = now
      } else if (isRecord(parsed)) {
        const clean = asTombstones(parsed, now)
        Object.assign(legacyTombstones, clean)
      }
    } catch {}
  }

  // Route legacy records to the account that actually owned them. The legacy
  // store had no collection ownership, so notebooks stay with the primary
  // owner only (copying them into every scope would mix accounts and reuse
  // primary keys across users).
  const firstOwnedEntry = legacyEntries.find(e => isUuid(e.userId))
  const owner = firstOwnedEntry
    ? firstOwnedEntry.userId
    : legacyUser && isUuid(legacyUser.id)
      ? legacyUser.id
      : GUEST_SCOPE

  const groupedEntries = new Map<string, JournalEntry[]>()
  for (const entry of legacyEntries) {
    const target = isUuid(entry.userId) ? entry.userId : owner
    const list = groupedEntries.get(target) ?? []
    list.push(entry)
    groupedEntries.set(target, list)
  }
  if (!groupedEntries.has(owner)) groupedEntries.set(owner, [])

  const legacyStickers = Array.isArray(state.earnedStickers)
    ? state.earnedStickers.filter((s): s is StickerKey => typeof s === 'string')
    : []
  const legacyGoal = typeof state.wordCountGoal === 'number' && Number.isFinite(state.wordCountGoal) ? Math.max(0, Math.round(state.wordCountGoal)) : 0
  const legacyDisplayName = typeof state.displayName === 'string' ? state.displayName : ''
  const legacyTheme = validTheme(state.theme)
  const legacyDarkMode = state.darkMode === true

  let wroteAll = true
  for (const [scope, entries] of groupedEntries.entries()) {
    const existing = loadScope(scope)
    const entryMap = new Map(existing.entries.map(e => [e.id, e]))
    for (const entry of entries) {
      const owned: JournalEntry = {
        ...entry,
        userId: scope === GUEST_SCOPE ? 'local' : scope,
      }
      const prev = entryMap.get(entry.id)
      entryMap.set(entry.id, prev ? newerEntry(prev, owned) : owned)
    }

    const isMain = scope === owner
    const collectionMap = new Map(existing.collections.map(c => [c.id, c]))
    const tombstones = { ...existing.tombstones }
    const pendingCollections = { ...existing.pendingCollections }
    if (isMain) {
      for (const col of legacyCollections) {
        collectionMap.set(col.id, col)
        if (!pendingCollections[col.id]) pendingCollections[col.id] = col
      }
      for (const [id, ts] of Object.entries(legacyTombstones)) {
        if (!tombstones[id] || ts > tombstones[id]) tombstones[id] = ts
      }
    }

    const ok = saveScope(scope, {
      ...existing,
      entries: [...entryMap.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      collections: [...collectionMap.values()],
      earnedStickers: [...new Set([...existing.earnedStickers, ...(isMain ? legacyStickers : [])])],
      wordCountGoal: isMain ? (legacyGoal || existing.wordCountGoal) : existing.wordCountGoal,
      displayName: isMain ? (legacyDisplayName || existing.displayName) : existing.displayName,
      theme: isMain ? legacyTheme : existing.theme,
      darkMode: isMain ? legacyDarkMode : existing.darkMode,
      user: isMain ? (legacyUser ?? existing.user) : existing.user,
      tombstones: pruneTombstones(tombstones),
      pendingCollections,
    })
    if (!ok) wroteAll = false
  }

  // Only drop the legacy keys once every scoped copy was persisted.
  if (wroteAll) {
    try {
      localStorage.removeItem(LEGACY_STORE_KEY)
      localStorage.removeItem(LEGACY_DELETED_KEY)
    } catch {}
  }
}
