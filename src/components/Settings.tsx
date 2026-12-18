import { useEffect, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import { isSupabaseConfigured, signInWithGoogle, signInWithEmail, signUpWithEmail, signOut, signOutLocal } from '@/lib/supabase'
import { countWords } from '@/lib/utils'
import { requestSyncNow } from '@/lib/syncEvents'
import { THEMES, STICKERS } from '@/lib/constants'
import type { JournalEntry, MoodKey, ThemeKey } from '@/types'
import { useNotifications } from '@/hooks/useNotifications'
import { HelpGuide } from './HelpGuide'
import { AppMark, BracesIcon, FileTextIcon, HeartIcon, MinusIcon, PagesIcon, PlusIcon, SprigMark, UploadIcon } from './Icons'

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
      await signOut()
    } catch {
      try {
        await signOutLocal()
      } catch (err) {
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

  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), entries }, null, 2)], { type: 'application/json' })
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `remember-me-backup-${new Date().toISOString().slice(0,10)}.json` })
    a.click(); URL.revokeObjectURL(a.href)
  }

  const handleExportMarkdown = () => {
    const lines = ['# Remember Me — Journal Export', `Exported: ${new Date().toLocaleDateString()}`, '']
    entries.forEach(e => {
      const d = new Date(e.createdAt)
      lines.push(`## ${d.toLocaleDateString('en-US', { weekday:'long', year:'numeric', month:'long', day:'numeric' })}`)
      if (e.subject) lines.push(`### ${e.subject}`)
      if (e.mood) lines.push(`*Mood: ${e.mood}*`)
      lines.push('', e.content, '')
      if (e.tags.length) lines.push(`Tags: ${e.tags.join(' ')}`)
      lines.push('\n---\n')
    })
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown' })), download: `remember-me-journal-${new Date().toISOString().slice(0,10)}.md` })
    a.click(); URL.revokeObjectURL(a.href)
  }


  const handleExportPDF = () => {
    const moodColors: Record<string, string> = {
      joy: '#F6C95E', calm: '#8AB49A', sad: '#89A8C8',
      love: '#E8A0B4', fire: '#E8825A', dream: '#B8A0D8',
    }
    // Read current theme colors from CSS variables
    const root = document.documentElement
    const style = getComputedStyle(root)
    const bgColor = style.getPropertyValue('--vanilla').trim() || '#FFFDD0'
    const textColor = style.getPropertyValue('--text').trim() || '#4A3F4A'
    const borderColor = style.getPropertyValue('--border').trim() || '#E2D9CE'
    const mutedColor = style.getPropertyValue('--muted').trim() || '#9A8A9A'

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
      const subject = e.subject ? '<div class="subject">' + e.subject + '</div>' : ''
      const content = renderContent(e.content)
      return (
        '<div class="entry">' +
        '<div class="meta"><span class="dot" style="background:' + dot + '"></span>' + dateStr + ' &middot; ' + timeStr + (mood ? ' &middot; ' + mood : '') + '</div>' +
        subject +
        '<div class="body">' + content + '</div>' +
        '<div class="words">' + e.wordCount + ' words</div>' +
        '</div>'
      )
    }).join('')

    const exportDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    const html = '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Remember Me</title>' +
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
      '.words { font-family: Manrope, sans-serif; font-size: 10px; font-weight: 600; color: ' + mutedColor + '; margin-top: 10px; }' +
      '@media print { body { background: ' + bgColor + ' !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }' +
      '</style></head><body>' +
      '<div class="cover"><h1>Remember Me ✿</h1><p>Exported ' + exportDate + '</p><p style="margin-top:4px">' + entries.length + ' entries</p></div>' +
      entryRows +
      '</body></html>'

    const win = window.open('', '_blank')
    if (!win) return
    win.document.write(html)
    win.document.close()
    setTimeout(() => win.print(), 800)
  }

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return
    const reader = new FileReader()
    reader.onload = ev => {
      try {
        const parsed = JSON.parse(ev.target?.result as string) as unknown
        const raw: unknown = Array.isArray(parsed)
          ? parsed
          : (parsed && typeof parsed === 'object' ? (parsed as { entries?: unknown }).entries : null)
        if (!Array.isArray(raw)) throw new Error()
        const valid = raw.filter((e): e is Record<string, unknown> =>
          !!e && typeof e === 'object' &&
          typeof (e as Record<string, unknown>).id === 'string' &&
          typeof (e as Record<string, unknown>).content === 'string' &&
          typeof (e as Record<string, unknown>).createdAt === 'string'
        )
        if (valid.length === 0 && raw.length > 0) {
          alert('File format not recognized.')
          return
        }
        const current = useStore.getState()
        const signedIn = current.isAuthenticated && !!current.user && current.activeScope === current.user.id
        // Imported entries belong to whoever is importing them right now, so a
        // backup from another account can never be pushed under its old owner.
        const ownerId = signedIn ? current.user!.id : 'local'
        const existingIds = new Set(current.entries.map(e => e.id))
        const newEntries: JournalEntry[] = []
        for (const e of valid) {
          const id = e.id as string
          if (existingIds.has(id)) continue
          existingIds.add(id)
          const content = e.content as string
          const createdAt = e.createdAt as string
          newEntries.push({
            id,
            userId: ownerId,
            subject: typeof e.subject === 'string' ? e.subject : '',
            content,
            mood: (typeof e.mood === 'string' ? e.mood : null) as MoodKey | null,
            tags: Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === 'string') : [],
            aiNudge: typeof e.aiNudge === 'string' ? e.aiNudge : null,
            timeCapsuleDate: typeof e.timeCapsuleDate === 'string' ? e.timeCapsuleDate : null,
            timeCapsuleDelivered: e.timeCapsuleDelivered === true,
            isFavorite: e.isFavorite === true,
            collectionId: typeof e.collectionId === 'string' ? e.collectionId : null,
            wordCount: typeof e.wordCount === 'number' && Number.isFinite(e.wordCount) ? e.wordCount : countWords(content),
            createdAt,
            updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : createdAt,
          })
        }
        if (newEntries.length === 0) {
          alert(`No new entries to import (${valid.length} already in this journal).`)
          return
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
        if (signedIn) requestSyncNow('import')
        alert(`Imported ${newEntries.length} new entries!`)
      } catch { alert('Couldn\'t read that file.') }
    }
    reader.readAsText(file); e.target.value = ''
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
        <div className="data-export-grid">
          <button type="button" className="data-format-card" onClick={handleExportJSON}>
            <span className="data-format-icon"><BracesIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">JSON</span>
            <span className="data-format-sub">Full backup</span>
          </button>
          <button type="button" className="data-format-card" onClick={handleExportMarkdown}>
            <span className="data-format-icon"><FileTextIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">Markdown</span>
            <span className="data-format-sub">Read anywhere</span>
          </button>
          <button type="button" className="data-format-card" onClick={handleExportPDF}>
            <span className="data-format-icon"><PagesIcon size={17} strokeWidth={1.7} /></span>
            <span className="data-format-name">PDF</span>
            <span className="data-format-sub">Print-ready</span>
          </button>
        </div>
        <button type="button" className="data-import-row" onClick={() => fileInputRef.current?.click()}>
          <span className="data-import-icon"><UploadIcon size={15} strokeWidth={1.8} /></span>
          <span className="data-import-copy">
            <strong>Import a backup</strong>
            <small>Merge from a JSON export</small>
          </span>
          <span className="data-import-cta">Choose file</span>
        </button>
        <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImport} />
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
