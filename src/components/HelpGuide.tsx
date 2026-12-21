import { useState } from 'react'
import type { ReactNode } from 'react'
import { BloomIcon, HeartIcon, NotebookIcon, PagesIcon, PencilIcon, SunIcon } from './Icons'

interface Section {
  icon: ReactNode
  title: string
  items: { tip: string; detail: string }[]
}

const SECTIONS: Section[] = [
  {
    icon: <PencilIcon size={12} strokeWidth={1.9} />,
    title: 'Writing your entries',
    items: [
      { tip: 'Give it a title', detail: 'The little title field at the top is optional but it makes your entries so much easier to find later. Even just a few words like "rough day" or "something good happened" works.' },
      { tip: 'Pick a mood first', detail: 'Tap one of the six mood petals before you write -- joyful, calm, sad, loved, fired up, or dreamy. It colors your garden and helps you see patterns over time.' },
      { tip: 'Formatting while writing', detail: 'You can format as you write: ** for bold, * for italic, __ to underline, > for quote and --- for divider. Renders beautifully when you read it back.' },
      { tip: 'Word goal', detail: 'Set a daily word goal in the You tab and a little progress bar shows up as you write. Even 50 words a day adds up to something real.' },
      { tip: 'Add photos', detail: 'Tap Add photos before saving to attach up to 4 pictures to an entry. They\'re resized on your device, stored privately with your account, and show as thumbnails you can tap to open. Photos need you to be signed in.' },
      { tip: 'Time capsule', detail: 'Tap the hourglass button before saving to lock an entry until a future date. It stays hidden -- along with any photos -- until then, like a letter to your future self.' },
      { tip: 'Assign a notebook', detail: 'If you have notebooks set up, you can assign the entry to one before saving. Great for keeping dreams, gratitude, or work thoughts separate.' },
    ]
  },
  {
    icon: <PagesIcon size={12} strokeWidth={1.9} />,
    title: 'Your entries',
    items: [
      { tip: 'Open an entry', detail: 'Just tap any card to open and read it in full.' },
      { tip: 'Heart it', detail: 'Tap the little heart on any card to favorite it. Then filter with the Favorites button at the top.' },
      { tip: 'Edit or delete', detail: 'Open an entry and scroll to the bottom -- you\'ll see Edit and Delete buttons there.' },
      { tip: 'Close the entry', detail: 'Either tap the × button, tap outside the card, or grab the little bar at the top and drag it down.' },
      { tip: 'Filter by date', detail: 'Tap the calendar button to filter entries by last 7 days, 30 days, 90 days, or pick a custom range.' },
      { tip: 'Search', detail: 'The search bar at the top finds entries by words in the content, title, or tags.' },
    ]
  },
  {
    icon: <NotebookIcon size={12} strokeWidth={1.9} />,
    title: 'Notebooks',
    items: [
      { tip: 'Create a notebook', detail: 'Go to Entries, tap "+ notebook", give it an emoji and a name. Think of them like folders -- Dreams, Gratitude, Rants, whatever you want.' },
      { tip: 'Assign entries', detail: 'When writing, tap the notebook row to assign the entry to a notebook before saving.' },
      { tip: 'Filter by notebook', detail: 'In Entries, tap any notebook name in the filter row to see only those entries.' },
    ]
  },
  {
    icon: <BloomIcon size={12} strokeWidth={1.9} />,
    title: 'Your garden',
    items: [
      { tip: 'Monthly view', detail: 'The default view shows this month as a calendar. Each day you write gets colored by your mood. Today has a little ring around it.' },
      { tip: 'Year in pixels', detail: 'Tap Year to see your entire year at a glance -- one tiny square per day, colored by mood. Swipe left to see past years.' },
      { tip: 'Word cloud', detail: 'Tap Words to see the words you write most often, sized by how frequently they appear.' },
      { tip: 'Stickers', detail: 'You earn stickers for milestones -- first entry, writing streaks, using all moods, writing late at night, and more. They show in the garden once you unlock them.' },
    ]
  },
  {
    icon: <SunIcon size={12} strokeWidth={1.9} />,
    title: 'Your space (settings)',
    items: [
      { tip: 'Your name', detail: 'Type your name in the profile section and the Write tab will greet you -- "Good morning, Ammu" -- based on the time of day.' },
      { tip: 'Themes', detail: 'Pick from Vanilla, Lavender, Ocean, Forest, or Peach. Each one has its own light and dark palette. Your choice is saved.' },
      { tip: 'Dark mode', detail: 'Tap the sun button in the header anytime, or toggle it in Settings. It remembers your preference.' },
      { tip: 'Daily reminder', detail: 'Set a time and the app will remind you to write when you open it around that hour.' },
      { tip: 'Weekly recap', detail: 'Every week you\'ll see a little summary of how you felt, how many words you wrote, and your streak.' },
      { tip: 'Back up your journal', detail: 'In Your data, download a Backup (.zip) to keep your entries and photos safe -- you can import it later to restore everything. Markdown is for reading anywhere and PDF is ready to print; both include your photos too.' },
      { tip: 'Import a backup', detail: 'Choose a .zip backup to merge entries and photos back in, or an older .json backup for text only. It won\'t create duplicates, and a backup with photos needs you to be signed in.' },
    ]
  },
  {
    icon: <HeartIcon size={12} strokeWidth={1.9} />,
    title: 'Little things worth knowing',
    items: [
      { tip: 'It works offline', detail: 'You can write entries even without internet. They save right here on this device, so your journal is always with you.' },
      { tip: 'Add to home screen', detail: 'Open the app in your browser, tap the share button, and choose "Add to Home Screen" -- it\'ll feel like a real app with its own icon.' },
      { tip: 'Streak celebrations', detail: 'Write every day to build your streak. Hit 7, 14, or 30 days in a row and confetti rains down the screen with a little vibration — your phone celebrating with you.' },
      { tip: 'Stickers', detail: 'You earn stickers for milestones — first entry (🌱), 3 day streak (🌿), 7 days (🌸), 14 days (🌺), 30 days (🌳), using all 6 moods (🎨), writing after midnight (🦉), writing before 7am (🐦), writing 500+ words in one entry (⚔️), and setting a time capsule (⏳).' },
    ]
  },
]

export function HelpGuide() {
  const [open, setOpen] = useState<string | null>(null)

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      <button
        onClick={() => setOpen(open ? null : 'open')}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'none', border: 'none', cursor: 'pointer', padding: 0, width: '100%' }}>
        <div>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', textAlign: 'left' }}>How to use this app</p>
          <p style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 600, textAlign: 'left' }}>Everything you need to know</p>
        </div>
        <span style={{ fontSize: 16, color: 'var(--muted)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>▾</span>
      </button>

      {open && (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {SECTIONS.map(section => (
            <div key={section.title}>
              <p style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--sage-mid)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>
                {section.icon} {section.title}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {section.items.map(item => (
                  <div key={item.tip} style={{ paddingLeft: 10, borderLeft: '2px solid var(--sage-light)' }}>
                    <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 2 }}>{item.tip}</p>
                    <p style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, lineHeight: 1.6 }}>{item.detail}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div style={{ marginTop: 4, padding: '12px 14px', background: 'var(--sage-light)', borderRadius: 12, border: '1px solid var(--sage)' }}>
            <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--sage-mid)', marginBottom: 4 }}>One more thing</p>
            <p style={{ fontSize: 11, color: 'var(--text)', fontWeight: 600, lineHeight: 1.6 }}>
              This app was made just for you, with a lot of love. Write freely, write honestly, write badly -- none of it has to be perfect. It's just yours.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
