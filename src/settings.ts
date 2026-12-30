/**
 * App-wide settings (Settings ▸ General), modelled on Playback's General settings. Kept in this
 * browser profile's storage and read through useSettings() / getSettings().
 */
import { useSyncExternalStore } from 'react'
import { defaultTrackBus, entryOf, withoutEntry } from './audio/routing'
import { isSectionColor, sectionColor, sectionNameKey, setSectionNameColors } from './audio/types'

export type ClickSound = 'classic' | 'woodblock' | 'hihat' | 'beep'
/** Spoken section cues: off (the song's own Guide track gives them), or a language and voice. */
export type CueLanguage = 'off' | 'en-female' | 'en-male' | 'es' | 'pt' | 'fr'

export interface Settings {
  /**
   * Click and guide out output 1 (the left), everything else out output 2 (the right), on any
   * device; the bus routing in Settings ▸ Buses waits until it's off. On by default, as in Playback.
   */
  autoPan: boolean
  clickSound: ClickSound
  /** Spoken cues count the bar into each section: "Chorus, two, three, four". */
  countIntoSections: boolean
  /** Playing from the start of a section gives a bar of count-in, with the tracks fading in. */
  sectionPreroll: boolean
  cueLanguage: CueLanguage
  /** Each song keeps its own bus levels, mutes and solos. */
  songSpecificBuses: boolean
  /** Show a song's reference track (a stem named Reference / Original / Full Mix) in the mixer. */
  referenceTrack: boolean
  /** Bar and beat lines over the waveform, and section edits snap to bars. */
  waveformGrid: boolean
  /** The click meters flash on the beat instead of showing level. */
  metronomeVU: boolean
  /** Each song keeps its own master fader. */
  songSpecificMaster: boolean
  /** A song's faders start at 80% instead of 100% (unity). */
  faderDefault80: boolean
  /** No meters, and the playhead and waveform update less often. */
  powerSaver: boolean
  /** Send MIDI (start / stop / program changes) at all. */
  midiOut: boolean
  /** Settings ▸ Tracks: tracks routed to another bus than Playback's, by track name. */
  trackBuses: Record<string, string>
  /** Settings ▸ Buses: the output each bus goes to (Main 1/2 when not set). */
  busOutputs: Record<string, string>
  /** Settings ▸ Buses: buses given another name. */
  busNames: Record<string, string>
  /**
   * Section colours, by section name as first written ("Verse 1": "#2563eb"): every section with
   * that name, in every song and setlist (Settings ▸ Sections, or a section's Color).
   */
  sectionColors: Record<string, string>
  /** Buses given another colour than their own (right-click ▸ Bus Color, or Settings ▸ Buses), by bus id: "#2563eb". */
  busColors: Record<string, string>
  /**
   * Faders given another name (right-click ▸ Rename): a track by its own name, in every song;
   * the click's parts and the Cue by their channel ("@click", "@cues"…). Only the label changes:
   * routing still goes by the track's own name.
   */
  trackNames: Record<string, string>
  /**
   * Faders put on the left or right ('L' / 'R'; right-click ▸ Left / Right), by the same keys as
   * trackNames, and buses as "bus:<id>". With Auto Pan it's the output; without, the pan.
   */
  faderSides: Record<string, string>
  /** Random Countdown and Outro boxes at the ends of the song list, which play them in Lumen (desktop). */
  lumenBoxes: boolean
}

const DEFAULTS: Settings = {
  autoPan: true,
  clickSound: 'classic',
  countIntoSections: false,
  sectionPreroll: false,
  cueLanguage: 'off',
  songSpecificBuses: true,
  referenceTrack: true,
  waveformGrid: true,
  metronomeVU: false,
  songSpecificMaster: false,
  faderDefault80: false,
  powerSaver: false,
  midiOut: true,
  lumenBoxes: true,
  trackBuses: {},
  busOutputs: {},
  busNames: {},
  busColors: {},
  sectionColors: {},
  trackNames: {},
  faderSides: {},
}

export { entryOf, withoutEntry } from './audio/routing'

/** The choices a setting can have: one saved by another version of Player that this one doesn't know is left at its default. */
const CHOICES: Partial<Record<keyof Settings, readonly string[]>> = {
  clickSound: ['classic', 'woodblock', 'hihat', 'beep'] satisfies ClickSound[],
  cueLanguage: ['off', 'en-female', 'en-male', 'es', 'pt', 'fr'] satisfies CueLanguage[],
}

const KEY = 'player.prefs.v1'
const BUSES_PER_SONG_KEY = 'player.prefs.busesPerSong'

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}')
    const out = { ...DEFAULTS }
    for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      const v = saved[k]
      if (typeof v !== typeof DEFAULTS[k] || v === null || Array.isArray(v) !== Array.isArray(DEFAULTS[k])) continue
      if (CHOICES[k] && !CHOICES[k].includes(v)) continue
      // A table of names: only its string entries.
      ;(out as Record<string, unknown>)[k] =
        typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) : v
    }
    // Bus levels are kept per song by default (as in Playback): turned on once for settings saved
    // before that; Settings ▸ General can still turn it off.
    if (!localStorage.getItem(BUSES_PER_SONG_KEY)) {
      out.songSpecificBuses = true
      localStorage.setItem(BUSES_PER_SONG_KEY, '1')
      localStorage.setItem(KEY, JSON.stringify(out))
    }
    return out
  } catch {
    return { ...DEFAULTS }
  }
}

