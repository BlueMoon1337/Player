import { useMemo, useRef, useState } from 'react'
import { useSettings } from '../settings'
import { type Song, formatTime, sectionAbbrev, colorOf } from '../audio/types'
import { SONG_DRAG, hasSections, librarySongs, useLibrary } from '../library/store'
import {
  type SectionTimesEntry,
  copyText,
  differsFromSaved,
  forgetSectionTimes,
  recordSectionTimes,
  sectionsToText,
  useSectionTimes,
} from '../library/sectionTimes'
import { formatStart } from '../library/timeText'
import { confirmDialog } from './Ask'
import { Popover } from './Popover'
import { coverFallback } from '../audio/synth'

interface Props {
  /** The + it was opened from. */
  anchor: DOMRect
  /** Where the song goes, for the button's label. */
  setlistName: string
  position: number
  onAdd: (songId: string) => void
  onImport: () => void
  onClose: () => void
}

type Page =
  | { kind: 'home' }
  | { kind: 'songs'; title: string; artist?: string | null; album?: string | null }
  | { kind: 'albums' }
  | { kind: 'artists' }
  | { kind: 'song'; id: string }
  /** Section Times: the saved list, adding library songs to it, and one song's saved times. */
  | { kind: 'times' }
  | { kind: 'times-add' }
  | { kind: 'time'; id: string }

const UNKNOWN_ARTIST = 'Unknown Artist'
const UNKNOWN_ALBUM = 'Unknown Album'
const RECENT = 5

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

/** The group of songs with no artist (or album) given; one named "Unknown Pleasures" isn't it. */
const isUnknown = (name: string) => name === UNKNOWN_ARTIST || name === UNKNOWN_ALBUM

/** Alphabetical, with the "Unknown" group last. */
const byName = (a: string, b: string) => (isUnknown(a) ? 1 : 0) - (isUnknown(b) ? 1 : 0) || collator.compare(a, b)

/** The letter a name is filed under: accents dropped, digits and symbols under #. */
function letterOf(name: string) {
  const c = name.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().charAt(0).toUpperCase()
  return /[A-Z]/.test(c) ? c : '#'
}

interface Group {
  name: string
  songs: Song[]
}

function groupBy(songs: Song[], key: (s: Song) => string): Group[] {
  const groups = new Map<string, Song[]>()
  for (const s of songs) {
    const k = key(s)
    groups.set(k, [...(groups.get(k) ?? []), s])
  }
  return [...groups].map(([name, list]) => ({ name, songs: list })).sort((a, b) => byName(a.name, b.name))
}

const artistOf = (s: Song) => s.artist?.trim() || UNKNOWN_ARTIST
const albumOf = (s: Song) => s.album?.trim() || UNKNOWN_ALBUM

function Chevron() {
  return (
    <svg className="lp-chevron" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 5l7 7-7 7" />
    </svg>
  )
}

/** Rows with a letter heading wherever the first letter changes. */
function Lettered<T>({ items, name, row }: { items: T[]; name: (t: T) => string; row: (t: T) => JSX.Element }) {
  let last = ''
  return (
    <>
      {items.map((t, i) => {
        const l = letterOf(name(t))
        const head = l !== last
        last = l
        return (
          <div key={i}>
            {head && <div className="lp-letter">{l}</div>}
            {row(t)}
          </div>
        )
      })}
    </>
  )
}

/**
 * Playback's Library popover, opened from a + in the setlist: Songs, Albums and Artists, each
 * in alphabetical order, and the songs imported most recently. A song's page adds it to the setlist.
 */
