import { useEffect, useRef, useState } from 'react'
import React from 'react'
import { useStore } from '@/store/useStore'
import { useDeleteEntry } from '@/hooks/useSupabaseSync'
import { MOOD_MAP, MOODS } from '@/lib/constants'
import { countWords } from '@/lib/utils'
import { ClockIcon, HeartIcon, HourglassIcon, PencilIcon, PhotoIcon } from './Icons'
import { AttachmentGallery, AttachmentImage, PendingPhotoTiles } from './Attachments'
import { MAX_ATTACHMENTS_PER_ENTRY } from '@/lib/attachmentModel'
import { preparePhotoSelection, revokePendingPhotos } from '@/lib/attachments'
import { format } from 'date-fns'


function renderMarkdown(text: string): React.ReactNode[] {
  const lines = text.split('\n')
  return lines.map((line, i) => {
    // Divider
    if (line.trim() === '---') return <hr key={i} style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '8px 0' }} />
    // Blockquote
    if (line.startsWith('> ')) {
      const content = line.slice(2)
      return <blockquote key={i} style={{ borderLeft: '3px solid var(--sage)', paddingLeft: 12, margin: '4px 0', color: 'var(--muted)', fontStyle: 'italic', fontSize: 13 }}>{content}</blockquote>
    }
    // Inline formatting: bold, italic, underline
    const parts: React.ReactNode[] = []
    let remaining = line
    let key = 0
    while (remaining.length > 0) {
      const boldMatch = remaining.match(/^(.*?)\*\*(.+?)\*\*/)
      const italicMatch = remaining.match(/^(.*?)\*(.+?)\*/)
      const underlineMatch = remaining.match(/^(.*?)__(.+?)__/)
      const matches = [boldMatch, italicMatch, underlineMatch].filter(Boolean) as RegExpMatchArray[]
      if (matches.length === 0) { parts.push(<span key={key++}>{remaining}</span>); break }
      const first = matches.sort((a, b) => a[1].length - b[1].length)[0]
      if (first[1]) parts.push(<span key={key++}>{first[1]}</span>)
      if (first === boldMatch)      parts.push(<strong key={key++} style={{ fontWeight: 700 }}>{first[2]}</strong>)
      else if (first === italicMatch)   parts.push(<em key={key++}>{first[2]}</em>)
      else if (first === underlineMatch) parts.push(<u key={key++}>{first[2]}</u>)
      remaining = remaining.slice(first[1].length + first[0].length - first[1].length)
    }
    return <p key={i} style={{ margin: '2px 0', lineHeight: 1.8 }}>{parts}</p>
  })
}

