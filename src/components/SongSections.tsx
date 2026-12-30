/**
 * Song Settings ▸ Sections, laid out like MultiTracks.com's section editor: each section's name
 * from a list and the time it starts (minutes:seconds:milliseconds), with ✕ to delete it.
 */
import { useEffect, useState } from 'react'
import type { Engine } from '../audio/engine'
import { FADE_DEFAULT, FADE_MAX, FADE_MIN, fadeOut, hasCuts, heardLength, playedLength, toHeard, toSong } from '../audio/arrangement'
import { nearestBar } from '../audio/grid'
import { type Song, colorOf, nameColor, sectionEnd, uid } from '../audio/types'
import { formatStart, parseStart } from '../library/timeText'
import { promptDialog, showContextMenu } from './Ask'
import { sectionColorItems } from './sectionColorMenu'
import { type SectionScope, ScopeBar } from './Timeline'
import { type MenuEntry, type MenuItem } from './Ask'
import {
  type SavedSection,
  copyText,
  differsFromSaved,
  matchesFor,
  recordSectionTimes,
  parseSectionsText,
  pasteText,
  savedSections,
  savedTimesFor,
  sectionsForSong,
  sectionsToText,
  timesToOffer,
  useSectionTimes,
} from '../library/sectionTimes'
import { useSettings } from '../settings'
import { hasSections } from '../library/store'

