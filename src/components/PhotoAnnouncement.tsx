import { PhotoIcon } from './Icons'

/**
 * A tiny note announcing the photos option. Permanent for now (like the letter)
 * so it sits at the top of the Write tab in the same soft glass.
 */
export function PhotoAnnouncement() {
  return (
    <aside className="photo-note" aria-label="A little note about photos" data-testid="photo-note">
      <span className="photo-note-icon" aria-hidden="true">
        <PhotoIcon size={15} strokeWidth={1.8} />
      </span>
      <p className="photo-note-text">
        {'hey :) photos option is here. I couldnt delay it when you asked for it so, enjoy, and stay safe <3'}
      </p>
    </aside>
  )
}