export function LibraryPicker({ anchor, setlistName, position, onAdd, onImport, onClose }: Props) {
  // Section colours go by name (Settings ▸ Sections): re-drawn when one changes.
  useSettings()
  const lib = useLibrary()
  const saved = useSectionTimes()
  /** What a Section Times button last did ("Copied", "Added 3 songs"). */
  const [timesNote, setTimesNote] = useState<string | null>(null)
  const [pages, setPages] = useState<Page[]>([{ kind: 'home' }])
  const [query, setQuery] = useState<string | null>(null)
  const page = pages[pages.length - 1]
  const go = (p: Page) => {
    setTimesNote(null)
    // A search result opens its page (the search would otherwise stay in front of it).
    setQuery(null)
    setPages((ps) => [...ps, p])
  }
  const back = () => {
    setTimesNote(null)
    setPages((ps) => (ps.length > 1 ? ps.slice(0, -1) : ps))
  }

  const songs = useMemo(() => librarySongs(lib).sort((a, b) => collator.compare(a.title, b.title)), [lib])
  const albums = useMemo(() => groupBy(songs, albumOf), [songs])
  const artists = useMemo(() => groupBy(songs, artistOf), [songs])
  const recent = useMemo(
    () => songs.filter((s) => s.added).sort((a, b) => b.added! - a.added!).slice(0, RECENT),
    [songs],
  )

  /** The song whose page the last click opened: a second click right after it (a double-click) adds it. */
  const justOpened = useRef<string | null>(null)
  const songRow = (s: Song, sub = s.artist || s.album || `${s.key} · ${Math.round(s.bpm)} BPM`) => (
    <button
      key={s.id}
      className="lp-row lp-song"
      onClick={() => {
        justOpened.current = s.id
        go({ kind: 'song', id: s.id })
      }}
      title={`${s.title}: double-click to add, or drag it into the setlist`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SONG_DRAG, s.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
    >
      <img src={s.artwork} alt="" draggable={false} onError={coverFallback(s.title)} />
      <span className="lp-text">
        <span className="lp-name">{s.title}</span>
        <span className="lp-sub">{sub}</span>
      </span>
      <Chevron />
    </button>
  )

  const groupRow = (g: Group, kind: 'album' | 'artist') => {
    const artistsHere = new Set(g.songs.map(artistOf))
    const sub =
      kind === 'album' && artistsHere.size === 1 && !artistsHere.has(UNKNOWN_ARTIST)
        ? [...artistsHere][0]
        : `${g.songs.length} song${g.songs.length === 1 ? '' : 's'}`
    return (
      <button
        key={g.name}
        className={`lp-row lp-song ${kind === 'artist' ? 'lp-artist' : ''}`}
        onClick={() =>
          go({ kind: 'songs', title: g.name, [kind]: isUnknown(g.name) ? null : g.name })
        }
      >
        <img src={g.songs[0].artwork} alt="" draggable={false} onError={coverFallback(g.songs[0].title)} />
        <span className="lp-text">
          <span className="lp-name">{g.name}</span>
          <span className="lp-sub">{sub}</span>
        </span>
        <Chevron />
      </button>
    )
  }

  const savedFor = (id: string) => saved.find((e) => e.songId === id)

  /** A saved entry: its song's cover when the song is still in the library. */
  const timesRow = (e: SectionTimesEntry) => {
    const s = lib.songs[e.songId]
    return (
      <button key={e.songId} className="lp-row lp-song" onClick={() => go({ kind: 'time', id: e.songId })}>
        <img src={s?.artwork ?? ''} alt="" draggable={false} onError={coverFallback(e.title)} />
        <span className="lp-text">
          <span className="lp-name">{e.title}</span>
          <span className="lp-sub">
            {[e.artist, `${e.sections.length} section${e.sections.length === 1 ? '' : 's'}`, formatTime(e.duration)].filter(Boolean).join(' · ')}
            {!s && ' · not in the library'}
            {s && differsFromSaved(s) && ' · song changed'}
          </span>
        </span>
        <Chevron />
      </button>
    )
  }

  /** Library songs that can be added: they have sections of their own, and none saved yet. */
  const addable = songs.filter((s) => !savedFor(s.id))
  const addSongs = (list: Song[]) => {
    for (const s of list) recordSectionTimes(s)
    setTimesNote(`Added ${list.length === 1 ? `“${list[0].title}”` : `${list.length} songs`} to Section Times`)
  }

  let title = 'Library'
  let body: JSX.Element
  const q = query?.trim().toLowerCase()
  const onTimes = page.kind === 'times' || page.kind === 'times-add' || page.kind === 'time'
  if (q && onTimes) {
    title = 'Search'
    const found = [...saved]
      .filter((e) => [e.title, e.artist].some((t) => t.toLowerCase().includes(q)))
      .sort((a, b) => collator.compare(a.title, b.title))
    body = found.length ? <>{found.map(timesRow)}</> : <div className="lp-empty">No saved section times match “{query}”.</div>
  } else if (q) {
    title = 'Search'
    const found = songs.filter((s) => [s.title, s.artist, s.album].some((t) => t?.toLowerCase().includes(q)))
    body = found.length ? <>{found.map((s) => songRow(s))}</> : <div className="lp-empty">No songs match “{query}”.</div>
  } else if (page.kind === 'home') {
    body = (
      <>
        <div className="lp-group">
          {(
            [
              ['Songs', { kind: 'songs', title: 'Songs' }, songs.length],
              ['Albums', { kind: 'albums' }, albums.length],
              ['Artists', { kind: 'artists' }, artists.length],
              ['Section Times', { kind: 'times' }, saved.length],
            ] as const
          ).map(([label, to, count]) => (
            <button key={label} className="lp-row" onClick={() => go(to)}>
              <span className="lp-name">{label}</span>
              <span className="lp-count">{count}</span>
              <Chevron />
            </button>
          ))}
        </div>
        {recent.length > 0 && (
          <>
            <div className="lp-heading">Recent</div>
            <div className="lp-group">{recent.map((s) => songRow(s))}</div>
          </>
        )}
        {!songs.length && (
          <div className="lp-empty">
            The library is empty.
            <button className="small" onClick={onImport}>
              Import Songs…
            </button>
          </div>
        )}
      </>
    )
  } else if (page.kind === 'songs') {
    title = page.title
    const list = songs.filter(
      (s) =>
        (page.album === undefined || (page.album === null ? !s.album?.trim() : s.album?.trim() === page.album)) &&
        (page.artist === undefined || (page.artist === null ? !s.artist?.trim() : s.artist?.trim() === page.artist)),
    )
    body =
      page.album === undefined && page.artist === undefined ? (
        <Lettered items={list} name={(s) => s.title} row={(s) => songRow(s)} />
      ) : (
        <>{list.map((s) => songRow(s, page.album !== undefined ? s.artist || `${s.key} · ${Math.round(s.bpm)} BPM` : s.album || `${s.key} · ${Math.round(s.bpm)} BPM`))}</>
      )
  } else if (page.kind === 'albums') {
    title = 'Albums'
    body = <Lettered items={albums} name={(g) => g.name} row={(g) => groupRow(g, 'album')} />
  } else if (page.kind === 'artists') {
    title = 'Artists'
    body = <Lettered items={artists} name={(g) => g.name} row={(g) => groupRow(g, 'artist')} />
  } else if (page.kind === 'times') {
    title = 'Section Times'
    const list = [...saved].sort((a, b) => collator.compare(a.title, b.title))
    body = (
      <>
        <div className="lp-times-intro">
          <span>
            The section times of songs that came without an Ableton set, and any you add, kept for future reference: they stay when a song is
            deleted, and a song imported again by the same title can use them.
          </span>
          <button className="small" onClick={() => go({ kind: 'times-add' })}>
            + Add Songs…
          </button>
        </div>
        {timesNote && <div className="lp-times-note" role="status">{timesNote}</div>}
        {list.length ? (
          <Lettered items={list} name={(e) => e.title} row={timesRow} />
        ) : (
          <div className="lp-empty">No section times saved yet. Sections you add to a song with none are saved here, or add songs from the library.</div>
        )}
      </>
    )
  } else if (page.kind === 'times-add') {
    title = 'Add to Section Times'
    const withTimes = addable.filter(hasSections)
    body = (
      <>
        <div className="lp-times-intro">
          <span>
            {withTimes.length
              ? `${withTimes.length} song${withTimes.length === 1 ? '' : 's'} in the library with sections of ${withTimes.length === 1 ? 'its' : 'their'} own aren't saved yet.`
              : addable.length
                ? 'The songs not saved yet have no sections of their own (just “Song”).'
                : 'Every song in the library is saved.'}
          </span>
          {withTimes.length > 1 && (
            <button className="small" onClick={() => addSongs(withTimes)}>
              Add All {withTimes.length}
            </button>
          )}
        </div>
        {timesNote && <div className="lp-times-note" role="status">{timesNote}</div>}
        <Lettered
          items={addable}
          name={(s) => s.title}
          row={(s) => {
            const ok = hasSections(s)
            return (
              <div className="lp-row lp-song lp-add-row">
                <img src={s.artwork} alt="" draggable={false} onError={coverFallback(s.title)} />
                <span className="lp-text">
                  <span className="lp-name">{s.title}</span>
                  <span className="lp-sub">
                    {ok ? `${[s.artist, `${s.sections.length} sections`].filter(Boolean).join(' · ')}` : 'No sections of its own yet'}
                  </span>
                </span>
                <button className="small" disabled={!ok} title={ok ? `Save the section times of “${s.title}”` : 'Give it sections first (Song Settings ▸ Sections)'} onClick={() => addSongs([s])}>
                  Add
                </button>
              </div>
            )
          }}
        />
      </>
    )
  } else if (page.kind === 'time') {
    const e = savedFor(page.id)
    const s = lib.songs[page.id]
    title = e?.title ?? 'Section Times'
    body = e ? (
      <div className="lp-detail">
        {s && <img className="lp-cover lp-cover-small" src={s.artwork} alt="" draggable={false} onError={coverFallback(s.title)} />}
        <div className="lp-detail-title">{e.title}</div>
        <div className="lp-sub">
          {[e.artist, s ? null : 'Not in the library', `saved ${new Date(e.saved).toLocaleDateString()}`].filter(Boolean).join(' · ')}
        </div>
        <div className="lp-facts lp-facts-3">
          <span>
            <b>{e.sections.length}</b>Sections
          </span>
          <span>
            <b>{e.bpm ? Math.round(e.bpm * 10) / 10 : '—'}</b>BPM
          </span>
          <span>
            <b>{formatTime(e.duration)}</b>Length
          </span>
        </div>
        <div className="lp-times" role="list" aria-label="Saved section times">
          {e.sections.map((x, i) => (
            <div key={i} className="lp-time" role="listitem">
              <span className="lp-time-dot" style={{ background: colorOf(x) }} />
              <span className="lp-time-name">{x.name}</span>
              <span className="lp-time-at">{formatStart(x.start)}</span>
            </div>
          ))}
        </div>
        {s && differsFromSaved(s) && (
          <div className="lp-times-note">
            “{s.title}” has different sections now ({s.sections.length}).
            <button className="small" onClick={() => (recordSectionTimes(s), setTimesNote('Saved the song’s current sections'))}>
              Update from Song
            </button>
          </div>
        )}
        {timesNote && <div className="lp-times-note" role="status">{timesNote}</div>}
        <div className="lp-time-actions">
          <button
            className="small"
            onClick={() =>
              void copyText(sectionsToText(e.sections)).then(
                () => setTimesNote(`Copied ${e.sections.length} section times: paste them in Song Settings ▸ Sections`),
                (err: Error) => setTimesNote(`Couldn't copy: ${err.message}`),
              )
            }
          >
            Copy Times
          </button>
          <button
            className="small danger"
            onClick={async () => {
              const ok = await confirmDialog({
                title: `Remove “${e.title}” from Section Times?`,
                message: s ? 'The song keeps its sections; only the saved copy goes.' : 'The song isn’t in the library any more, so these times will be gone.',
                confirmLabel: 'Remove',
                danger: true,
              })
              if (!ok) return
              forgetSectionTimes(e.songId)
              back()
              setTimesNote(`Removed “${e.title}”`)
            }}
          >
            Remove
          </button>
        </div>
      </div>
    ) : (
      <div className="lp-empty">These section times were removed.</div>
    )
  } else {
    const s = lib.songs[page.id]
    title = s?.title ?? 'Song'
    body = s ? (
      <div className="lp-detail">
        <img className="lp-cover" src={s.artwork} alt="" draggable={false} onError={coverFallback(s.title)} />
        <div className="lp-detail-title">{s.title}</div>
        {(s.artist || s.album) && <div className="lp-sub">{[s.artist, s.album].filter(Boolean).join(' · ')}</div>}
        <div className="lp-facts">
          <span>
            <b>{s.key}</b>Key
          </span>
          <span>
            <b>{Math.round(s.bpm * 10) / 10}</b>BPM
          </span>
          <span>
            <b>
              {s.timeSig[0]}/{s.timeSig[1]}
            </b>
            Time
          </span>
          <span>
            <b>{formatTime(s.duration)}</b>Length
          </span>
        </div>
        {s.sections.length > 0 && (
          <div className="lp-sections" aria-label="Sections">
            {s.sections.map((sec) => (
              <span key={sec.id} title={sec.name} style={{ background: colorOf(sec) }}>
                {sectionAbbrev(sec.name)}
              </span>
            ))}
          </div>
        )}
        <div className="lp-song-times">
          {savedFor(s.id) ? (
            <button className="small" onClick={() => go({ kind: 'time', id: s.id })}>
              Section Times: saved{differsFromSaved(s) ? ' (changed since)' : ''} ›
            </button>
          ) : hasSections(s) ? (
            <button className="small" onClick={() => addSongs([s])}>
              Add to Section Times
            </button>
          ) : null}
        </div>
        <button className="lp-add" onClick={() => onAdd(s.id)}>
          Add to “{setlistName}”
        </button>
        <div className="lp-sub">At position {position + 1}</div>
      </div>
    ) : (
      <div className="lp-empty">This song is no longer in the library.</div>
    )
  }

  return (
    <Popover
      anchor={anchor}
      className="library-picker"
      onClose={onClose}
      onEscape={() => {
        if (query !== null) {
          setQuery(null)
          return true
        }
        if (pages.length > 1) {
          back()
          return true
        }
        return false
      }}
    >
      <header className="lp-head">
        <button
          className="lp-round"
          aria-label={pages.length > 1 || query !== null ? 'Back' : 'Close'}
          title={pages.length > 1 || query !== null ? 'Back' : 'Close'}
          onClick={() => (query !== null ? setQuery(null) : pages.length > 1 ? back() : onClose())}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {pages.length > 1 || query !== null ? <path d="M15 5l-7 7 7 7" /> : <path d="M6 6l12 12M18 6L6 18" />}
          </svg>
        </button>
        <h3>{title}</h3>
        <button
          className={`lp-round lp-search-btn ${query !== null ? 'on' : ''}`}
          aria-label="Search"
          title="Search the library"
          onClick={() => {
            if (query === null) setQuery('')
            else setQuery(null)
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6" />
            <path d="M15 15l5 5" />
          </svg>
        </button>
      </header>
      {query !== null && (
        <input
          autoFocus
          className="lp-search"
          type="search"
          placeholder={onTimes ? 'Saved section times: titles and artists' : 'Songs, artists and albums'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div
        className="lp-body"
        onClickCapture={(e) => {
          // The second click of a double-click lands on the page the first one opened, whatever is there.
          const id = justOpened.current
          justOpened.current = null
          if (!id || e.detail < 2) return
          e.stopPropagation()
          onAdd(id)
        }}
      >
        {body}
      </div>
    </Popover>
  )
}
