/**
 * Setlists & Library ▸ Section Times: every song's saved section times (Section Times.json),
 * kept for future reference. Each can be opened to read its times, copied, updated from its song
 * or removed; + Add Songs saves songs already in the library.
 */
import { useEffect, useMemo, useState } from 'react'
import { useSettings } from '../settings'
import { type Song, colorOf, formatTime } from '../audio/types'
import { coverFallback } from '../audio/synth'
import {
  type SectionTimesEntry,
  copyText,
  differsFromSaved,
  forgetSectionTimes,
  recordSectionTimes,
  sectionsToText,
  useSectionTimes,
} from '../library/sectionTimes'
import { hasSections, librarySongs, useLibrary } from '../library/store'
import { formatStart } from '../library/timeText'
import { confirmDialog } from './Ask'
import { desktop } from '../platform'

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export function SectionTimesView({ onClose }: { onClose: () => void }) {
  // Section colours go by name (Settings ▸ Sections): re-drawn when one changes.
  useSettings()
  const lib = useLibrary()
  const saved = useSectionTimes()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(null), 6000)
    return () => window.clearTimeout(t)
  }, [note])

  const q = query.trim().toLowerCase()
  const matches = (title: string, artist?: string) => !q || [title, artist].some((t) => t?.toLowerCase().includes(q))
  const list = useMemo(
    () => saved.filter((e) => matches(e.title, e.artist)).sort((a, b) => collator.compare(a.title, b.title)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saved, q],
  )
  const savedIds = new Set(saved.map((e) => e.songId))
  const addable = librarySongs(lib)
    .filter((s) => !savedIds.has(s.id) && matches(s.title, s.artist))
    .sort((a, b) => collator.compare(a.title, b.title))
  const ready = addable.filter(hasSections)

  const add = (songs: Song[]) => {
    for (const s of songs) recordSectionTimes(s)
    setNote(`Added ${songs.length === 1 ? `“${songs[0].title}”` : `${songs.length} songs`} to Section Times`)
  }
  const copy = (e: SectionTimesEntry) =>
    void copyText(sectionsToText(e.sections)).then(
      () => setNote(`Copied the times of “${e.title}”: paste them in Song Settings ▸ Sections ▸ Paste Times`),
      (err: Error) => setNote(`Couldn't copy: ${err.message}`),
    )
  const remove = async (e: SectionTimesEntry) => {
    const inLibrary = !!lib.songs[e.songId]
    const ok = await confirmDialog({
      title: `Remove “${e.title}” from Section Times?`,
      message: inLibrary ? 'The song keeps its sections; only the saved copy goes.' : 'The song isn’t in the library any more, so these times will be gone.',
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    forgetSectionTimes(e.songId)
    setNote(`Removed “${e.title}”`)
  }

  return (
    <section className="sl-main">
      <header className="sl-head">
        <h3>{adding ? 'Add to Section Times' : 'Section Times'}</h3>
        <input
          className="sl-search"
          type="search"
          placeholder={adding ? 'Search songs' : 'Search saved times'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!adding && (
          <span className="muted sl-sub">
            {saved.length} song{saved.length === 1 ? '' : 's'}
          </span>
        )}
        <span className="dialog-actions-spacer" />
        {adding && ready.length > 1 && (
          <button className="small" onClick={() => add(ready)}>
            Add All {ready.length}
          </button>
        )}
        <button className={`small ${adding ? 'primary' : ''}`} onClick={() => setAdding((a) => !a)}>
          {adding ? 'Done' : '+ Add Songs'}
        </button>
        <button className="dialog-close" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>

      <div className="sl-list st-list">
        {adding
          ? addable.map((s) => {
              const ok = hasSections(s)
              return (
                <div key={s.id} className="sl-row st-row">
                  <img src={s.artwork} alt="" draggable={false} onError={coverFallback(s.title)} />
                  <span className="sl-title">
                    {s.title}
                    {s.artist && <span className="sl-artist">{s.artist}</span>}
                  </span>
                  <span className="sl-meta">{ok ? `${s.sections.length} sections` : 'No sections yet'}</span>
                  <span className="sl-meta">{formatTime(s.duration)}</span>
                  <button
                    className="small"
                    disabled={!ok}
                    title={ok ? `Save the section times of “${s.title}”` : 'Give it sections first (Song Settings ▸ Sections)'}
                    onClick={() => add([s])}
                  >
                    + Add
                  </button>
                </div>
              )
            })
          : list.map((e) => {
              const song = lib.songs[e.songId]
              const changed = !!song && differsFromSaved(song)
              const isOpen = open === e.songId
              return (
                <div key={e.songId} className={`st-entry ${isOpen ? 'open' : ''}`}>
                  <div
                    className={`sl-row st-row ${isOpen ? 'selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    title={isOpen ? 'Hide its times' : 'Show its times'}
                    onClick={() => setOpen(isOpen ? null : e.songId)}
                    onKeyDown={(ev) => {
                      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === ev.currentTarget) {
                        ev.preventDefault()
                        setOpen(isOpen ? null : e.songId)
                      }
                    }}
                  >
                    <img src={song?.artwork ?? ''} alt="" draggable={false} onError={coverFallback(e.title)} />
                    <span className="sl-title">
                      {e.title}
                      {e.artist && <span className="sl-artist">{e.artist}</span>}
                      {!song && <span className="st-badge">Not in the library</span>}
                      {changed && <span className="st-badge changed">Song changed</span>}
                    </span>
                    <span className="sl-meta">
                      {e.sections.length} section{e.sections.length === 1 ? '' : 's'}
                    </span>
                    <span className="sl-meta">{formatTime(e.duration)}</span>
                    <span className="st-actions" onClick={(ev) => ev.stopPropagation()}>
                      {changed && (
                        <button
                          className="small"
                          title={`Save the sections “${e.title}” has now, replacing these`}
                          onClick={() => {
                            recordSectionTimes(song!)
                            setNote(`Updated “${e.title}” from the song`)
                          }}
                        >
                          Update
                        </button>
                      )}
                      <button className="small" title="Copy the times as text, a line each" onClick={() => copy(e)}>
                        Copy Times
                      </button>
                      <button className="sl-icon sl-trash" title="Remove from Section Times" aria-label={`Remove ${e.title}`} onClick={() => void remove(e)}>
                        ✕
                      </button>
                    </span>
                  </div>
                  {isOpen && (
                    <div className="st-times" role="list" aria-label={`Section times of ${e.title}`}>
                      {e.sections.map((x, i) => (
                        <span key={i} className="st-time" role="listitem">
                          <span className="lp-time-dot" style={{ background: colorOf(x) }} />
                          <span className="st-time-name">{x.name}</span>
                          <span className="st-time-at">{formatStart(x.start)}</span>
                        </span>
                      ))}
                      <span className="muted st-saved">
                        {e.bpm ? `${Math.round(e.bpm * 10) / 10} BPM · ` : ''}saved {new Date(e.saved).toLocaleDateString()}
                      </span>
                    </div>
                  )}
                </div>
              )
            })}
        {adding && !addable.length && <div className="sl-empty">{q ? 'No songs match.' : 'Every song in the library is saved.'}</div>}
        {!adding && !list.length && (
          <div className="sl-empty">
            {q ? (
              'No saved section times match.'
            ) : (
              <>
                No section times saved yet. Sections you give a song that came without any are saved here, or add songs from the library.
                <button className="small" onClick={() => setAdding(true)}>
                  + Add Songs
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <footer className="sl-foot">
        <span className="muted">
          {note ??
            (adding
              ? 'Saves each song’s sections as they are now · Songs with just “Song” need sections first'
              : `Kept ${desktop ? 'in Player Library/Section Times.json' : 'in this browser'}, even after a song is deleted · Click a song for its times · Paste them into a song in Song Settings ▸ Sections`)}
        </span>
      </footer>
    </section>
  )
}
