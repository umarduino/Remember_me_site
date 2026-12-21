import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EntryAttachment } from '@/types'
import type { PendingPhoto } from '@/lib/attachments'
import { useAttachmentUrls } from '@/hooks/useAttachmentUrls'
import { PhotoIcon } from './Icons'

function PhotoPlaceholder({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span className={`photo-placeholder ${className}`} role="img" aria-label={label}>
      <PhotoIcon size={18} strokeWidth={1.6} />
    </span>
  )
}

/**
 * Shows a private photo by resolving a short-lived signed URL. Never used for
 * sealed time capsules (callers must hide photos while an entry is locked).
 */
export function AttachmentImage({ path, alt, className = '' }: { path: string; alt: string; className?: string }) {
  const { urls, refresh } = useAttachmentUrls([path])
  const url = urls[path] ?? null
  const retriedRef = useRef(false)
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)

  useEffect(() => {
    retriedRef.current = false
    setBrokenUrl(null)
  }, [path])

  if (!url || brokenUrl === url) {
    return <PhotoPlaceholder label={alt} className={className} />
  }

  return (
    <img
      src={url}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => {
        if (!retriedRef.current) {
          retriedRef.current = true
          refresh()
          return
        }
        setBrokenUrl(url)
      }}
    />
  )
}

/** Local previews of photos the user picked but has not uploaded yet. */
export function PendingPhotoTiles({
  photos,
  onRemove,
  disabled = false,
  testId,
}: {
  photos: readonly PendingPhoto[]
  onRemove?: (localId: string) => void
  disabled?: boolean
  testId?: string
}) {
  if (photos.length === 0) return null
  return (
    <div className="photo-grid" data-testid={testId}>
      {photos.map((photo, index) => (
        <div className="photo-tile" key={photo.localId}>
          <img src={photo.previewUrl} alt={`Photo ${index + 1}: ${photo.name}`} draggable={false} />
          {onRemove && (
            <button
              type="button"
              className="photo-remove"
              aria-label={`Remove ${photo.name}`}
              disabled={disabled}
              onClick={() => onRemove(photo.localId)}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

/** Compact thumbnail strip for entry cards (only render when unlocked). */
export function EntryCardPhotos({ attachments }: { attachments: readonly EntryAttachment[] }) {
  if (!attachments || attachments.length === 0) return null
  return (
    <div className="entry-card-photos" data-testid="entry-card-photos" aria-hidden="true">
      {attachments.slice(0, 4).map(att => (
        <div className="entry-card-photo" key={att.id}>
          <AttachmentImage path={att.thumbPath} alt="" />
        </div>
      ))}
    </div>
  )
}

interface LightboxProps {
  attachments: readonly EntryAttachment[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
}

function PhotoLightbox({ attachments, index, onIndexChange, onClose }: LightboxProps) {
  const { urls, refresh } = useAttachmentUrls(attachments.map(a => a.path))
  const closeRef = useRef<HTMLButtonElement>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [timedOut, setTimedOut] = useState(false)
  const total = attachments.length
  const safeIndex = Math.max(0, Math.min(index, total - 1))
  const current = attachments[safeIndex]
  const url = current ? (urls[current.path] ?? null) : null

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowRight' && total > 1) {
        e.preventDefault()
        onIndexChange((safeIndex + 1) % total)
      } else if (e.key === 'ArrowLeft' && total > 1) {
        e.preventDefault()
        onIndexChange((safeIndex - 1 + total) % total)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [safeIndex, total, onClose, onIndexChange])

  useEffect(() => {
    setFailedUrl(null)
    setTimedOut(false)
    if (url) return
    const timer = setTimeout(() => setTimedOut(true), 7000)
    return () => clearTimeout(timer)
  }, [url, current?.path])

  if (!current) return null

  const showUnavailable = !!url && failedUrl === url
  const showTimeout = !url && timedOut
  const retry = () => {
    setFailedUrl(null)
    setTimedOut(false)
    refresh()
  }

  return (
    <div
      className="photo-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo ${safeIndex + 1} of ${total}: ${current.name}`}
      data-testid="photo-lightbox"
      onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) onClose() }}
      onTouchStart={e => e.stopPropagation()}
    >
      <div className="photo-lightbox-bar">
        <span className="photo-lightbox-count">{safeIndex + 1} / {total}</span>
        <button
          ref={closeRef}
          type="button"
          className="photo-lightbox-close"
          aria-label="Close photo"
          data-testid="lightbox-close"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="photo-lightbox-stage" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
        {total > 1 && (
          <button
            type="button"
            className="photo-lightbox-nav prev"
            aria-label="Previous photo"
            data-testid="lightbox-prev"
            onClick={() => onIndexChange((safeIndex - 1 + total) % total)}
          >
            ‹
          </button>
        )}

        {showUnavailable || showTimeout ? (
          <div className="photo-lightbox-message" role="status">
            <PhotoIcon size={26} strokeWidth={1.5} />
            <p>{showTimeout ? 'This photo is taking too long to load.' : 'This photo could not be shown right now.'}</p>
            <button type="button" className="btn-secondary" onClick={retry}>Try again</button>
          </div>
        ) : url ? (
          <img
            key={current.path}
            src={url}
            alt={current.name}
            className="photo-lightbox-img"
            draggable={false}
            onError={() => setFailedUrl(url)}
            onLoad={() => setTimedOut(false)}
          />
        ) : (
          <div className="photo-lightbox-message" role="status">
            <PhotoIcon size={26} strokeWidth={1.5} />
            <p>Loading photo…</p>
          </div>
        )}

        {total > 1 && (
          <button
            type="button"
            className="photo-lightbox-nav next"
            aria-label="Next photo"
            data-testid="lightbox-next"
            onClick={() => onIndexChange((safeIndex + 1) % total)}
          >
            ›
          </button>
        )}
      </div>

      <div className="photo-lightbox-caption">
        <span>{current.name}</span>
        {current.width > 0 && current.height > 0 && (
          <span className="photo-lightbox-dims">{current.width} × {current.height}</span>
        )}
      </div>
    </div>
  )
}

/**
 * Photo grid for reading an entry. Sealed time capsules pass `hidden` so their
 * photos are never rendered or requested.
 */
export function AttachmentGallery({ attachments, hidden = false }: { attachments: readonly EntryAttachment[]; hidden?: boolean }) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  useEffect(() => {
    if (hidden) setActiveIndex(null)
  }, [hidden])

  if (hidden || attachments.length === 0) return null

  return (
    <>
      <div className="photo-gallery" data-testid="entry-photos">
        {attachments.map((att, i) => (
          <button
            type="button"
            key={att.id}
            className="photo-gallery-tile"
            onClick={() => setActiveIndex(i)}
            aria-label={`Open photo ${i + 1} of ${attachments.length}: ${att.name}`}
            data-testid={`entry-photo-${i}`}
          >
            <AttachmentImage path={att.thumbPath} alt={`Photo ${i + 1}: ${att.name}`} />
          </button>
        ))}
      </div>
      {activeIndex !== null && createPortal(
        <PhotoLightbox
          attachments={attachments}
          index={activeIndex}
          onIndexChange={setActiveIndex}
          onClose={() => setActiveIndex(null)}
        />,
        document.body,
      )}
    </>
  )
}
