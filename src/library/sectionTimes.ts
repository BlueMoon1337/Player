/**
 * Section Times: a record of the sections given to songs that came without any (no Ableton set,
 * just the "Song" an import makes), kept for future reference. It outlives the songs themselves,
 * so a song imported again, or another version of it, can take the times from here, and any
 * saved song's times can be pasted into another one (Song Settings ▸ Sections ▸ Paste Times).
 *
 * Desktop: "Section Times.json" in the library folder. Web: this browser's local storage.
 * Also the plain-text form the sections are copied and pasted as: one per line, "00:12:345 Verse 1".
 */
import { useSyncExternalStore } from 'react'
import { type Section, type Song, uid } from '../audio/types'
import { desktop } from '../platform'
import { formatStart, parseStart } from './timeText'

export interface SavedSection {
  name: string
  start: number
  color?: string
}

export interface SectionTimesEntry {
  /** The song they were made for (it may since have been deleted). */
  songId: string
  title: string
  artist: string
  /** The song's length and tempo when saved, to tell versions apart. */
  duration: number
  bpm: number
  sections: SavedSection[]
  /** When last saved (ms since 1970). */
  saved: number
}

const WEB_KEY = 'player.sectionTimes'

let entries: SectionTimesEntry[] = []
/** 'failed': the file is there but couldn't be read, so nothing is written over it this session. */
let state: 'loading' | 'loaded' | 'failed' = 'loading'
let readError = ''
const listeners = new Set<() => void>()
let saveTimer: number | undefined
let dirty = false
/** Saves one at a time, in order, so an older list never lands after a newer one. */
let writing: Promise<void> = Promise.resolve()
let onError: ((text: string) => void) | null = null

const emit = () => {
  for (const l of listeners) l()
}

/** Where a failed save is reported. */
export function onSectionTimesError(cb: (text: string) => void) {
  onError = cb
}

/** Reads the saved times (once, at startup). A missing or unreadable file is an empty list. */
export async function loadSectionTimes(): Promise<void> {
  let raw: unknown = null
  try {
    raw = desktop ? await desktop.library.loadSectionTimes() : JSON.parse(localStorage.getItem(WEB_KEY) || 'null')
  } catch (e) {
    if (desktop) {
      state = 'failed'
      // Without Electron's "Error invoking remote method …: Error:" wrapping.
      readError = (e as Error).message.replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '')
      onError?.(`Couldn't read Section Times.json: ${readError}. Section times changed now won't be saved, so the file is left as it is.`)
      emit()
      return
    }
    raw = null // the web copy is unreadable: start again
  }
  // Anything saved meanwhile (before the file was read) is kept, ahead of what's read.
  const read = cleanEntries(raw)
  const ids = new Set(entries.map((e) => e.songId))
  entries = [...entries, ...read.filter((e) => !ids.has(e.songId))]
  state = 'loaded'
  emit()
  if (dirty) save()
}

function save() {
  dirty = true
  window.clearTimeout(saveTimer)
  if (state === 'loaded') saveTimer = window.setTimeout(() => void flushSectionTimes(), 500)
}

/** Writes any change now (before quitting). */
export function flushSectionTimes(): Promise<void> {
  window.clearTimeout(saveTimer)
  if (!dirty || state !== 'loaded') return writing
  dirty = false
  const data = { version: 1 as const, entries }
  if (!desktop) {
    try {
      localStorage.setItem(WEB_KEY, JSON.stringify(data))
    } catch (e) {
      onError?.(`Couldn't save the section times: ${(e as Error).message}`)
    }
    return writing
  }
  writing = writing.then(() =>
    desktop!.library.saveSectionTimes(data).catch((e: Error) => onError?.(`Couldn't save the section times: ${e.message}`)),
  )
  return writing
}

if (!desktop) window.addEventListener('pagehide', () => void flushSectionTimes())

/** Keeps only well-formed entries (the file can be edited by hand). */
export function cleanEntries(raw: unknown): SectionTimesEntry[] {
  const list = (raw as { entries?: unknown } | null)?.entries
  if (!Array.isArray(list)) return []
  const out: SectionTimesEntry[] = []
  for (const e of list as Record<string, unknown>[]) {
    if (!e || typeof e.songId !== 'string' || typeof e.title !== 'string' || !Array.isArray(e.sections)) continue
    // One entry a song (a hand-edited file could have two): the first, the most recent, is kept.
    if (out.some((x) => x.songId === e.songId)) continue
    const sections = cleanSections(e.sections)
    if (!sections.length) continue
    out.push({
      songId: e.songId,
      title: e.title,
      artist: typeof e.artist === 'string' ? e.artist : '',
      duration: typeof e.duration === 'number' && Number.isFinite(e.duration) ? e.duration : 0,
      bpm: typeof e.bpm === 'number' && Number.isFinite(e.bpm) ? e.bpm : 0,
      sections,
      saved: typeof e.saved === 'number' ? e.saved : 0,
    })
  }
  return out
}

