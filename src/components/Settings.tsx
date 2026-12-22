import { useEffect, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import { isSupabaseConfigured, signInWithGoogle, signInWithEmail, signUpWithEmail, signOut, signOutLocal } from '@/lib/supabase'
import { requestSyncNow, suspendSyncForSignOut, resumeSyncAfterFailedSignOut } from '@/lib/syncEvents'
import { THEMES, STICKERS } from '@/lib/constants'
import type { ThemeKey } from '@/types'
import { useNotifications } from '@/hooks/useNotifications'
import { normalizeAttachments } from '@/lib/attachmentModel'
import { requestAttachmentUrls } from '@/lib/attachments'
import { mediaStorageSummary, useMediaMigrationStatus } from '@/lib/mediaMigration'
import {
  buildBackupZip,
  buildMarkdownExport,
  buildPdfHtml,
  isSealedCapsule,
  importParsedBackup,
  parseBackupFile,
} from '@/lib/backup'
import { HelpGuide } from './HelpGuide'
import { AppMark, DownloadIcon, FileTextIcon, HeartIcon, MinusIcon, PagesIcon, PlusIcon, SprigMark, UploadIcon } from './Icons'

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function formatReminderValue(t: { hour: number; minute: number } | null): string {
  return t ? `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}` : ''
}

export function Settings() {
  const {
    user, entries, collections, darkMode, toggleDarkMode,
    isAuthenticated, wordCountGoal, setWordCountGoal, theme, setTheme,
    deleteCollection, getDisplayStickers, displayName, setDisplayName,
    syncStatus, syncError, isSyncReady, activeScope, setReminderPreference,
  } = useStore()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { permission, scheduleReminder, clearReminder, getReminderTime } = useNotifications()
  const [reminderTime, setReminderTime] = useState(() => formatReminderValue(getReminderTime()))
  const [authMode, setAuthMode] = useState<'idle' | 'signin' | 'signup'>('idle')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [notice, setNotice] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [goalInput, setGoalInput] = useState(String(wordCountGoal || ''))
  const [dataBusy, setDataBusy] = useState<null | 'backup' | 'markdown' | 'pdf' | 'import'>(null)
  const [dataNotice, setDataNotice] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null)
  const mediaMigration = useMediaMigrationStatus()
  const signedInAccount = isAuthenticated && user && activeScope === user.id ? user.id : null

  // Reminder time belongs to the active account (guest uses the device value).
  const accountReminder = isAuthenticated && user && activeScope === user.id
    ? (user.reminderTime ?? '')
    : undefined
  useEffect(() => {
    if (accountReminder !== undefined) {
      setReminderTime(accountReminder)
    } else {
      setReminderTime(formatReminderValue(getReminderTime()))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountReminder, activeScope])

  const setGoal = (value: number) => {
    const next = Math.max(0, Math.min(5000, Math.round(value)))
    setGoalInput(next === 0 ? '' : String(next))
    setWordCountGoal(next)
  }
  const stepGoal = (delta: number) => setGoal((parseInt(goalInput, 10) || 0) + delta)

  const totalWords  = entries.reduce((acc, e) => acc + (e.wordCount ?? 0), 0)
  const moodsUsed   = new Set(entries.map(e => e.mood).filter(Boolean)).size
  const streak      = useStore(s => s.getStreakCount())
  const earned      = getDisplayStickers()
  const recap       = useStore(s => s.getWeeklyRecap())

  const syncBadge = syncStatus === 'synced'
    ? { label: 'Synced ✓', color: 'var(--sage-mid)' }
    : syncStatus === 'error'
      ? { label: 'Sync needs attention', color: 'var(--rose)' }
      : syncStatus === 'offline'
        ? { label: 'Offline — saved on this device', color: 'var(--muted)' }
        : syncStatus === 'syncing'
          ? { label: isSyncReady ? 'Syncing changes…' : 'Syncing your journal…', color: 'var(--muted)' }
          : { label: 'Connecting…', color: 'var(--muted)' }

  const handleSignOut = async () => {
    if (signingOut) return
    setSigningOut(true)
    setAuthError('')
    setNotice('')
    try {
      // Pause background sync and let any write already on the wire settle
      // before the session token is revoked on the server.
      await suspendSyncForSignOut()
      await signOut()
    } catch {
      try {
        await signOutLocal()
      } catch (err) {
        resumeSyncAfterFailedSignOut()
        setAuthError(err instanceof Error ? err.message : 'Could not sign out on this device. Try refreshing the page.')
      }
    } finally {
      setSigningOut(false)
    }
  }

  const handleGoogleSignIn = async () => {
    setAuthError('')
    setNotice('')
    try {
      const result = await signInWithGoogle() as unknown as { error?: { message?: string } | string | null }
      const err = result?.error
      if (err) setAuthError(typeof err === 'string' ? err : (err.message ?? 'Google sign-in failed'))
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed')
    }
  }

  const handleEmailAuth = async () => {
    if (!email.trim() || !password) { setAuthError('Please enter email and password'); return }
    setAuthLoading(true); setAuthError(''); setNotice('')
    const isSignup = authMode === 'signup'
    const address = email.trim()
    try {
      const result = await (isSignup ? signUpWithEmail(address, password) : signInWithEmail(address, password)) as unknown as {
        data?: { session?: unknown } | null
        error?: { message?: string } | null
      }
      const error = result?.error
      if (error) {
        const message = error.message || 'Authentication failed'
        setAuthError(/email not confirmed/i.test(message)
          ? 'Please confirm your email first — check your inbox for the confirmation link, then sign in.'
          : message)
        return
      }
      if (isSignup && !result?.data?.session) {
        setNotice(`One more step: we sent a confirmation link to ${address}. Open it to activate your account, then come back and sign in.`)
        setAuthMode('signin')
        setPassword('')
        return
      }
      if (result?.data?.session) {
        setAuthMode('idle')
        setPassword('')
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setAuthLoading(false)
    }
  }

  const handleExportBackup = async () => {
    if (dataBusy) return
    setDataBusy('backup')
    setDataNotice(null)
    try {
      const currentEntries = useStore.getState().entries
      const { blob, photoCount } = await buildBackupZip(currentEntries)
      triggerDownload(blob, `remember-me-backup-${new Date().toISOString().slice(0, 10)}.zip`)
      setDataNotice({
        kind: 'ok',
        text: `Backup downloaded: ${currentEntries.length} ${currentEntries.length === 1 ? 'entry' : 'entries'}`
          + (photoCount > 0 ? ` and ${photoCount} ${photoCount === 1 ? 'photo' : 'photos'}.` : '.'),
      })
    } catch (err) {
      setDataNotice({ kind: 'error', text: err instanceof Error && err.message ? err.message : 'Could not create the backup. Nothing was exported.' })
    } finally {
      setDataBusy(null)
    }
  }

  const handleExportMarkdown = async () => {
    if (dataBusy) return
    setDataBusy('markdown')
    setDataNotice(null)
    try {
      const currentEntries = useStore.getState().entries
      const markdown = await buildMarkdownExport(currentEntries)
      triggerDownload(
        new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
        `remember-me-journal-${new Date().toISOString().slice(0, 10)}.md`,
      )
      const photoCount = currentEntries.reduce(
        (n, e) => n + (isSealedCapsule(e) ? 0 : normalizeAttachments(e.attachments).length),
        0,
      )
      setDataNotice({
        kind: 'ok',
        text: photoCount > 0
          ? `Markdown downloaded with ${photoCount} ${photoCount === 1 ? 'photo' : 'photos'} embedded.`
          : 'Markdown export downloaded.',
      })
    } catch (err) {
      setDataNotice({ kind: 'error', text: err instanceof Error && err.message ? err.message : 'Could not create the Markdown export. Nothing was exported.' })
    } finally {
      setDataBusy(null)
    }
  }

  const handleExportPDF = async () => {
    if (dataBusy) return
    setDataNotice(null)
    const currentEntries = useStore.getState().entries
    // Sealed capsules render a locked placeholder only — never sign their photos.
    const photoPaths = [...new Set(currentEntries.flatMap(e => (
      isSealedCapsule(e) ? [] : normalizeAttachments(e.attachments).map(a => a.path)
    )))]

    // Open the print window during the click so pop-up blockers allow it; it is
    // filled in once short-lived links for the private photos are signed.
    const win = window.open('', '_blank')
    if (!win) {
      setDataNotice({ kind: 'error', text: 'Allow pop-ups for this site to export a PDF.' })
      return
    }
    if (photoPaths.length > 0) {
      try {
        win.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Remember Me</title></head><body style="font-family: sans-serif; padding: 40px; color: #736A5F;">Preparing your PDF…</body></html>')
        win.document.close()
      } catch { /* the window may already have been closed */ }
    }

    setDataBusy('pdf')
    try {
      const signedUrls = new Map<string, string>()
      if (photoPaths.length > 0) {
        const urls = await requestAttachmentUrls(photoPaths, { force: false })
        for (const path of photoPaths) {
          const url = urls.get(path) ?? null
          if (!url) throw new Error('Could not prepare your photos for the PDF. Nothing was exported. Check your connection and try again.')
          signedUrls.set(path, url)
        }
      }
      const rootStyle = getComputedStyle(document.documentElement)
      const html = buildPdfHtml(currentEntries, signedUrls, {
        bgColor: rootStyle.getPropertyValue('--vanilla').trim() || '#FFFDD0',
        textColor: rootStyle.getPropertyValue('--text').trim() || '#4A3F4A',
        borderColor: rootStyle.getPropertyValue('--border').trim() || '#E2D9CE',
        mutedColor: rootStyle.getPropertyValue('--muted').trim() || '#9A8A9A',
      })
      if (win.closed) {
        setDataNotice({ kind: 'info', text: 'The print window was closed before the PDF was ready.' })
        return
      }
      win.document.open()
      win.document.write(html)
      win.document.close()
    } catch (err) {
      try { win.close() } catch { /* ignore */ }
      setDataNotice({ kind: 'error', text: err instanceof Error && err.message ? err.message : 'Could not prepare the PDF. Nothing was exported.' })
    } finally {
      setDataBusy(null)
    }
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || dataBusy) return
    setDataBusy('import')
    setDataNotice(null)
    try {
      const parsed = await parseBackupFile(file)
      if (parsed.entries.length === 0) {
        setDataNotice({ kind: 'info', text: 'No entries were found in that backup. Nothing was imported.' })
        return
      }
      // Imported entries belong to whoever is importing them right now, so a
      // backup from another account can never be pushed under its old owner.
      // Photos in a ZIP are re-uploaded privately under the importer's folder.
      const result = await importParsedBackup(parsed)
      if (result.imported === 0) {
        setDataNotice({ kind: 'info', text: `No new entries to import (${result.skipped} already in this journal).` })
        return
      }
      let text = `Imported ${result.imported} new ${result.imported === 1 ? 'entry' : 'entries'}`
        + (result.photos > 0 ? ` with ${result.photos} ${result.photos === 1 ? 'photo' : 'photos'}` : '')
        + '.'
      if (result.droppedPhotos > 0) {
        text += ` This JSON backup doesn't include photo files, so ${result.droppedPhotos} photo ${result.droppedPhotos === 1 ? 'attachment was' : 'attachments were'} skipped.`
      }
      if (result.skipped > 0) {
        text += ` ${result.skipped} ${result.skipped === 1 ? 'entry was' : 'entries were'} already in this journal.`
      }
      setDataNotice({ kind: result.droppedPhotos > 0 ? 'info' : 'ok', text })
    } catch (err) {
      setDataNotice({
        kind: 'error',
        text: err instanceof Error && err.message ? err.message : "Couldn't read that file. Nothing was imported.",
      })
    } finally {
      setDataBusy(null)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} className="animate-fade-up">

      {/* Profile / Auth */}
      <div className="card">
        {isAuthenticated && user ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'var(--sage-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, overflow: 'hidden', flexShrink: 0 }}>
                {user.avatarUrl ? <img src={user.avatarUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <AppMark size={42} />}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.displayName}</p>
                <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.email}</p>
                <p style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: syncBadge.color, fontWeight: 700, marginTop: 2 }}>
                  <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: syncBadge.color, display: 'inline-block', flexShrink: 0 }} />
                  {syncBadge.label}
                </p>
              </div>
              <button className="btn-secondary" style={{ fontSize: 11, padding: '5px 10px', color: 'var(--rose)', flexShrink: 0 }} onClick={handleSignOut} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
            </div>
            {(syncStatus === 'error' || syncStatus === 'offline') && (
              <div style={{ marginTop: 10, padding: '9px 11px', borderRadius: 10, background: syncStatus === 'offline' ? 'var(--sage-light)' : 'var(--rose-light)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <p style={{ fontSize: 11, fontWeight: 700, color: syncStatus === 'offline' ? 'var(--sage-mid)' : 'var(--rose)', lineHeight: 1.45 }}>
                  {syncStatus === 'offline'
                    ? 'You’re offline. Changes are saved on this device and will sync when you reconnect.'
                    : 'Some changes are saved on this device and haven’t synced yet.'}
                </p>
                {syncError && (
                  <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--muted)', wordBreak: 'break-word', lineHeight: 1.45 }}>{syncError}</p>
                )}
                {syncStatus === 'error' && (
                  <button type="button" className="btn-secondary" style={{ alignSelf: 'flex-start', fontSize: 11, padding: '5px 10px' }} onClick={() => requestSyncNow('manual')}>Try sync now</button>
                )}
              </div>
            )}
          </>
        ) : (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <div style={{ width: 36, height: 36, borderRadius: '50%', overflow: 'hidden', flexShrink: 0 }}><AppMark size={36} /></div>
              <div style={{ flex: 1 }}>
                <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>Journaling locally</p>
                <p style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 600 }}>Sign in to sync across devices</p>
              </div>
            </div>
            {/* Display name */}
            <div style={{ marginBottom: 10 }}>
              <input
                type="text"
                placeholder="Your name"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--border)', borderRadius: 11, fontFamily: 'var(--font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--text)', background: 'var(--white)', outline: 'none' }}
                onFocus={e => e.target.style.borderColor = 'var(--sage)'}
                onBlur={e => e.target.style.borderColor = 'var(--border)'}
              />
            </div>

            {isSupabaseConfigured ? (
              authMode === 'idle' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn-primary" style={{ fontSize: 12, padding: '9px', flex: 2 }} onClick={handleGoogleSignIn}>Sign in with Google</button>
                    <button className="btn-secondary" style={{ fontSize: 11, flex: 1 }} onClick={() => { setAuthMode('signin'); setAuthError(''); setNotice('') }}>Email</button>
                  </div>
                  {authError && <p role="alert" style={{ fontSize: 11, color: 'var(--rose)', fontWeight: 600, lineHeight: 1.5 }}>{authError}</p>}
                  {notice && <p role="status" style={{ fontSize: 11, color: 'var(--sage-mid)', fontWeight: 700, lineHeight: 1.5, background: 'var(--sage-light)', padding: '8px 10px', borderRadius: 8 }}>{notice}</p>}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <input type="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)}
                    autoComplete="email"
                    style={{ padding: '9px 12px', border: '1.5px solid var(--border)', borderRadius: 11, fontFamily: 'var(--font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--text)', background: 'var(--white)', outline: 'none' }}
                    onFocus={e => e.target.style.borderColor = 'var(--sage)'} onBlur={e => e.target.style.borderColor = 'var(--border)'} />
                  <input type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)}
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                    style={{ padding: '9px 12px', border: '1.5px solid var(--border)', borderRadius: 11, fontFamily: 'var(--font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--text)', background: 'var(--white)', outline: 'none' }}
                    onFocus={e => e.target.style.borderColor = 'var(--sage)'} onBlur={e => e.target.style.borderColor = 'var(--border)'}
                    onKeyDown={e => e.key === 'Enter' && !authLoading && handleEmailAuth()} />
                  {authError && <p role="alert" style={{ fontSize: 11, color: 'var(--rose)', fontWeight: 600, lineHeight: 1.5 }}>{authError}</p>}
                  {notice && <p role="status" style={{ fontSize: 11, color: 'var(--sage-mid)', fontWeight: 700, lineHeight: 1.5, background: 'var(--sage-light)', padding: '8px 10px', borderRadius: 8 }}>{notice}</p>}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn-secondary" style={{ flex: 1, fontSize: 11 }} onClick={() => { setAuthMode('idle'); setAuthError(''); setNotice('') }}>Cancel</button>
                    <button className="btn-secondary" style={{ flex: 1, fontSize: 11 }} onClick={() => { setAuthMode(authMode === 'signin' ? 'signup' : 'signin'); setAuthError(''); setNotice('') }}>
                      {authMode === 'signin' ? 'Sign up' : 'Sign in'}
                    </button>
                    <button className="btn-primary" style={{ flex: 2, fontSize: 12, padding: '9px' }} onClick={handleEmailAuth} disabled={authLoading}>
                      {authLoading ? '...' : authMode === 'signup' ? 'Create account' : 'Sign in'}
                    </button>
                  </div>
                  {authMode === 'signup' && (
                    <p style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 600, lineHeight: 1.5 }}>
                      We’ll email you a confirmation link to activate your new account.
                    </p>
                  )}
                </div>
              )
            ) : (
              <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, background: 'var(--sage-light)', padding: '8px 10px', borderRadius: 8, lineHeight: 1.5 }}>
                Cloud sync is off in this preview. Everything stays on this device.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Weekly Recap */}
      {recap && (
        <div className="card" style={{ background: 'var(--sage-light)', border: '1px solid var(--sage)', position: 'relative', overflow: 'hidden' }}>
          <div style={{ position: 'absolute', top: 12, right: 14, opacity: 0.16, color: 'var(--sage-mid)' }}>
            <SprigMark size={38} strokeWidth={1.3} />
          </div>
          <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--sage-mid)', marginBottom: 6 }}>This week</p>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', lineHeight: 1.5, marginBottom: 10 }}>
            {recap.topMood
              ? `This week you felt ${recap.topMood} most, wrote ${recap.totalWords.toLocaleString()} words${recap.streak > 0 ? `, and kept a ${recap.streak} day streak` : ''}`
              : `You wrote ${recap.totalWords.toLocaleString()} words across ${recap.entryCount} ${recap.entryCount === 1 ? 'entry' : 'entries'} this week`}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8 }}>
            {[
              { label: 'Entries', value: recap.entryCount },
              { label: 'Words', value: recap.totalWords.toLocaleString() },
              { label: 'Streak', value: `${recap.streak}d` },
              { label: 'Mood', value: recap.topMood ?? '—' },
            ].map(s => (
              <div key={s.label} style={{ textAlign: 'center', background: 'var(--glass-fill-soft)', borderRadius: 8, padding: '6px 4px' }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--sage-mid)' }}>{s.value}</div>
                <div style={{ fontSize: 9, fontWeight: 600, color: 'var(--sage-mid)', opacity: 0.8 }}>{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {[
          { label: 'Entries',      value: entries.length },
          { label: 'Words',        value: totalWords.toLocaleString() },
          { label: 'Moods used',   value: moodsUsed },
          { label: 'Day streak',   value: streak },
        ].map(s => (
          <div key={s.label} className="card" style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{s.value}</div>
            <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--muted)', marginTop: 2 }}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* Stickers */}
      {earned.length > 0 && (
        <div className="card">
          <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 10 }}>Stickers</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {STICKERS.map(s => {
              const isEarned = earned.includes(s.key)
              return (
                <div key={s.key} title={s.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, opacity: isEarned ? 1 : 0.25, filter: isEarned ? 'none' : 'grayscale(1)' }}>
                  <span style={{ fontSize: 22 }}>{s.emoji}</span>
                  <span style={{ fontSize: 8, fontWeight: 700, color: 'var(--muted)', textAlign: 'center', maxWidth: 44, lineHeight: 1.2 }}>{s.label}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Notebooks */}
      {collections.length > 0 && (
        <div className="card">
          <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 10 }}>Notebooks</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {collections.map(c => {
              const count = entries.filter(e => e.collectionId === c.id).length
              return (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 16 }}>{c.emoji}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', flex: 1 }}>{c.name}</span>
                  <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>{count} entries</span>
                  <button onClick={() => deleteCollection(c.id)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--muted)', padding: '2px 4px' }}>×</button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Preferences */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionLabel>Preferences</SectionLabel>

        <Row label="Dark mode" sub="Or use the sun button in the header">
          <button className={`toggle ${darkMode ? 'on' : ''}`} onClick={toggleDarkMode} />
        </Row>
        <Divider />

        {/* Themes */}
        <div>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Theme</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {THEMES.map(t => (
              <button key={t.key} onClick={() => setTheme(t.key as ThemeKey)}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '8px 10px', borderRadius: 12, border: `2px solid ${theme === t.key ? 'var(--sage)' : 'var(--border)'}`, background: theme === t.key ? 'var(--sage-light)' : 'var(--cream)', cursor: 'pointer' }}>
                <div style={{ width: 24, height: 24, borderRadius: '50%', background: t.vanilla, border: `3px solid ${t.sage}` }} />
                <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--muted)' }}>{t.label}</span>
              </button>
            ))}
          </div>
        </div>
        <Divider />

        {/* Word count goal */}
        <Row label="Daily word goal" sub="A gentle target, not a rule">
          <div className="goal-stepper">
            <button type="button" className="goal-stepper-btn" onClick={() => stepGoal(-50)} aria-label="Decrease daily word goal">
              <MinusIcon size={13} strokeWidth={2} />
            </button>
            <span className="goal-stepper-field">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={5000}
                step={50}
                value={goalInput}
                placeholder="0"
                onChange={e => setGoalInput(e.target.value)}
                onBlur={() => setGoal(parseInt(goalInput, 10) || 0)}
                onKeyDown={e => e.key === 'Enter' && setGoal(parseInt(goalInput, 10) || 0)}
                className="goal-stepper-input"
                aria-label="Daily word goal"
              />
              <span className="goal-stepper-unit">w</span>
            </span>
            <button type="button" className="goal-stepper-btn" onClick={() => stepGoal(50)} aria-label="Increase daily word goal">
              <PlusIcon size={13} strokeWidth={2} />
            </button>
          </div>
        </Row>
        <Divider />

        {/* Daily reminder */}
        <div>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>Daily reminder</p>
          <p style={{ fontSize: 10, color: 'var(--text)', opacity: 0.5, marginBottom: 8 }}>Get a nudge to write each day</p>
          {permission === 'unsupported' ? (
            <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Notifications not supported on this browser</p>
          ) : permission === 'denied' ? (
            <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Notifications blocked — enable them in browser settings</p>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="time" value={reminderTime}
                onChange={async e => {
                  const value = e.target.value
                  setReminderTime(value)
                  setReminderPreference(value || null)
                  if (value) {
                    const [h, m] = value.split(':').map(Number)
                    scheduleReminder(h, m)
                  } else {
                    clearReminder()
                  }
                }}
                style={{ flex: 1, padding: '8px 12px', border: '1.5px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--text)', background: 'var(--white)', outline: 'none' }}
                onFocus={e => e.target.style.borderColor = 'var(--sage)'}
                onBlur={e => e.target.style.borderColor = 'var(--border)'}
              />
              {reminderTime && (
                <button onClick={() => { setReminderTime(''); setReminderPreference(null); clearReminder() }}
                  style={{ padding: '8px 12px', background: 'none', border: '1.5px solid var(--border)', borderRadius: 10, cursor: 'pointer', fontFamily: 'var(--font-ui)', fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
                  Clear
                </button>
              )}
            </div>
          )}
          {permission === 'granted' && reminderTime && (
            <p style={{ fontSize: 10, color: 'var(--sage-mid)', fontWeight: 600, marginTop: 6 }}>
              ✓ Reminder set for {reminderTime} · opens within 30 min window
            </p>
          )}
        </div>
      </div>

      {/* Data */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionLabel>Your data</SectionLabel>
        {signedInAccount && (
          <p
            data-testid="photo-storage-status"
            style={{
              fontSize: 11,
              fontWeight: 600,
              lineHeight: 1.5,
              color: mediaMigration.userId === signedInAccount && mediaMigration.phase === 'error' ? 'var(--rose)' : 'var(--muted)',
            }}
          >
            Photo storage: {mediaStorageSummary(mediaMigration, signedInAccount)}
          </p>
        )}
        <div className="data-export-grid">
          <button type="button" className="data-format-card" onClick={handleExportBackup}
            disabled={!!dataBusy} data-testid="export-backup">
            <span className="data-format-icon"><DownloadIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">Backup</span>
            <span className="data-format-sub">{dataBusy === 'backup' ? 'Preparing…' : 'Entries + photos'}</span>
          </button>
          <button type="button" className="data-format-card" onClick={handleExportMarkdown}
            disabled={!!dataBusy} data-testid="export-markdown">
            <span className="data-format-icon"><FileTextIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">Markdown</span>
            <span className="data-format-sub">{dataBusy === 'markdown' ? 'Preparing…' : 'Read anywhere'}</span>
          </button>
          <button type="button" className="data-format-card" onClick={handleExportPDF}
            disabled={!!dataBusy} data-testid="export-pdf">
            <span className="data-format-icon"><PagesIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">PDF</span>
            <span className="data-format-sub">{dataBusy === 'pdf' ? 'Preparing…' : 'Print-ready'}</span>
          </button>
        </div>
        <button type="button" className="data-import-row" onClick={() => fileInputRef.current?.click()}
          disabled={!!dataBusy} data-testid="import-backup">
          <span className="data-import-icon"><UploadIcon size={15} strokeWidth={1.8} /></span>
          <span className="data-import-copy">
            <strong>Import a backup</strong>
            <small>{dataBusy === 'import' ? 'Importing…' : 'Merge from a .zip or .json backup'}</small>
          </span>
          <span className="data-import-cta">{dataBusy === 'import' ? 'Working…' : 'Choose file'}</span>
        </button>
        <input ref={fileInputRef} type="file" accept=".zip,.json,application/zip,application/json" style={{ display: 'none' }}
          data-testid="import-file-input" onChange={handleImport} />
        {dataNotice && (
          <p className={`data-notice is-${dataNotice.kind}`}
            role={dataNotice.kind === 'error' ? 'alert' : 'status'}
            data-testid="data-notice">
            {dataNotice.text}
          </p>
        )}
      </div>

      <HelpGuide />

      <div style={{ height: 4 }} />
      <p style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, textAlign: 'center', fontSize: 11, fontWeight: 700, color: 'var(--muted)', paddingBottom: 8 }}>
        Made for Ammu with <HeartIcon size={12} strokeWidth={2} fill="currentColor" style={{ color: 'var(--rose)' }} /> by Umo
      </p>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)', letterSpacing: '0.01em' }}>{children}</p>
}
function Divider() {
  return <hr style={{ border: 'none', borderTop: '1px solid var(--border)' }} />
}
function Row({ label, sub, children }: { label: string; sub: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <div>
        <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{label}</p>
        <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 500 }}>{sub}</p>
      </div>
      {children}
    </div>
  )
}
