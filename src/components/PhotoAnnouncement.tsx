import { useState } from 'react'
import { PhotoIcon } from './Icons'

const HIDDEN_KEY = 'rm-photos-note-tucked-away'

function readHidden() {
  try { return localStorage.getItem(HIDDEN_KEY) === '1' } catch { return false }
}

/**
 * A tiny note announcing the photos option. Dismissible, like the letter —
 * it lives at the top of the Write tab in the same soft glass.
 */
export function PhotoAnnouncement() {
  const [hidden, setHidden] = useState(readHidden)

  if (hidden) return null

  const tuckAway = () => {
    try { localStorage.setItem(HIDDEN_KEY, '1') } catch {}
    setHidden(true)
  }

  return (
    <aside className="photo-note" aria-label="A little note about photos" data-testid="photo-note">
      <span className="photo-note-icon" aria-hidden="true">
        <PhotoIcon size={15} strokeWidth={1.8} />
      </span>
      <p className="photo-note-text">
        {'hey :) photos option is here. I couldnt delay it when you asked for it so, enjoy, and stay safe <3'}
      </p>
      <button
        type="button"
        className="photo-note-close"
        onClick={tuckAway}
        aria-label="Tuck this note away"
        title="Tuck this note away"
      >
        ×
      </button>
    </aside>
  )
}