export function EntryModal() {
  const handleDelete = useDeleteEntry()
  const { updateEntry } = useStore()

  // Drag to close
  const dragStartY = useRef<number | null>(null)
  const [dragY, setDragY] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)

  const onDragStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0].clientY
    setIsDragging(true)
  }
  const onDragMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null) return
    const dy = e.touches[0].clientY - dragStartY.current
    if (isFullscreen && dy > 0) setDragY(dy) // fullscreen: only allow drag down to exit
    else if (!isFullscreen) setDragY(dy)     // normal: allow both up and down
  }
  const onDragEnd = () => {
    if (isFullscreen) {
      if (dragY > 80) setIsFullscreen(false) // drag down exits fullscreen
    } else {
      if (dragY > 80) {
        cancelEditing()
        useStore.getState().setSelectedEntry(null)
      } else if (dragY < -60) {
        setIsFullscreen(true)
      }
    }
    setDragY(0)
    setIsDragging(false)
    dragStartY.current = null
  }
  const {
    entries, selectedEntryId, setSelectedEntry, toggleFavorite,
    editingEntryId, editContent, editSubject, editMood,
    editAttachments, editNewPhotos, editRemovedAttachments, isSavingEdit,
    startEditing, cancelEditing, setEditContent, setEditSubject, setEditMood,
    removeEditNewPhoto, removeEditAttachment, saveEdit,
    collections,
  } = useStore()
  const signedIn = useStore(s => !!(s.isAuthenticated && s.user && s.activeScope === s.user.id))

  const editPhotoInputRef = useRef<HTMLInputElement>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [isPreparingEditPhotos, setIsPreparingEditPhotos] = useState(false)

  const entry = entries.find(e => e.id === selectedEntryId)

  useEffect(() => {
    setEditError(null)
  }, [editingEntryId])

  // Mark time capsule as delivered once opened
  useEffect(() => {
    if (entry?.timeCapsuleDate && new Date(entry.timeCapsuleDate) <= new Date() && !entry.timeCapsuleDelivered) {
      updateEntry(entry.id, { timeCapsuleDelivered: true })
    }
  }, [entry?.id])

  if (!entry) return null

  const mood      = entry.mood ? MOOD_MAP[entry.mood] : null
  const isEditing = editingEntryId === entry.id
  const createdAt = new Date(entry.createdAt)
  const updatedAt = new Date(entry.updatedAt)
  const wasEdited = entry.updatedAt !== entry.createdAt
  const collection = collections.find(c => c.id === entry.collectionId)
  const capsuleLocked = !!entry.timeCapsuleDate && new Date(entry.timeCapsuleDate) > new Date()
  const editPhotoCount = editAttachments.length + editNewPhotos.length
  const editMaxedPhotos = editPhotoCount >= MAX_ATTACHMENTS_PER_ENTRY

  const handleEditPhotoButton = () => {
    if (isSavingEdit || isPreparingEditPhotos) return
    if (!signedIn) {
      setEditError('Sign in to add photos to an entry.')
      return
    }
    if (editMaxedPhotos) {
      setEditError(`You already have the maximum of ${MAX_ATTACHMENTS_PER_ENTRY} photos for this entry.`)
      return
    }
    setEditError(null)
    editPhotoInputRef.current?.click()
  }

  const handleEditPhotoFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    // Copy the files before clearing the input; resetting the input empties its live FileList.
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ''
    if (files.length === 0) return
    const before = useStore.getState()
    const ownerId = before.isAuthenticated && before.user && before.activeScope === before.user.id ? before.user.id : null
    const editingId = before.editingEntryId
    if (!ownerId || !editingId) return
    const room = MAX_ATTACHMENTS_PER_ENTRY - before.editAttachments.length - before.editNewPhotos.length
    if (room <= 0) {
      setEditError(`You already have the maximum of ${MAX_ATTACHMENTS_PER_ENTRY} photos for this entry.`)
      return
    }
    setEditError(null)
    setIsPreparingEditPhotos(true)
    try {
      const { photos, errors } = await preparePhotoSelection(files, room)
      const after = useStore.getState()
      const sameSession = after.isAuthenticated && after.user?.id === ownerId
        && after.activeScope === ownerId && after.editingEntryId === editingId
      if (!sameSession) {
        revokePendingPhotos(photos)
        return
      }
      if (photos.length > 0) after.addEditPhotos(photos)
      if (errors.length > 0) setEditError(errors[0])
    } finally {
      setIsPreparingEditPhotos(false)
    }
  }

  const handleSaveEdit = async () => {
    if (isSavingEdit || isPreparingEditPhotos) return
    setEditError(null)
    const result = await saveEdit()
    if (!result.ok && result.error) setEditError(result.error)
  }

  return (
    <div className="entry-overlay" style={{ alignItems: isFullscreen ? 'flex-start' : 'flex-end' }} onClick={e => { if (e.target === e.currentTarget) { cancelEditing(); setSelectedEntry(null) } }}>
      <div className="entry-modal" style={{
          transform: `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : 'all 0.35s var(--spring)',
          maxHeight: isFullscreen ? '100dvh' : '82%',
          minHeight: isFullscreen ? '100dvh' : '40%',
          borderRadius: isFullscreen ? '0' : '28px 28px 0 0',
          paddingTop: isFullscreen ? 'max(16px, env(safe-area-inset-top))' : '16px',
        }}>
        <div
          onTouchStart={onDragStart}
          onTouchMove={onDragMove}
          onTouchEnd={onDragEnd}
          style={{ width: 'calc(100% + 32px)', margin: '-16px -16px 0', padding: '14px 16px 12px', display: 'flex', justifyContent: 'center', alignItems: 'center', cursor: 'grab', touchAction: 'none' }}>
          <div style={{ width: 40, height: 5, borderRadius: 3, background: 'var(--border)' }} />
        </div>

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 14 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', lineHeight: 1.3 }}>
              {format(createdAt, 'EEEE, MMMM d yyyy')}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3, flexWrap: 'wrap' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
                <ClockIcon size={12} strokeWidth={1.8} /> {format(createdAt, 'h:mm a')}
              </span>
              {mood && (
                <span style={{ fontSize: 11, color: mood.color, fontWeight: 700, background: `${mood.color}22`, padding: '2px 8px', borderRadius: 20, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50% 50% 0 50%', background: mood.color, display: 'inline-block' }} />
                  {mood.label}
                </span>
              )}
              {collection && (
                <span style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, background: 'var(--cream-dark)', padding: '2px 7px', borderRadius: 20 }}>
                  {collection.emoji} {collection.name}
                </span>
              )}
              <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>{countWords(entry.content)}w</span>
              {wasEdited && <span style={{ fontSize: 10, color: 'var(--muted)', fontStyle: 'italic' }}>edited {format(updatedAt, 'MMM d')}</span>}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
            <button onClick={() => toggleFavorite(entry.id)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: entry.isFavorite ? 'var(--rose)' : 'var(--muted)', opacity: entry.isFavorite ? 1 : 0.55, padding: 0 }}>
              <HeartIcon size={19} strokeWidth={1.8} fill={entry.isFavorite ? 'currentColor' : 'none'} />
            </button>
            <button onClick={() => { cancelEditing(); setSelectedEntry(null) }}
              style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--sage-light)', border: 'none', cursor: 'pointer', fontSize: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
              ×
            </button>
          </div>
        </div>

        {isEditing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              {MOODS.map(m => (
                <button key={m.key} onClick={() => setEditMood(m.key)} style={{
                  display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 20,
                  border: `1.5px solid ${editMood === m.key ? m.color : 'var(--border)'}`,
                  background: editMood === m.key ? `${m.color}22` : 'var(--white)',
                  cursor: 'pointer', fontFamily: 'var(--font-ui)', fontSize: 12, fontWeight: 700, color: 'var(--text)',
                }}>
                  <span style={{ width: 10, height: 10, borderRadius: '50% 50% 0 50%', background: m.color, display: 'inline-block', flexShrink: 0 }} />
                  {m.label}
                </button>
              ))}
            </div>
            <input type="text" placeholder="Title (optional)" value={editSubject} onChange={e => setEditSubject(e.target.value)}
              style={{ width: '100%', padding: '9px 12px', border: '1.5px solid var(--border)', borderRadius: 11, fontFamily: 'var(--font-ui)', fontSize: 14, fontWeight: 700, color: 'var(--text)', background: 'var(--white)', outline: 'none' }}
              onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
              onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'} />
            <textarea value={editContent} onChange={e => setEditContent(e.target.value)}
              className="journal-textarea" style={{ minHeight: 120, resize: 'vertical' }} autoFocus />
            {(signedIn || editAttachments.length > 0 || editNewPhotos.length > 0) && (
              <div className="edit-photos" data-testid="edit-photos">
                <div className="edit-photos-head">
                  <span className="edit-photos-title"><PhotoIcon size={13} strokeWidth={1.8} /> Photos</span>
                  {signedIn && (
                    <button type="button" className="glass-chip chip-sm photo-chip" onClick={handleEditPhotoButton}
                      disabled={isSavingEdit || isPreparingEditPhotos}
                      data-testid="edit-add-photos-button">
                      <PhotoIcon size={12} strokeWidth={1.8} />
                      <span>{isPreparingEditPhotos ? 'Preparing…' : `Add photos (${editPhotoCount}/${MAX_ATTACHMENTS_PER_ENTRY})`}</span>
                    </button>
                  )}
                </div>
                {!signedIn && (
                  <p className="photo-footnote">Sign in to add or manage photos.</p>
                )}
                {editAttachments.length > 0 && !capsuleLocked && (
                  <div className="photo-grid" data-testid="edit-existing-photos">
                    {editAttachments.map((att, i) => (
                      <div className="photo-tile" key={att.id}>
                        <AttachmentImage path={att.thumbPath} alt={`Photo ${i + 1}: ${att.name}`} />
                        <button type="button" className="photo-remove"
                          aria-label={`Remove ${att.name} from this entry`}
                          disabled={isSavingEdit}
                          onClick={() => { setEditError(null); removeEditAttachment(att.id) }}>
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {capsuleLocked && editAttachments.length > 0 && (
                  <p className="photo-footnote">Photos stay hidden until this time capsule unlocks.</p>
                )}
                <PendingPhotoTiles photos={editNewPhotos}
                  onRemove={(id) => { setEditError(null); removeEditNewPhoto(id) }}
                  disabled={isSavingEdit} testId="edit-new-photos" />
                {editNewPhotos.length > 0 && (
                  <p className="photo-footnote">New photos upload when you save.</p>
                )}
                {editRemovedAttachments.length > 0 && (
                  <p className="photo-footnote">
                    {editRemovedAttachments.length} photo{editRemovedAttachments.length === 1 ? '' : 's'} will be removed when you save.
                  </p>
                )}
                <input ref={editPhotoInputRef} type="file" accept="image/*" multiple
                  style={{ display: 'none' }} tabIndex={-1} aria-hidden="true"
                  data-testid="edit-photo-input" onChange={handleEditPhotoFiles} />
              </div>
            )}
            {editError && <p className="photo-error" role="alert" data-testid="edit-photo-error">{editError}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => { setEditError(null); cancelEditing() }} className="btn-secondary" style={{ flex: 1 }} disabled={isSavingEdit}>Cancel</button>
              <button type="button" onClick={handleSaveEdit} className="btn-primary" style={{ flex: 2 }} disabled={!editContent.trim() || isSavingEdit || isPreparingEditPhotos}>
                {isSavingEdit ? (editNewPhotos.length > 0 ? 'Uploading photos…' : 'Saving…') : 'Save changes'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Time capsule unlock banner */}
            {entry.timeCapsuleDate && new Date(entry.timeCapsuleDate) <= new Date() && !entry.timeCapsuleDelivered && (
              <div style={{ padding: '12px 14px', background: 'var(--rose-light)', border: '1.5px solid var(--rose)', borderRadius: 12, marginBottom: 14, textAlign: 'center' }}>
                <span style={{ display: 'flex', justifyContent: 'center', color: 'var(--rose)', marginBottom: 6 }}>
                  <HourglassIcon size={22} strokeWidth={1.6} />
                </span>
                <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--rose)' }}>Your time capsule just unlocked!</p>
                <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, marginTop: 3 }}>
                  Written {new Date(entry.createdAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · opened today
                </p>
              </div>
            )}
            {entry.timeCapsuleDate && new Date(entry.timeCapsuleDate) > new Date() && (
              <div style={{ padding: '10px 14px', background: 'var(--cream-dark)', borderRadius: 12, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ display: 'flex', color: 'var(--rose)' }}>
                  <HourglassIcon size={16} strokeWidth={1.7} />
                </span>
                <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
                  Locked until {new Date(entry.timeCapsuleDate).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                </p>
              </div>
            )}
            {entry.subject && (
              <p style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)', marginBottom: 10, lineHeight: 1.3 }}>{entry.subject}</p>
            )}
            <div style={{ fontSize: 14, color: 'var(--text)', wordBreak: 'break-word', marginBottom: 14 }}>
              {renderMarkdown(entry.content)}
            </div>
            <AttachmentGallery attachments={entry.attachments ?? []} hidden={capsuleLocked} />
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => startEditing(entry.id)} className="btn-secondary" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <PencilIcon size={13} strokeWidth={1.8} /> Edit
              </button>
              <button onClick={() => { handleDelete(entry.id); setSelectedEntry(null) }}
                style={{ flex: 1, padding: '10px', background: 'var(--rose-light)', color: 'var(--rose)', border: 'none', borderRadius: 11, cursor: 'pointer', fontFamily: 'var(--font-ui)', fontSize: 13, fontWeight: 700 }}>
                Delete
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
