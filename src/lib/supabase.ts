/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'
import type { Collection, JournalEntry, StickerKey, ThemeKey, UserProfile } from '@/types'
import { attachmentBelongsToOwner, normalizeAttachments } from './attachmentModel'

const supabaseUrl  = import.meta.env.VITE_SUPABASE_URL  as string
const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY as string

export const supabase = (supabaseUrl && supabaseAnon)
  ? createClient(supabaseUrl, supabaseAnon)
  : null

export const isSupabaseConfigured = !!supabase

const FETCH_PAGE_SIZE = 500

// ─── Auth ─────────────────────────────────────────────────────────────────────
export async function signInWithGoogle() {
  if (!supabase) return { error: 'Supabase not configured' }
  return supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin }
  })
}

export async function signInWithEmail(email: string, password: string) {
  if (!supabase) return { data: { user: null, session: null }, error: { message: 'Supabase not configured' } }
  return supabase.auth.signInWithPassword({ email, password })
}

export async function signUpWithEmail(email: string, password: string) {
  if (!supabase) return { data: { user: null, session: null }, error: { message: 'Supabase not configured' } }
  return supabase.auth.signUp({ email, password })
}

export async function signOut(): Promise<void> {
  if (!supabase) return
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

// Clears only this browser's session when the network sign-out cannot complete.
export async function signOutLocal(): Promise<void> {
  if (!supabase) return
  const { error } = await supabase.auth.signOut({ scope: 'local' })
  if (error) throw error
}

export async function getCurrentUser() {
  if (!supabase) return null
  const { data: { user } } = await supabase.auth.getUser()
  return user
}

// ─── Entries CRUD ─────────────────────────────────────────────────────────────
export async function fetchEntries(userId: string): Promise<JournalEntry[]> {
  if (!supabase) return []
  const rows: Record<string, unknown>[] = []
  const seen = new Set<string>()
  // Page through every row with a stable ordering (created_at, then id).
  // If any page fails we throw and abort the sync, so deletion logic can
  // never infer a remote delete from an incomplete fetch.
  for (let from = 0; ; from += FETCH_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('journal_entries')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + FETCH_PAGE_SIZE - 1)
    if (error) {
      console.error('fetchEntries:', error)
      throw error
    }
    const page = (data ?? []) as Record<string, unknown>[]
    let fresh = 0
    for (const row of page) {
      if (typeof row.id === 'string') {
        if (seen.has(row.id)) continue
        seen.add(row.id)
      }
      rows.push(row)
      fresh++
    }
    if (page.length < FETCH_PAGE_SIZE) break
    if (fresh === 0) throw new Error('fetchEntries: pagination made no progress.')
  }
  return rows.map(dbRowToEntry)
}

let warnedMissingAttachmentsColumn = false

function isMissingAttachmentsColumnError(error: { code?: string | null; message?: string | null } | null): boolean {
  if (!error) return false
  const code = error.code ?? ''
  const message = error.message ?? ''
  if (!/attachments/i.test(message)) return false
  return code === '42703' || code === 'PGRST204' || /column|schema cache/i.test(message)
}

export async function upsertEntry(entry: JournalEntry): Promise<void> {
  if (!supabase) return
  if (!entry.userId || entry.userId === 'local') {
    throw new Error('Cannot upload an entry without an account owner')
  }
  const row = entryToDbRow(entry)
  const { error } = await supabase.from('journal_entries').upsert(row, { onConflict: 'id' })
  if (!error) return
  if (isMissingAttachmentsColumnError(error)) {
    // The picture-storage SQL migration has not been applied to this database
    // yet. Keep text entries syncing by retrying without the attachments field
    // so existing journals never break while waiting for the migration.
    if (!warnedMissingAttachmentsColumn) {
      warnedMissingAttachmentsColumn = true
      console.warn('[sync] journal_entries.attachments column is missing; entries sync without photos until the migration is applied.')
    }
    const { attachments: _attachments, ...legacyRow } = row
    const retry = await supabase.from('journal_entries').upsert(legacyRow, { onConflict: 'id' })
    if (!retry.error) return
    console.error('upsertEntry:', retry.error)
    throw retry.error
  }
  console.error('upsertEntry:', error)
  throw error
}

export async function deleteEntryRemote(entryId: string, userId: string): Promise<void> {
  if (!supabase) return
  if (!userId) throw new Error('Missing account owner for delete')
  const { error } = await supabase
    .from('journal_entries')
    .delete()
    .eq('id', entryId)
    .eq('user_id', userId)
  if (error) {
    console.error('deleteEntryRemote:', error)
    throw error
  }
}

// ─── Profile ──────────────────────────────────────────────────────────────────
export async function fetchProfile(userId: string): Promise<UserProfile | null> {
  if (!supabase) return null
  const { data, error } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle()
  if (error) {
    console.error('fetchProfile:', error)
    throw error
  }
  return data ? dbRowToProfile(data) : null
}