function cleanSections(list: unknown[]): SavedSection[] {
  const out: SavedSection[] = []
  for (const s of list as Record<string, unknown>[]) {
    if (!s || typeof s.name !== 'string' || !s.name.trim() || typeof s.start !== 'number' || !Number.isFinite(s.start) || s.start < 0) continue
    out.push({ name: s.name.trim().slice(0, 60), start: s.start, ...(typeof s.color === 'string' ? { color: s.color } : {}) })
  }
  return out.sort((a, b) => a.start - b.start)
}

/** The saved times, most recently saved first. */
export function sectionTimes(): SectionTimesEntry[] {
  return entries
}

export function useSectionTimes(): SectionTimesEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => entries,
  )
}

export function savedTimesFor(songId: string): SectionTimesEntry | undefined {
  return entries.find((e) => e.songId === songId)
}

/** A section list as it's saved and copied: names, starts and chosen colors (not cuts or fades). */
export function savedSections(sections: Section[]): SavedSection[] {
  // As they read back from the file (cleanSections), so a saved song compares equal to itself.
  return cleanSections(sections.map((s) => ({ name: s.name, start: Math.round(s.start * 1000) / 1000, ...(s.color ? { color: s.color } : {}) })))
}

/** A saved song renamed (or its tempo changed): its entry follows, keeping its times. */
export function refreshSavedInfo(song: Song) {
  const e = savedTimesFor(song.id)
  if (!e || (e.title === song.title && e.artist === (song.artist ?? '') && e.bpm === song.bpm)) return
  entries = entries.map((x) => (x === e ? { ...e, title: song.title, artist: song.artist ?? '', bpm: song.bpm } : x))
  emit()
  save()
}

/** Saves (or updates) a song's section times. */
export function recordSectionTimes(song: Song, sections: Section[] = song.sections) {
  const entry: SectionTimesEntry = {
    songId: song.id,
    title: song.title,
    artist: song.artist ?? '',
    duration: Math.round(song.duration * 1000) / 1000,
    bpm: song.bpm,
    sections: savedSections(sections),
    saved: Date.now(),
  }
  const old = savedTimesFor(song.id)
  if (old && JSON.stringify({ ...old, saved: 0 }) === JSON.stringify({ ...entry, saved: 0 })) return
  entries = [entry, ...entries.filter((e) => e.songId !== song.id)]
  emit()
  save()
}

/**
 * Whether a song's sections are other than the times saved for it, and could replace them (none
 * saved: false). A song taken back to no sections (just the "Song" an import gives) doesn't count:
 * updating from it would lose the saved times.
 */
export function differsFromSaved(song: Song, sections: Section[] = song.sections): boolean {
  const entry = savedTimesFor(song.id)
  const none = !sections.length || (sections.length === 1 && /^(song|start)$/i.test(sections[0].name.trim()))
  return !!entry && !none && JSON.stringify(savedSections(sections)) !== JSON.stringify(entry.sections)
}

export function forgetSectionTimes(songId: string) {
  if (!savedTimesFor(songId)) return
  entries = entries.filter((e) => e.songId !== songId)
  emit()
  save()
}

/**
 * "Way Maker (Live)" and "way maker - live" are the same title, as are "10,000 Reasons" and
 * "10000 Reasons". Letters of any script count ("주님의 영광", "Слава").
 */
