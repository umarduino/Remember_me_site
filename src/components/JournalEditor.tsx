import { useRef, useEffect, useState } from 'react'
import { useStore } from '@/store/useStore'
import { useSaveEntry, useDebounce } from '@/hooks'
import { MoodPetals } from './MoodPetals'
import { TagPill } from './index'
import { countWords, extractTags } from '@/lib/utils'
import { CheckIcon, HourglassIcon, NotebookIcon, PhotoIcon } from './Icons'
import { LetterBanner } from './LetterBanner'
import { PhotoAnnouncement } from './PhotoAnnouncement'
import { PendingPhotoTiles } from './Attachments'
import { MAX_ATTACHMENTS_PER_ENTRY } from '@/lib/attachmentModel'
import { preparePhotoSelection, revokePendingPhotos } from '@/lib/attachments'
import type { MoodKey } from '@/types'

// ─── Entry saved toast ────────────────────────────────────────────────────────
function SavedToast({ show }: { show: boolean }) {
  return (
    <div style={{
      position: 'fixed', bottom: 80, left: '50%', transform: `translateX(-50%) translateY(${show ? 0 : 20}px)`,
      opacity: show ? 1 : 0, transition: 'all 0.35s var(--spring)',
      background: 'var(--sage)', color: '#fff',
      padding: '10px 20px', borderRadius: 24,
      fontSize: 13, fontWeight: 700,
      boxShadow: '0 4px 20px rgba(74,63,74,0.2)',
      pointerEvents: 'none', zIndex: 300,
      display: 'flex', alignItems: 'center', gap: 7,
      whiteSpace: 'nowrap',
    }}>
      <CheckIcon size={13} strokeWidth={2.2} />
      Entry added
    </div>
  )
}