export async function upsertProfile(profile: Partial<UserProfile> & { id: string }): Promise<void> {
  if (!supabase) return
  const row: Record<string, unknown> = {
    id: profile.id,
    updated_at: new Date().toISOString(),
  }
  if (profile.email !== undefined) row.email = profile.email
  if (profile.displayName !== undefined) row.display_name = profile.displayName
  if (profile.avatarUrl !== undefined) row.avatar_url = profile.avatarUrl
  if (profile.earnedStickers !== undefined) row.earned_stickers = profile.earnedStickers
  if (profile.wordCountGoal !== undefined) row.word_count_goal = profile.wordCountGoal
  if (profile.theme !== undefined) row.theme = profile.theme
  if (profile.darkMode !== undefined) row.dark_mode = profile.darkMode
  if (profile.reminderTime !== undefined) row.reminder_time = profile.reminderTime

  const { error } = await supabase
    .from('user_profiles')
    .upsert(row, { onConflict: 'id' })
  if (error) {
    console.error('upsertProfile:', error)
    throw error
  }
}

export async function saveEarnedStickers(userId: string, earnedStickers: StickerKey[]): Promise<void> {
  if (!supabase) return
  const { error } = await supabase
    .from('user_profiles')
    .upsert({
      id: userId,
      earned_stickers: earnedStickers,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'id' })
  if (error) {
    console.error('saveEarnedStickers:', error)
    throw error
  }
}

export async function saveReminderTime(userId: string, reminderTime: string | null): Promise<void> {
  if (!supabase) return
  const { error } = await supabase
    .from('user_profiles')
    .upsert({
      id: userId,
      reminder_time: reminderTime,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'id' })
  if (error) {
    console.error('saveReminderTime:', error)
    throw error
  }
}

// ─── Row mappers ──────────────────────────────────────────────────────────────
export function dbRowToEntry(row: Record<string, unknown>): JournalEntry {
  const userId = row.user_id as string
  return {
    id:                   row.id as string,
    userId,
    subject:              (row.subject as string) ?? '',
    content:              row.content as string,
    mood:                 (row.mood as JournalEntry['mood']) ?? null,
    tags:                 (row.tags as string[]) ?? [],
    aiNudge:              (row.ai_nudge as string | null) ?? null,
    timeCapsuleDate:      (row.time_capsule_date as string | null) ?? null,
    timeCapsuleDelivered: (row.time_capsule_delivered as boolean) ?? false,
    isFavorite:           (row.is_favorite as boolean) ?? false,
    collectionId:         (row.collection_id as string | null) ?? null,
    attachments:          normalizeAttachments(row.attachments).filter(a => attachmentBelongsToOwner(a, userId)),
    wordCount:            (row.word_count as number) ?? 0,
    createdAt:            row.created_at as string,
    updatedAt:            (row.updated_at as string) ?? (row.created_at as string),
  }
}

function entryToDbRow(e: JournalEntry) {
  return {
    id:                    e.id,
    user_id:               e.userId,
    subject:               e.subject ?? '',
    content:               e.content,
    mood:                  e.mood,
    tags:                  e.tags,
    ai_nudge:              e.aiNudge,
    time_capsule_date:     e.timeCapsuleDate,
    time_capsule_delivered:e.timeCapsuleDelivered,
    is_favorite:           e.isFavorite ?? false,
    collection_id:         e.collectionId ?? null,
    attachments:           normalizeAttachments(e.attachments).filter(a => attachmentBelongsToOwner(a, e.userId)),
    word_count:            e.wordCount,
    created_at:            e.createdAt,
    updated_at:            e.updatedAt,
  }
}

function dbRowToProfile(row: Record<string, unknown>): UserProfile {
  const theme = (row.theme as string) ?? 'vanilla'
  const darkMode = (row.dark_mode as boolean) ?? false
  return {
    id:            row.id as string,
    email:         (row.email as string) ?? '',
    displayName:   (row.display_name as string) ?? '',
    avatarUrl:     (row.avatar_url as string | null) ?? null,
    streakCount:   0,
    longestStreak: 0,
    totalEntries:  0,
    earnedStickers:(row.earned_stickers as StickerKey[]) ?? [],
    wordCountGoal: (row.word_count_goal as number) ?? 0,
    theme:         theme as ThemeKey,
    fontSize:      'md' as const,
    darkMode,
    reminderTime:  (row.reminder_time as string | null) ?? null,
    createdAt:     (row.created_at as string) ?? new Date().toISOString(),
    preferences:   { lofiMode: 'off', showAiNudges: true, darkMode, fontSize: 'md' },
  }
}