let settings = load()
setSectionNameColors(settings.sectionColors)
const listeners = new Set<() => void>()

export const getSettings = () => settings

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  if (settings[key] === value) return
  settings = { ...settings, [key]: value }
  if (key === 'sectionColors') setSectionNameColors(settings.sectionColors)
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    /* storage unavailable */
  }
  listeners.forEach((fn) => fn())
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => settings,
  )
}

const ADOPTED_KEY = 'player.prefs.sectionColorsAdopted'

/**
 * From versions where a colour was chosen for one section at a time: each name takes the colour
 * its sections were most often given (where none has been chosen for the name, and it isn't the
 * name's automatic one), so what was chosen before shows on every section of that name. Once for
 * each song and setlist: one that couldn't be read this time (in iCloud, on a drive not plugged
 * in, or imported later) is carried over when it can be, and a name set back to Automatic stays so.
 */
export function adoptSectionColors(groups: { id: string; sections: { name: string; color?: string }[] }[]) {
  let done: Set<string>
  let marked = false
  try {
    const raw = localStorage.getItem(ADOPTED_KEY)
    // "1": carried over once by 1.4.28, for everything there was then.
    marked = raw === '1'
    if (marked) done = new Set(groups.map((g) => g.id))
    else {
      const list: unknown = JSON.parse(raw || '[]')
      done = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [])
    }
  } catch {
    done = new Set()
  }
  const fresh = groups.filter((g) => !done.has(g.id))
  if (!fresh.length && !marked) return
  const counts = new Map<string, { name: string; colors: Map<string, number> }>()
  for (const s of fresh.flatMap((g) => g.sections)) {
    if (!isSectionColor(s.color) || !s.name.trim()) continue
    const c = s.color.toLowerCase()
    if (c === sectionColor(s.name)) continue
    const key = sectionNameKey(s.name)
    let e = counts.get(key)
    if (!e) counts.set(key, (e = { name: s.name.trim(), colors: new Map() }))
    e.colors.set(c, (e.colors.get(c) ?? 0) + 1)
  }
  const table = { ...settings.sectionColors }
  const have = new Set(Object.keys(table).map(sectionNameKey))
  for (const [key, e] of counts) {
    if (have.has(key)) continue
    table[e.name] = [...e.colors].sort((a, b) => b[1] - a[1])[0][0]
  }
  if (Object.keys(table).length !== Object.keys(settings.sectionColors).length) setSetting('sectionColors', table)
  for (const g of fresh) done.add(g.id)
  try {
    localStorage.setItem(ADOPTED_KEY, JSON.stringify([...done]))
  } catch {
    /* storage unavailable: carried over again next time, for names still without a colour */
  }
}

const WHOLE_NAMES_KEY = 'player.prefs.wholeNames'

/**
 * For tracks whose names were cut short until 1.4.35 ("Background V", audio/trackNames.ts): what
 * was chosen for the short name (its bus, another name, a side) goes to the whole ones, once for
 * each, so one put back to its default stays so. The short name's own entry goes, unless a track is
 * still called that.
 */
export function carryToWholeNames(renamed: { from: string; to: string }[], stillCalled: (name: string) => boolean) {
  let done: string[] = []
  try {
    const list: unknown = JSON.parse(localStorage.getItem(WHOLE_NAMES_KEY) || '[]')
    if (Array.isArray(list)) done = list.filter((x): x is string => typeof x === 'string')
  } catch {
    /* storage unavailable */
  }
  const carried = new Set(done)
  const fresh = [...new Map(renamed.map((r) => [r.to, r])).values()].filter((r) => !carried.has(r.to))
  if (!fresh.length) return
  for (const key of ['trackBuses', 'trackNames', 'faderSides'] as const) {
    let table = settings[key]
    const chosen = fresh.map((r) => ({ ...r, value: entryOf(table, r.from) }))
    for (const { from, to, value } of chosen) {
      if (value === undefined) continue
      // What the whole name has already, or gives by itself, needs no entry.
      const needless = entryOf(table, to) !== undefined || value === (key === 'trackBuses' ? defaultTrackBus(to) : key === 'trackNames' ? to : null)
      if (!needless) table = { ...table, [to]: value }
      if (!stillCalled(from)) table = withoutEntry(table, from)
    }
    setSetting(key, table)
  }
  try {
    localStorage.setItem(WHOLE_NAMES_KEY, JSON.stringify([...done, ...fresh.map((r) => r.to)]))
  } catch {
    /* storage unavailable: carried over again next time */
  }
}