export function sameTitle(a: string, b: string): boolean {
  const norm = (t: string) =>
    t
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/(?<=\d)[,.'’](?=\d{3}\b)/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  return norm(a) !== '' && norm(a) === norm(b)
}

/**
 * Saved times from another song with this song's title (and artist, when both have one): the one
 * closest in length first. Its own entry isn't one.
 */
export function matchesFor(song: Song): SectionTimesEntry[] {
  return entries
    .filter(
      (e) =>
        e.songId !== song.id &&
        sameTitle(e.title, song.title) &&
        (!e.artist.trim() || !song.artist?.trim() || sameTitle(e.artist, song.artist)),
    )
    .sort((a, b) => Math.abs(a.duration - song.duration) - Math.abs(b.duration - song.duration))
}

/**
 * The saved times to offer a song with no sections: its own, else the closest in length of another
 * song's with its title. Times that all start past its end (a much shorter version) are passed over.
 */
export function timesToOffer(song: Song): SectionTimesEntry | undefined {
  const own = savedTimesFor(song.id)
  return [...(own ? [own] : []), ...matchesFor(song)].find((m) => sectionsForSong(song, m.sections).sections.length)
}

// ---------------------------------------------------------------- copy and paste

/** One line per section: "00:12:345 Verse 1". */
export function sectionsToText(sections: SavedSection[]): string {
  return sections.map((s) => `${formatStart(s.start)} ${s.name}`).join('\n')
}

/**
 * Reads a pasted list of section times, a line each, time first or last: "00:12:345 Verse 1",
 * "0:12.3 - Verse 1", "Verse 1: 0:12", "1. Chorus 1:05". Lines without a time are skipped.
 */
const CLOCK = /(?<![\d:.])(\d{1,3}:\d{1,2}(?:[:.]\d{1,3})?)(?![\d:])/g

/** A name in quotes, as a spreadsheet's CSV writes it: "Verse 1" → Verse 1. */
const unquote = (name: string) => name.replace(/^["“”](.*)["“”]$/, '$1').trim()

export function parseSectionsText(text: string): SavedSection[] {
  const time = String.raw`(\d{1,3}:\d{1,2}(?:[:.]\d{1,3})?|\d+(?:\.\d+)?s?)`
  const before = new RegExp(String.raw`^${time}\s*(?:[-–—:|\t,;]\s*|\s+)(.+)$`)
  // After a name, a bare number is part of it ("Chorus 2"), unless it has a decimal point or "s".
  const timeAfter = String.raw`(\d{1,3}:\d{1,2}(?:[:.]\d{1,3})?|\d+\.\d+s?|\d+s)`
  const after = new RegExp(String.raw`^(.+?)\s*(?:[-–—:|@\t,;]\s*|\s+)${timeAfter}$`)
  const out: SavedSection[] = []
  // Lines end in \n, \r\n or (from some older Mac apps) \r alone.
  for (const raw of text.split(/\r\n?|\n/)) {
    // Bullets and list numbers ("-", "•", "3.", "3)") aren't part of it.
    const line = raw.replace(/^\s*(?:[-*•]|\d{1,2}[.)](?=\s))\s*/, '').trim()
    if (!line) continue
    let t: number | null = null
    let name = ''
    // A clock time ("0:12", "01:02:345") anywhere in the line is the start, whatever numbers are
    // around it: "1 Intro 0:00" is a numbered list, and "0:45 - 1:10 Chorus" a range from 0:45.
    const clock = [...line.matchAll(CLOCK)]
    if (clock.length) {
      t = parseStart(clock[0][1])
      name = line
        .replace(CLOCK, ' ')
        // Brackets the time was in: "[0:20] Verse 1", "Verse 1 (0:20)".
        .replace(/[([{]\s*[)\]}]/g, ' ')
        .replace(/^\s*\d{1,2}[.)]?\s+(?=\S)/, '')
        // Punctuation left on its own where a time was: "Intro - 0:00." → "Intro".
        .replace(/(^|\s)[.,;]+(?=\s|$)/g, ' ')
        .replace(/^[\s:–—|@\t,;-]+|[\s:–—|@\t,;-]+$/g, '')
        .replace(/\s+/g, ' ')
      name = unquote(name)
      if (t !== null && name) out.push({ name: name.slice(0, 60), start: t })
      continue
    }
    let m = before.exec(line)
    if (m) {
      t = parseStart(m[1].replace(/s$/, ''))
      name = m[2]
    }
    if (t === null && (m = after.exec(line))) {
      t = parseStart(m[2].replace(/s$/, ''))
      name = m[1]
    }
    name = unquote(name.replace(/[\s:–—|,;-]+$/, '').trim())
    if (t !== null && name) out.push({ name: name.slice(0, 60), start: t })
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * Pasted times as a song's sections: those past its end left out, one at each time, and the first
 * at the start of the song (an Intro added before a later first one). `dropped`: how many were
 * past the end or doubled.
 */
export function sectionsForSong(song: Song, pasted: SavedSection[]): { sections: Section[]; dropped: number } {
  const latest = song.duration - 0.1
  const sections: Section[] = []
  let dropped = 0
  for (const s of pasted) {
    if (s.start > latest || sections.some((x) => Math.abs(x.start - s.start) < 0.05)) {
      dropped++
      continue
    }
    sections.push({ id: uid('sec'), name: s.name, start: s.start, ...(s.color ? { color: s.color } : {}) })
  }
  sections.sort((a, b) => a.start - b.start)
  if (sections.length && sections[0].start > 0) {
    if (sections[0].start < 0.05 || /^intro\b/i.test(sections[0].name)) sections[0].start = 0
    else sections.unshift({ id: uid('sec'), name: 'Intro', start: 0 })
  }
  return { sections, dropped }
}

// ---------------------------------------------------------------- clipboard

export async function copyText(text: string): Promise<void> {
  if (desktop) return desktop.clipboard.writeText(text)
  if (!navigator.clipboard?.writeText) throw new Error('this browser doesn’t let pages copy')
  await navigator.clipboard.writeText(text)
}

export async function pasteText(): Promise<string> {
  if (desktop) return desktop.clipboard.readText()
  // Some browsers don't let a page read the clipboard at all, or only when allowed.
  if (!navigator.clipboard?.readText) throw new Error('this browser doesn’t let pages read the clipboard; paste from a saved song instead, or use the desktop app')
  try {
    return await navigator.clipboard.readText()
  } catch {
    throw new Error('the browser didn’t allow it (allow Player to see the clipboard, then try again)')
  }
}