const numbered = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name} ${i + 1}`)

/** The names to choose from; a song's own names (from its file or typed in) are added to them. */
export const SECTION_CHOICES = [
  'Count In',
  'Intro',
  'Verse',
  ...numbered('Verse', 6),
  'Pre-chorus',
  ...numbered('Pre-chorus', 3),
  'Chorus',
  ...numbered('Chorus', 4),
  'Post-chorus',
  'Bridge',
  ...numbered('Bridge', 3),
  'Interlude',
  'Instrumental',
  'Turnaround',
  'Breakdown',
  'Solo',
  'Vamp',
  'Refrain',
  'Tag',
  'Outro',
  'Ending',
]

const CUSTOM = '\u0000custom'

export { formatStart, parseStart }

/** A start time you type into: applied when you leave the box or press Return. */
export function StartField({ value, disabled, onCommit }: { value: number; disabled?: boolean; onCommit: (t: number) => boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  const commit = () => {
    if (draft === null) return
    const t = parseStart(draft)
    const ok = t !== null && onCommit(t)
    setBad(!ok)
    if (ok) setDraft(null)
  }
  return (
    <input
      className={`sec-start ${bad ? 'bad' : ''}`}
      aria-label="Start time"
      value={draft ?? formatStart(value)}
      disabled={disabled}
      title={disabled ? 'The first section starts the song' : 'Minutes:seconds:milliseconds'}
      onChange={(e) => {
        setDraft(e.target.value)
        setBad(false)
      }}
      onBlur={() => {
        commit()
        setDraft(null)
        setBad(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        // Drops what's been typed; with nothing typed, Escape closes the window.
        if (e.key === 'Escape' && draft !== null) {
          e.stopPropagation()
          setDraft(null)
          setBad(false)
        }
      }}
    />
  )
}

/** A fade's length in seconds, typed in: applied when you leave the box or press Return. */
function FadeField({ value, onCommit }: { value: number; onCommit: (seconds: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = Number(draft.replace(',', '.'))
    if (Number.isFinite(n) && n > 0) onCommit(Math.max(FADE_MIN, Math.min(FADE_MAX, Math.round(n * 10) / 10)))
    setDraft(null)
  }
  return (
    <input
      className="sec-fade-len"
      aria-label="Fade out length in seconds"
      inputMode="decimal"
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape' && draft !== null) {
          e.stopPropagation()
          setDraft(null)
        }
      }}
    />
  )
}

export function SongSections({
  engine,
  song,
  loaded,
  edit,
  scope,
}: {
  engine: Engine
  song: Song
  loaded: boolean
  edit: (label: string, change: () => void, field?: string) => void
  scope?: SectionScope
}) {
  const sort = () => song.sections.sort((a, b) => a.start - b.start)
  const clash = (t: number, except?: string) => song.sections.some((s) => s.id !== except && Math.abs(s.start - t) < 0.05)
  const latest = song.duration - 0.1
  const fade = fadeOut(song)
  const saved = useSectionTimes()
  // Re-drawn when a section name's colour changes (here, in the timeline or in Settings).
  useSettings()
  /** What Copy / Paste Times last did, shown by the buttons. */
  const [clipNote, setClipNote] = useState<{ text: string; bad?: boolean } | null>(null)
  // It gives way after a few seconds, to what the saved times say.
  useEffect(() => {
    if (!clipNote) return
    const t = window.setTimeout(() => setClipNote(null), 6000)
    return () => window.clearTimeout(t)
  }, [clipNote])

  // A song with no sections of its own, with times saved for it (or another song by its title).
  const suggested = hasSections(song) ? undefined : timesToOffer(song)

  const saveTimes = (done: string) => {
    recordSectionTimes(song, song.sections)
    setClipNote({ text: done })
  }

  const copyTimes = async () => {
    try {
      await copyText(sectionsToText(savedSections(song.sections)))
      setClipNote({ text: `Copied ${song.sections.length} section time${song.sections.length === 1 ? '' : 's'}` })
    } catch (e) {
      setClipNote({ text: `Couldn't copy: ${(e as Error).message}`, bad: true })
    }
  }

  /** Replaces the sections with pasted (or saved) times; undoable. */
  const applyTimes = (pasted: SavedSection[], from: string) => {
    const { sections, dropped } = sectionsForSong(song, pasted)
    if (!sections.length) {
      setClipNote({ text: pasted.length ? `None of those times are within this song (${formatStart(song.duration).slice(0, 5)} long)` : `No section times found ${from}`, bad: true })
      return
    }
    edit('Paste Section Times', () => {
      song.sections = sections
    })
    setClipNote({
      text: `Pasted ${sections.length} section${sections.length === 1 ? '' : 's'} ${from}${dropped ? ` · ${dropped} past the song's end or at the same time left out` : ''}`,
    })
  }

  const pasteFromClipboard = async () => {
    let text: string
    try {
      text = await pasteText()
    } catch (e) {
      setClipNote({ text: `Couldn't read the clipboard: ${(e as Error).message}`, bad: true })
      return
    }
    applyTimes(parseSectionsText(text), 'from the clipboard')
  }

  const pasteMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const savedItem = (x: (typeof saved)[number]) => ({
      label: x.songId === song.id ? `${x.title} (saved for this song)` : x.artist ? `${x.title} · ${x.artist}` : x.title,
      hint: `${x.sections.length} · ${formatStart(x.duration).slice(0, 5)}`,
      onClick: () => applyTimes(x.sections, `from “${x.title}”`),
    })
    const own = savedTimesFor(song.id)
    const matches = matchesFor(song)
    const top = [...(own ? [own] : []), ...matches]
    const rest = saved.filter((x) => !top.includes(x))
    const others: MenuItem[] = rest.slice(0, 40).map(savedItem)
    if (rest.length > 40) others.push({ label: `${rest.length - 40} more: copy them from Library ▸ Section Times`, disabled: true })
    const items: MenuEntry[] = [{ label: 'From Clipboard', onClick: () => void pasteFromClipboard() }]
    if (top.length) items.push('separator', ...top.map(savedItem))
    if (others.length) items.push('separator', { label: top.length ? 'Other Saved Songs' : 'Saved Songs', submenu: others })
    if (!saved.length) items.push('separator', { label: 'No saved section times yet', disabled: true })
    const r = e.currentTarget.getBoundingClientRect()
    showContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault() {} }, items)
  }

  /** A new section halfway through the last one heard (on a bar), or at the playhead. */
  const add = (at?: number) => {
    let t = at
    if (t === undefined) {
      // Not a cut one: half of its music would come back with a new section in it.
      const i = song.sections.reduce((last, s, k) => (s.skip ? last : k), 0)
      const start = song.sections[i].start
      const mid = (start + sectionEnd(song, i)) / 2
      t = Math.max(start + 0.1, nearestBar(song, mid))
    }
    t = Math.min(latest, Math.max(0, t))
    if (clash(t)) {
      setClipNote({ text: `A section starts at ${formatStart(toHeard(song, t))} already`, bad: true })
      return
    }
    const used = new Set(song.sections.map((s) => s.name))
    const name = numbered('Verse', 9).find((n) => !used.has(n)) ?? 'Verse'
    edit(`Add Section “${name}”`, () => {
      song.sections.push({ id: uid('sec'), name, start: t! })
      sort()
    })
  }

  return (
    <div className="song-sections">
      {scope && <ScopeBar scope={scope} />}
      <div className="sec-list" role="list">
        {song.sections.map((s, i) => {
          const choices = SECTION_CHOICES.includes(s.name) ? SECTION_CHOICES : [s.name, ...SECTION_CHOICES]
          if (s.skip) {
            // Cut: its music is left out of this arrangement.
            return (
              <div key={s.id} className="sec-row cut" role="listitem" style={{ ['--c' as string]: colorOf(s) }}>
                <span className="sec-cut-name">{s.name}</span>
                <span className="sec-cut-note">Cut · {formatStart(sectionEnd(song, i) - s.start).slice(0, 5)} of music left out</span>
                <span className="dialog-actions-spacer" />
                <button className="small" onClick={() => edit(`Put Back “${s.name}”`, () => delete s.skip)}>
                  Put Back
                </button>
              </div>
            )
          }
          return (
            <div key={s.id} className="sec-row" role="listitem" style={{ ['--c' as string]: colorOf(s) }}>
              <button
                className="sec-color"
                title={`Color of every “${s.name}”${nameColor(s.name) ? '' : ' (automatic: by its kind)'}`}
                aria-label={`Color of ${s.name}`}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  showContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault() {} }, sectionColorItems(s.name))
                }}
              />
              <select
                className="sec-name"
                aria-label="Section"
                value={s.name}
                onChange={async (e) => {
                  let name: string | null = e.target.value
                  if (name === CUSTOM) {
                    name = await promptDialog({ title: 'Section Name', defaultValue: s.name, confirmLabel: 'OK', placeholder: 'Verse 1, Chorus, Vamp…' })
                  }
                  if (name && name !== s.name) edit('Rename Section', () => (s.name = name!))
                }}
              >
                {choices.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
                <option value={CUSTOM}>Other name…</option>
              </select>
              {/* As heard: cut sections before it aren't counted. */}
              <StartField
                value={toHeard(song, s.start)}
                disabled={i === 0}
                onCommit={(heard) => {
                  const t = toSong(song, heard)
                  if (t <= 0 || t > latest || clash(t, s.id)) return false
                  edit('Move Section', () => {
                    s.start = t
                    sort()
                  })
                  return true
                }}
              />
              {loaded && (
                <button className="sec-jump" title={`Play from ${s.name}`} onClick={() => engine.seek(s.start)}>
                  ▶
                </button>
              )}
              <span className="dialog-actions-spacer" />
              {fade?.section === s ? (
                <span className="sec-fade" title="The song fades out over the end of this section and stops there">
                  Fades out over
                  <FadeField value={s.fadeOut!} onCommit={(n) => n !== s.fadeOut && edit('Change Fade Out', () => (s.fadeOut = n))} />s
                  <button className="sec-fade-off" title="Remove the fade out" aria-label="Remove fade out" onClick={() => edit('Remove Fade Out', () => delete s.fadeOut)}>
                    ✕
                  </button>
                </span>
              ) : (
                <button
                  className="small sec-fade-btn"
                  title={`Fade out at the end of ${s.name}: the song stops there${fade ? ` (instead of at ${fade.section.name})` : ''}`}
                  onClick={() =>
                    edit(`Fade Out at “${s.name}”`, () => {
                      for (const x of song.sections) delete x.fadeOut
                      s.fadeOut = Math.min(FADE_DEFAULT, Math.max(1, sectionEnd(song, i) - s.start))
                    })
                  }
                >
                  Fade Out
                </button>
              )}
              {song.sections.filter((x) => !x.skip).length > 1 && (
                <button
                  className="sec-del"
                  title={`Cut ${s.name}: leave its music out (Put Back undoes it)`}
                  aria-label={`Cut ${s.name}`}
                  onClick={() => edit(`Cut “${s.name}”`, () => (s.skip = true))}
                >
                  ✕
                </button>
              )}
            </div>
          )
        })}
      </div>
      <div className="sec-actions sec-clip">
        {clipNote ? (
          <span className={`muted sec-clip-note ${clipNote.bad ? 'bad' : ''}`} role="status">
            {clipNote.text}
          </span>
        ) : suggested ? (
          <span className="sec-clip-note">
            <button className="small primary" title={`${suggested.sections.length} sections, saved ${new Date(suggested.saved).toLocaleDateString()}`} onClick={() => applyTimes(suggested.sections, `from “${suggested.title}”`)}>
              Use Saved Times{suggested.songId === song.id ? '' : ` from “${suggested.title}”`}
            </button>
          </span>
        ) : hasSections(song) && differsFromSaved(song) ? (
          <span className="sec-clip-note">
            <span className="muted">Different from the saved section times</span>{' '}
            <button className="small" title="Save these sections in Library ▸ Section Times, replacing the saved ones" onClick={() => saveTimes('Updated the saved section times')}>
              Update Section Times
            </button>
          </span>
        ) : savedTimesFor(song.id) ? (
          <span className="muted sec-clip-note">Saved in Library ▸ Section Times</span>
        ) : hasSections(song) ? (
          <span className="sec-clip-note">
            <button className="small" title="Keep these section times in Library ▸ Section Times, for future reference" onClick={() => saveTimes('Saved in Library ▸ Section Times')}>
              Add to Section Times
            </button>
          </span>
        ) : (
          <span className="muted sec-clip-note">Copy the times as text, or paste them from another song.</span>
        )}
        <button className="small" title="Copy the section times as text, a line each: “00:12:345 Verse 1”" onClick={() => void copyTimes()}>
          Copy Times
        </button>
        <button className="small" title="Replace these sections with times from the clipboard or a saved song" onClick={pasteMenu}>
          Paste Times ▾
        </button>
      </div>
      <div className="sec-actions">
        {(hasCuts(song) || fade) && (
          <span className="muted sec-length">
            Plays for {formatStart(playedLength(song)).slice(0, 5)} (
            {[
              hasCuts(song) && `${formatStart(song.duration - heardLength(song)).slice(0, 5)} cut`,
              fade && `fades out at the end of ${fade.section.name}`,
            ]
              .filter(Boolean)
              .join(', ')}
            )
          </span>
        )}
        <button className="small" onClick={() => add()}>
          + Add Section
        </button>
        {loaded && (
          <button className="small" onClick={() => add(engine.position)}>
            + Add at Playhead
          </button>
        )}
      </div>
    </div>
  )
}