// ─── Collections CRUD ─────────────────────────────────────────────────────────
export async function fetchCollections(userId: string): Promise<Collection[]> {
  if (!supabase) return []
  const rows: Record<string, unknown>[] = []
  const seen = new Set<string>()
  for (let from = 0; ; from += FETCH_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('collections')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + FETCH_PAGE_SIZE - 1)
    if (error) {
      console.error('fetchCollections:', error)
      throw error
    }
    const page = (data ?? []) as Record<string, unknown>[]
    let fresh = 0
    for (const row of page) {
      if (typeof row.id === 'string') {
        if (seen.has(row.id)) continue
        seen.add(row.id)
      }
      rows.push(row)
      fresh++
    }
    if (page.length < FETCH_PAGE_SIZE) break
    if (fresh === 0) throw new Error('fetchCollections: pagination made no progress.')
  }
  return rows.map(row => ({
    id:        row.id as string,
    name:      row.name as string,
    emoji:     row.emoji as string,
    color:     row.color as string,
    createdAt: row.created_at as string,
  }))
}

export async function upsertCollection(userId: string, col: Collection): Promise<void> {
  if (!supabase) return
  const { error } = await supabase.from('collections').upsert({
    id: col.id, user_id: userId, name: col.name, emoji: col.emoji,
    color: col.color, created_at: col.createdAt,
  }, { onConflict: 'id' })
  if (error) {
    console.error('upsertCollection:', error)
    throw error
  }
}

export async function deleteCollectionRemote(collectionId: string, userId: string): Promise<void> {
  if (!supabase) return
  if (!userId) throw new Error('Missing account owner for collection delete')
  const { error } = await supabase
    .from('collections')
    .delete()
    .eq('id', collectionId)
    .eq('user_id', userId)
  if (error) {
    console.error('deleteCollectionRemote:', error)
    throw error
  }
}

export async function savePreferences(userId: string, prefs: {
  wordCountGoal?: number; theme?: ThemeKey | string; darkMode?: boolean; displayName?: string; reminderTime?: string | null
}): Promise<void> {
  if (!supabase) return
  const row: Record<string, unknown> = {
    id: userId,
    updated_at: new Date().toISOString(),
  }
  if (prefs.wordCountGoal !== undefined) row.word_count_goal = prefs.wordCountGoal
  if (prefs.theme !== undefined) row.theme = prefs.theme
  if (prefs.darkMode !== undefined) row.dark_mode = prefs.darkMode
  if (prefs.displayName !== undefined) row.display_name = prefs.displayName
  if (prefs.reminderTime !== undefined) row.reminder_time = prefs.reminderTime

  const { error } = await supabase.from('user_profiles').upsert(row, { onConflict: 'id' })
  if (error) {
    console.error('savePreferences:', error)
    throw error
  }
}

// ─── SQL schema (historical reference; do not rerun blindly on live) ─────────
export const SCHEMA_SQL = `
-- Enable UUID extension
create extension if not exists "uuid-ossp";

-- Journal entries
create table if not exists journal_entries (
  id                    uuid primary key default uuid_generate_v4(),
  user_id               uuid references auth.users(id) on delete cascade not null,
  subject               text default '',
  content               text not null default '',
  mood                  text,
  tags                  text[] default '{}',
  ai_nudge              text,
  time_capsule_date     timestamptz,
  time_capsule_delivered boolean default false,
  is_favorite           boolean default false,
  collection_id         uuid,
  word_count            int default 0,
  created_at            timestamptz default now() not null,
  updated_at            timestamptz default now() not null
);

-- User profiles
create table if not exists user_profiles (
  id              uuid primary key references auth.users(id) on delete cascade,
  email           text,
  display_name    text,
  avatar_url      text,
  earned_stickers text[] default '{}',
  word_count_goal int default 0,
  theme           text default 'vanilla',
  dark_mode       boolean default false,
  reminder_time   text,
  created_at      timestamptz default now(),
  updated_at      timestamptz default now()
);

-- Collections
create table if not exists collections (
  id         uuid primary key default uuid_generate_v4(),
  user_id    uuid references auth.users(id) on delete cascade not null,
  name       text not null,
  emoji      text default '',
  color      text default '#8AB49A',
  created_at timestamptz default now() not null
);

-- Row Level Security: users only see their own data
alter table journal_entries  enable row level security;
alter table user_profiles    enable row level security;
alter table collections      enable row level security;

create policy "Users see own entries"
  on journal_entries for all
  using (auth.uid() = user_id);

create policy "Users see own profile"
  on user_profiles for all
  using (auth.uid() = id);

create policy "Users see own collections"
  on collections for all
  using (auth.uid() = user_id);

-- Auto-create profile on signup
create or replace function handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into user_profiles (id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data->>'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Indexes for performance
create index if not exists idx_entries_user_id   on journal_entries(user_id);
create index if not exists idx_entries_created_at on journal_entries(created_at desc);
create index if not exists idx_collections_user_id on collections(user_id);
`
