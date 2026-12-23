import { useState } from 'react'
import { AppMark, DownloadIcon, HeartIcon } from './Icons'

const APK_URL = 'https://www.mediafire.com/file/3kt5k9e1wi4x3r5/RememberMe-2.4.0.apk/file'
const HIDDEN_KEY = 'rm-letter-tucked-away'

function readHidden() {
  try { return localStorage.getItem(HIDDEN_KEY) === '1' } catch { return false }
}

/**
 * A handwritten-feeling letter from Umo, kept in the same glass as the rest
 * of the app. She can tuck it away and open it again from the little chip.
 */
export function LetterBanner() {
  const [hidden, setHidden] = useState(readHidden)

  if (hidden) {
    return (
      <button
        type="button"
        className="letter-open-chip"
        onClick={() => {
          try { localStorage.removeItem(HIDDEN_KEY) } catch {}
          setHidden(false)
        }}
      >
        <HeartIcon size={13} strokeWidth={1.8} />
        A letter from Umo
        <span>Read again</span>
      </button>
    )
  }

  const tuckAway = () => {
    try { localStorage.setItem(HIDDEN_KEY, '1') } catch {}
    setHidden(true)
  }

  return (
    <section className="letter-banner" aria-labelledby="letter-title">
      <button
        type="button"
        className="letter-close"
        onClick={tuckAway}
        aria-label="Tuck this letter away"
        title="Tuck this letter away"
      >
        ×
      </button>

      <div className="letter-head">
        <span className="letter-seal" aria-hidden="true">
          <AppMark size={42} />
        </span>
        <div className="letter-headings">
          <p className="letter-eyebrow">A letter from Umo</p>
          <h2 className="letter-title" id="letter-title">For Ammu</h2>
        </div>
      </div>

      <div className="letter-body">
        <p className="letter-salutation">Hello Ammu,</p>
        <p>
          I hope you're doing well. I don't mean to worry you. I just want to let you know that it's
          very very hard without you. My life has become very lifeless and I cry out my heart to
          sleep. I really need you. But I don't want to burden you. So I've been working on
          Remember Me to cope with this pain.
        </p>
        <p>
          I have successfully revived the project and now possess the full source code, making
          Remember Me immortal. I've also polished the overall look and feel and gave it a complete
          makeover. It now has a full liquid glass theme.
        </p>
        <p>
          The biggest update is that I coded Remember Me into an Android app, so it's easier for you
          to journal.
        </p>
        <p>
          Your entries should be completely intact across both because the database is the same.
          I'll be pushing new updates to the app whenever they're ready and you can easily update it.
        </p>
        <p>
          I put my heart and soul into this. I hate that it's done. I didn't want to stop working on
          it.
        </p>
        <p>
          Just be very safe. I miss you a lot and I'll keep missing you. Nothing will ever fill this
          gap.
        </p>
      </div>

      <div className="letter-rule" aria-hidden="true">
        <span />
        <HeartIcon size={11} strokeWidth={2} />
        <span />
      </div>
      <p className="letter-signature">Your Atlas, Umo, Moo.</p>

      <div className="letter-download">
        <div className="letter-download-head">
          <span className="letter-download-icon" aria-hidden="true">
            <DownloadIcon size={16} strokeWidth={1.9} />
          </span>
          <div>
            <p className="letter-download-title">Remember Me, in your pocket</p>
            <p className="letter-download-sub">The Android app</p>
          </div>
        </div>
        <a
          className="letter-download-btn"
          href={APK_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <DownloadIcon size={15} strokeWidth={2.1} />
          Download the APK
        </a>
        <p className="letter-download-meta">
          Version 2.4.0 · 92 MB · Android 7.0+
          <br />
          Same database as this site, so your entries stay with you.
        </p>
      </div>
    </section>
  )
}