export function JournalEditor() {
  const {
    draftContent, draftSubject, draftMood, draftCollectionId, draftTimeCapsuleDate, draftPhotos,
    setDraftContent, setDraftSubject, setDraftMood, setDraftCollection, setDraftTimeCapsuleDate,
    removeDraftPhoto, setActiveTab,
    collections, wordCountGoal, entries, currentTags,
  } = useStore()
  const { handleSave, canSave, isSaving, canAttachPhotos } = useSaveEntry()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const [showCapsule, setShowCapsule] = useState(false)
  const [showToast, setShowToast] = useState(false)
  const [showSignInHint, setShowSignInHint] = useState(false)
  const [isPreparingPhotos, setIsPreparingPhotos] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const debouncedContent = useDebounce(draftContent, 400)

  useEffect(() => {
    if (debouncedContent.length < 10) { useStore.setState({ currentTags: [] }); return }
    useStore.setState({ currentTags: extractTags(debouncedContent) })
  }, [debouncedContent])

  useEffect(() => {
    const el = textareaRef.current; if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [draftContent])

  const words = countWords(draftContent)
  const todayWords = entries
    .filter(e => e.createdAt.slice(0, 10) === new Date().toISOString().slice(0, 10))
    .reduce((a, e) => a + e.wordCount, 0) + words
  const goalProgress = wordCountGoal > 0 ? Math.min(todayWords / wordCountGoal, 1) : 0

  const onThisDay = useStore(s => s.getOnThisDay())

  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1)
  const minDate = tomorrow.toISOString().slice(0, 10)

  const photoCount = draftPhotos.length
  const maxedPhotos = photoCount >= MAX_ATTACHMENTS_PER_ENTRY
  const busy = isSaving || isPreparingPhotos

  const handlePhotoButton = () => {
    if (busy) return
    if (!canAttachPhotos) {
      setShowSignInHint(true)
      return
    }
    if (maxedPhotos) {
      setPhotoError(`You already have the maximum of ${MAX_ATTACHMENTS_PER_ENTRY} photos for this entry.`)
      return
    }
    setPhotoError(null)
    setSaveError(null)
    photoInputRef.current?.click()
  }

  const handlePhotoFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    // Copy the files before clearing the input; resetting the input empties its live FileList.
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ''
    if (files.length === 0) return
    const before = useStore.getState()
    const ownerId = before.isAuthenticated && before.user && before.activeScope === before.user.id ? before.user.id : null
    if (!ownerId) {
      setShowSignInHint(true)
      return
    }
    const room = MAX_ATTACHMENTS_PER_ENTRY - before.draftPhotos.length
    if (room <= 0) {
      setPhotoError(`You already have the maximum of ${MAX_ATTACHMENTS_PER_ENTRY} photos for this entry.`)
      return
    }
    setPhotoError(null)
    setSaveError(null)
    setIsPreparingPhotos(true)
    try {
      const { photos, errors } = await preparePhotoSelection(files, room)
      const after = useStore.getState()
      const sameAccount = after.isAuthenticated && after.user?.id === ownerId && after.activeScope === ownerId
      if (!sameAccount) {
        revokePendingPhotos(photos)
        return
      }
      if (photos.length > 0) after.addDraftPhotos(photos)
      if (errors.length > 0) setPhotoError(errors[0])
    } finally {
      setIsPreparingPhotos(false)
    }
  }

  const handleSaveWithToast = async () => {
    if (busy) return
    setSaveError(null)
    const result = await handleSave()
    if (!result.ok) {
      if (result.error) setSaveError(result.error)
      return
    }
    setPhotoError(null)
    setShowSignInHint(false)
    setShowToast(true)
    setTimeout(() => setShowToast(false), 2000)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} className="animate-fade-up">

      <PhotoAnnouncement />

      <LetterBanner />

      {/* On this day */}
      {onThisDay && (
        <div style={{ padding: '10px 14px', background: 'var(--sage-light)', borderRadius: 14, border: '1px solid var(--sage)', cursor: 'pointer' }}
          onClick={() => useStore.getState().setSelectedEntry(onThisDay.id)}>
          <p style={{ fontSize: 10, fontWeight: 600, color: 'var(--sage-mid)', marginBottom: 3 }}>
            On this day · {new Date(onThisDay.createdAt).getFullYear()}
          </p>
          <p style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.5 }}>
            {onThisDay.subject || (onThisDay.content.length > 80 ? onThisDay.content.slice(0, 80) + '…' : onThisDay.content)}
          </p>
        </div>
      )}

      <MoodPetals selected={draftMood} onSelect={(m: MoodKey) => setDraftMood(m)} />

      {/* Subject */}
      <input type="text" placeholder="Title (optional)" className="composer-title"
        value={draftSubject} onChange={e => setDraftSubject(e.target.value)}
        disabled={isSaving}
        style={{ width: '100%', padding: '12px 16px', fontSize: 17, fontWeight: 600, color: 'var(--text)', outline: 'none' }}
        onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
        onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'}
      />

      {/* Content */}
      <div style={{ position: 'relative' }}>
        <textarea ref={textareaRef} className="journal-textarea"
          placeholder="What's on your heart today?"
          readOnly={isSaving}
          value={draftContent} onChange={e => setDraftContent(e.target.value)} />
        {words > 0 && (
          <span style={{ position: 'absolute', bottom: 10, right: 12, fontSize: 10, fontWeight: 700, color: 'var(--muted)' }}>
            {words}w
          </span>
        )}
      </div>

      {/* Word count goal progress */}
      {wordCountGoal > 0 && (
        <div className="goal-progress">
          <div className="goal-progress-head">
            <span className="goal-progress-label">Daily goal</span>
            <span className={`goal-progress-value ${goalProgress >= 1 ? 'is-complete' : ''}`}>
              {todayWords} / {wordCountGoal} words {goalProgress >= 1 ? '✓' : ''}
            </span>
          </div>
          <div className="goal-track">
            <div className="goal-fill" style={{ width: `${goalProgress * 100}%` }} />
          </div>
        </div>
      )}

      {/* Auto-detected tags */}
      {currentTags.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--muted)' }}>Auto-tagged:</span>
          {currentTags.map(tag => <TagPill label={tag} key={tag} />)}
        </div>
      )}

      {/* Bottom row: notebook + photos + time capsule */}
      <div className="composer-meta">
        {collections.length > 0 && (
          <div className="composer-notebooks">
            <span className="composer-meta-label" title="Notebook">
              <NotebookIcon size={14} strokeWidth={1.7} />
            </span>
            <button disabled={isSaving} onClick={() => setDraftCollection(null)}
              className={`glass-chip chip-sm ${draftCollectionId === null ? 'is-active' : ''}`}>
              None
            </button>
            {collections.map(c => (
              <button key={c.id} disabled={isSaving} onClick={() => setDraftCollection(c.id)}
                className={`glass-chip chip-sm ${draftCollectionId === c.id ? 'is-active' : ''}`}>
                {c.emoji} {c.name}
              </button>
            ))}
          </div>
        )}
        <div className="composer-tools">
          <button type="button" onClick={handlePhotoButton} disabled={busy}
            className={`glass-chip chip-sm photo-chip ${photoCount > 0 ? 'is-active' : ''}`}
            aria-label={photoCount > 0
              ? `Add photos (${photoCount} of ${MAX_ATTACHMENTS_PER_ENTRY} selected)`
              : 'Add photos'}
            data-testid="add-photos-button">
            <PhotoIcon size={13} strokeWidth={1.8} />
            <span>{isPreparingPhotos ? 'Preparing…' : photoCount > 0 ? `Photos ${photoCount}/${MAX_ATTACHMENTS_PER_ENTRY}` : 'Add photos'}</span>
          </button>
          <button type="button" disabled={isSaving} onClick={() => setShowCapsule(!showCapsule)}
            className={`glass-chip chip-sm capsule-chip ${draftTimeCapsuleDate ? 'is-rose' : ''}`}>
            <HourglassIcon size={12} strokeWidth={1.8} />
            <span className="capsule-label">{draftTimeCapsuleDate ? `Until ${draftTimeCapsuleDate}` : 'Time capsule'}</span>
          </button>
        </div>
      </div>
      <input ref={photoInputRef} type="file" accept="image/*" multiple
        style={{ display: 'none' }} tabIndex={-1} aria-hidden="true"
        data-testid="draft-photo-input" onChange={handlePhotoFiles} />

      {/* Sign-in hint for photo attachments */}
      {showSignInHint && !canAttachPhotos && (
        <div className="glass-inset photo-hint" role="status" data-testid="photo-signin-hint">
          <p>Photos need an account. Sign in and they’ll be stored privately with your journal and kept in sync across your devices.</p>
          <div className="photo-hint-actions">
            <button type="button" className="btn-secondary" onClick={() => { setShowSignInHint(false); setActiveTab('settings') }}>
              Sign in
            </button>
            <button type="button" className="photo-hint-dismiss" aria-label="Dismiss photo hint" onClick={() => setShowSignInHint(false)}>×</button>
          </div>
        </div>
      )}

      {/* Time capsule date picker */}
      {showCapsule && (
        <div className="glass-inset" style={{ padding: '12px 14px', borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
            <HourglassIcon size={14} strokeWidth={1.8} /> Lock until a future date
          </p>
          <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, lineHeight: 1.5 }}>
            This entry will be hidden until the date you choose.
          </p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="date" min={minDate} value={draftTimeCapsuleDate ?? ''} disabled={isSaving}
              onChange={e => setDraftTimeCapsuleDate(e.target.value || null)}
              style={{ flex: 1, padding: '9px 12px', outline: 'none' }}
              onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
              onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'}
            />
            {draftTimeCapsuleDate && (
              <button disabled={isSaving} onClick={() => { setDraftTimeCapsuleDate(null); setShowCapsule(false) }}
                className="btn-secondary" style={{ padding: '9px 12px', fontSize: 12 }}>
                Clear
              </button>
            )}
          </div>
        </div>
      )}

      {/* Selected photos (uploaded privately when saved) */}
      {(photoCount > 0 || photoError) && (
        <div className="composer-photos">
          <PendingPhotoTiles photos={draftPhotos} onRemove={(id) => { removeDraftPhoto(id); setPhotoError(null); setSaveError(null) }} disabled={isSaving} testId="draft-photos" />
          {photoCount > 0 && (
            <p className="photo-footnote">
              {isSaving
                ? 'Uploading photos privately…'
                : `${photoCount} of ${MAX_ATTACHMENTS_PER_ENTRY} photos · they upload privately when you save.`}
            </p>
          )}
          {photoError && <p className="photo-error" role="alert" data-testid="photo-error">{photoError}</p>}
        </div>
      )}

      {saveError && <p className="photo-error save-error" role="alert" data-testid="save-error">{saveError}</p>}

      <button className={`btn-primary ${isSaving ? 'saved' : ''}`} onClick={handleSaveWithToast} disabled={!canSave || isPreparingPhotos}>
        {isSaving
          ? (photoCount > 0 ? 'Uploading photos…' : 'Saving…')
          : isPreparingPhotos
            ? 'Preparing photos…'
            : draftTimeCapsuleDate ? 'Save and lock entry' : "Save today's entry"}
      </button>

      <SavedToast show={showToast} />
    </div>
  )
}
