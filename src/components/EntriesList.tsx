import { useState } from 'react'
import { useStore } from '@/store/useStore'
import { EntryCard } from './EntryCard'
import { SearchBar } from './index'
import { BloomIcon, CalendarIcon, ChevronDownIcon, HeartIcon, PlusIcon } from './Icons'

const RANGE_LABELS: Record<string, string> = {
  all: 'All time',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
}

export function EntriesList() {
  const { collections, activeCollection, setActiveCollection, showFavoritesOnly, setShowFavoritesOnly, getFilteredEntries, searchQuery, setSearchQuery, dateFilter, setDateFilter, dateFilterFrom, setDateFilterFrom, dateFilterTo, setDateFilterTo, entries: allEntries } = useStore()
  const [showNewCollection, setShowNewCollection] = useState(false)
  const [showDateFilter, setShowDateFilter] = useState(false)
  const [newColName, setNewColName] = useState('')
  const [newColEmoji, setNewColEmoji] = useState('📓')
  const { addCollection } = useStore()
  const entries = getFilteredEntries()

  const handleAddCollection = () => {
    if (!newColName.trim()) return
    addCollection(newColName.trim(), newColEmoji)
    setNewColName(''); setNewColEmoji('📓'); setShowNewCollection(false)
  }

  const dateLabel = RANGE_LABELS[dateFilter] ?? `${dateFilterFrom ?? '…'} → ${dateFilterTo ?? '…'}`

  return (
    <div className="entries-view animate-fade-up">

      {/* Search and date range share one line; filters sit below. */}
      <div className="entries-search-row">
        <div className="entries-search">
          <SearchBar value={searchQuery} onChange={setSearchQuery} />
        </div>
        <div className="entries-date">
          <button type="button" onClick={() => setShowDateFilter(!showDateFilter)}
            className={`glass-chip date-chip ${dateFilter !== 'all' ? 'is-active' : ''}`}
            aria-expanded={showDateFilter} aria-haspopup="true">
            <CalendarIcon size={13} strokeWidth={1.8} />
            <span className="date-chip-label">{dateLabel}</span>
            <ChevronDownIcon size={12} strokeWidth={2} className={showDateFilter ? 'chevron open' : 'chevron'} />
          </button>

          {showDateFilter && (
            <div className="glass-popover date-popover">
              {(['all', '7d', '30d', '90d', 'custom'] as const).map(f => (
                <button key={f} onClick={() => { setDateFilter(f); if (f !== 'custom') setShowDateFilter(false) }}
                  className={`date-option ${dateFilter === f ? 'is-selected' : ''}`}>
                  {f === 'custom' ? 'Custom range' : RANGE_LABELS[f]}
                </button>
              ))}
              {dateFilter === 'custom' && (
                <div className="date-custom">
                  <input type="date" value={dateFilterFrom ?? ''} onChange={e => setDateFilterFrom(e.target.value || null)}
                    aria-label="From date" onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
                    onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'} />
                  <input type="date" value={dateFilterTo ?? ''} onChange={e => setDateFilterTo(e.target.value || null)}
                    aria-label="To date" onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
                    onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'} />
                  <button onClick={() => setShowDateFilter(false)} className="date-apply">Apply range</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Filter bar */}
      <div className="chip-row">
        <button onClick={() => { setShowFavoritesOnly(!showFavoritesOnly); setActiveCollection(null) }}
          className={`glass-chip ${showFavoritesOnly ? 'is-rose' : ''}`} aria-pressed={showFavoritesOnly}>
          <HeartIcon size={12} strokeWidth={1.9} fill={showFavoritesOnly ? 'currentColor' : 'none'} />
          Favorites
          <span className="chip-count">({allEntries.filter(e => e.isFavorite).length})</span>
        </button>
        <button onClick={() => { setActiveCollection(null); setShowFavoritesOnly(false) }}
          className={`glass-chip ${!activeCollection && !showFavoritesOnly ? 'is-active' : ''}`}
          aria-pressed={!activeCollection && !showFavoritesOnly}>
          All
        </button>
        {collections.map(c => (
          <button key={c.id} onClick={() => { setActiveCollection(c.id); setShowFavoritesOnly(false) }}
            className={`glass-chip ${activeCollection === c.id ? 'is-active' : ''}`}
            aria-pressed={activeCollection === c.id}>
            {c.emoji} {c.name}
            <span className="chip-count">({allEntries.filter(e => e.collectionId === c.id).length})</span>
          </button>
        ))}
        <button onClick={() => setShowNewCollection(!showNewCollection)}
          className={`glass-chip chip-add is-dashed ${showNewCollection ? 'is-active' : ''}`}
          title="New notebook" aria-label="New notebook" aria-expanded={showNewCollection}>
          <PlusIcon size={13} strokeWidth={2} />
        </button>
      </div>

      {/* New collection form */}
      {showNewCollection && (
        <div className="glass-inset new-collection">
          <input className="new-collection-emoji" value={newColEmoji} onChange={e => setNewColEmoji(e.target.value)}
            aria-label="Notebook emoji" maxLength={2} />
          <input className="new-collection-name" value={newColName} onChange={e => setNewColName(e.target.value)} placeholder="Notebook name"
            aria-label="Notebook name" onKeyDown={e => e.key === 'Enter' && handleAddCollection()}
            onFocus={e => e.currentTarget.style.borderColor = 'var(--sage)'}
            onBlur={e => e.currentTarget.style.borderColor = 'var(--border)'} />
          <button onClick={handleAddCollection} className="new-collection-add">Add</button>
          <button onClick={() => setShowNewCollection(false)} className="icon-btn new-collection-close" aria-label="Close notebook form">×</button>
        </div>
      )}

      {entries.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--muted)' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10, color: 'var(--sage-mid)' }}>
            <BloomIcon size={30} strokeWidth={1.5} />
          </div>
          <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>
            {showFavoritesOnly ? 'No favorites yet' : 'No entries yet'}
          </p>
          <p style={{ fontSize: 12, fontWeight: 500, marginTop: 4 }}>
            {showFavoritesOnly ? 'Tap the heart on an entry to keep it here.' : 'Start with a sentence about today.'}
          </p>
        </div>
      ) : (
        entries.map(e => <EntryCard key={e.id} entry={e} />)
      )}
    </div>
  )
}
