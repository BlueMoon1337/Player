/**
 * The song library and its setlists. Every song lives in the library (demos and imported songs);
 * a setlist is an ordered list of library songs, and the main window plays the current one.
 * Changes go through here so each is one undoable step (history.ts) and is saved: on desktop to
 * library.json in the library folder, on the web to this browser's storage.
 */
import { adoptSectionColors, carryToWholeNames } from '../settings'
import { useSyncExternalStore } from 'react'
import { demoSongs } from '../audio/synth'
import { wholeNames } from '../audio/trackNames'
import { type Section, type Song, uid } from '../audio/types'
import { desktop } from '../platform'
import { recordFromSong, songFromRecord } from '../platform/library'
import type { LibraryState, SetlistRecord, SongEnd, SongEndSetting } from '../platform/types'
import { UNDO_KEY, record, showNote } from './history'
import { Saver } from './saver'

export type Setlist = SetlistRecord

/** Drag-and-drop type for a library song (its id) dragged onto a setlist. */
export const SONG_DRAG = 'application/x-player-song'

export interface LibrarySnapshot {
  ready: boolean
  root: string | null
  songs: Record<string, Song>
  setlists: Setlist[]
  currentSetlistId: string
  hiddenDemos: string[]
  /** Bumped when a song is changed in place, so views re-render. */
  version: number
}

const WEB_KEY = 'player.library.v1'

let state: LibrarySnapshot = {
  ready: false,
  root: null,
  songs: {},
  setlists: [],
  currentSetlistId: '',
  hiddenDemos: [],
  version: 0,
}
const listeners = new Set<() => void>()

function set(patch: Partial<LibrarySnapshot>, save = true) {
  state = { ...state, ...patch }
  listeners.forEach((fn) => fn())
  if (save && state.ready) scheduleSave()
}

export const getLibrary = () => state

export function useLibrary(): LibrarySnapshot {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

// ------------------------------------------------------------------ saving

let readError: ((message: string) => void) | null = null

/** Where it's reported that the library couldn't all be read (the app shows it). */
export function onReadError(fn: (message: string) => void) {
  readError = fn
}

/** The demo songs that were changed. They have no folder to be saved in, so the setlists' file keeps them. */
const editedDemos = new Set<string>()

function persisted(): LibraryState {
  return {
    setlists: state.setlists,
    currentSetlist: state.currentSetlistId,
    hiddenDemos: state.hiddenDemos,
    editedDemos: Object.values(state.songs).filter((s) => editedDemos.has(s.id)).map(recordFromSong),
  }
}

/** Saves a demo song's changes (its title, tempo, sections…). */
export function saveDemo(song: Song) {
  editedDemos.add(song.id)
  scheduleSave()
}

/** library.json couldn't be read at startup: it's left as it is, not replaced with these setlists. */
let stateUnreadable = false

const saver = new Saver(
  () => 'the setlists',
  150,
  async () => {
    if (desktop) return desktop.library.saveState(persisted())
    try {
      localStorage.setItem(WEB_KEY, JSON.stringify(persisted()))
    } catch {
      /* storage unavailable */
    }
  },
)

function scheduleSave() {
  if (!stateUnreadable) saver.soon()
}

/** Saves the setlists now if a save is waiting (Player is closing). */
export const flushLibrarySave = () => saver.now()

if (!desktop) window.addEventListener('pagehide', () => void saver.now())

// ---------------------------------------------------------------- loading

function firstSetlist(demos: Song[]): Setlist {
  return { id: uid('setlist'), name: 'My Setlist', songs: demos.map((d) => d.id) }
}

/** Loads the library: from the library folder on desktop, the demo songs on the web. */
export async function loadLibrary(): Promise<void> {
  const demos = demoSongs()
  let saved: LibraryState | null = null
  let songs: Song[] = []
  let unreadable: string[] = []
  let root: string | null = null
  if (desktop) {
    const data = await desktop.library.load()
    root = data.root
    saved = data.state
    unreadable = data.unreadable ?? []
    const renamed: { from: string; to: string }[] = []
    songs = data.songs.map((rec) => {
      const stems = wholeNames(rec.stems)
      stems.forEach((t, i) => t.name !== rec.stems[i].name && renamed.push({ from: rec.stems[i].name, to: t.name }))
      return songFromRecord({ ...rec, stems })
    })
    if (renamed.length) {
      const called = new Set(songs.flatMap((x) => (x.stemFiles ?? []).map((t) => t.name)))
      // (Songs that can't be read this time may have tracks called that too, theirs still to come.)
      carryToWholeNames(renamed, (name) => unreadable.length > 0 || called.has(name))
    }
    if (data.stateError) {
      stateUnreadable = true
      readError?.(
        `Couldn’t read the setlists (library.json): ${data.stateError}. Setlist changes now won’t be saved, so the file is left as it is.`,
      )
    } else if (data.stateSetAside) {
      readError?.('The setlists file (library.json) couldn’t be read, so the setlists start again. The old file is kept beside it as library.json.unreadable.')
    }
  } else {
    try {
      saved = JSON.parse(localStorage.getItem(WEB_KEY) || 'null')
    } catch {
      saved = null
    }
  }
  for (const rec of saved?.editedDemos ?? []) {
    const demo = demos.find((d) => d.id === rec.id)
    if (!demo) continue
    // Its sound, length and cover are still the ones Player makes.
    const { stems, stemFiles, source, artwork, duration, ...changes } = songFromRecord(rec)
    Object.assign(demo, changes)
    editedDemos.add(demo.id)
  }
  const hiddenDemos = saved?.hiddenDemos ?? []
  const all: Record<string, Song> = {}
  for (const s of [...demos.filter((d) => !hiddenDemos.includes(d.id)), ...songs]) all[s.id] = s
  // Songs in a setlist that couldn't be read this time are left out of it for now; the setlists
  // aren't saved this session, so that they keep their places for when the songs can be read.
  const held = new Set(unreadable)
  const missing = new Set((saved?.setlists ?? []).flatMap((sl) => sl.songs.filter((id) => held.has(id))))
  if (missing.size && !stateUnreadable) {
    stateUnreadable = true
    readError?.(
      `${missing.size === 1 ? 'A song' : `${missing.size} songs`} in your setlists couldn’t be read (in iCloud and not downloaded yet, perhaps), so ${missing.size === 1 ? 'it’s' : 'they’re'} left out for now. Setlist changes won’t be saved until Player is restarted with ${missing.size === 1 ? 'it' : 'them'} back, so ${missing.size === 1 ? 'its place isn’t' : 'their places aren’t'} lost.`,
    )
  }
  let setlists = (saved?.setlists ?? []).map((sl) => ({ ...sl, songs: sl.songs.filter((id) => all[id]) }))
  if (!setlists.length) setlists = [firstSetlist(Object.values(all).filter((s) => s.source === 'demo'))]
  const current = setlists.find((s) => s.id === saved?.currentSetlist) ?? setlists[0]
  set({ ready: true, root, songs: all, setlists, currentSetlistId: current.id, hiddenDemos }, false)
  // Colours chosen for single sections before they went by name: carried over to their names, once.
  adoptSectionColors([
    ...Object.values(all).map((s) => ({ id: `song:${s.id}`, sections: [...s.sections, ...(s.librarySections ?? [])] })),
    ...(stateUnreadable ? [] : setlists.map((sl) => ({ id: `setlist:${sl.id}`, sections: Object.values(sl.sections ?? {}).flat() }))),
  ])
}

// --------------------------------------------------------------- reading

/** Alphabetical order: accents and capitals aside, and "Song 2" before "Song 10". */
export const compareNames = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare

/** Every song there is, by title. */
export function librarySongs(s = state): Song[] {
  return Object.values(s.songs).sort((a, b) => compareNames(a.title, b.title))
}

export function currentSetlist(s = state): Setlist {
  return s.setlists.find((x) => x.id === s.currentSetlistId) ?? s.setlists[0]
}

export function setlistSongs(setlist: Setlist | undefined, s = state): Song[] {
  return (setlist?.songs ?? []).map((id) => s.songs[id]).filter((x): x is Song => !!x)
}

/**
 * Whether a song has sections at all: of its own, or in the current setlist's edit of it (what's
 * shown). Saved section times are offered only to a song with neither.
 */
export function hasSections(song: Song): boolean {
  return hasOwnSections(song) || hasOwnSections({ ...song, librarySections: undefined })
}

/**
 * Whether a song has sections of its own, not just the one an import without markers or an
 * Ableton set gives it ("Song", or "Start" before the first marker found).
 */
export function hasOwnSections(song: Song): boolean {
  const own = song.librarySections ?? song.sections
  return own.length > 1 || (own.length === 1 && !/^(song|start)$/i.test(own[0].name.trim()))
}

/** A song's sections in a setlist: as edited there, else the song's own. */
export function setlistSections(setlist: Setlist | undefined, song: Song): Section[] {
  return setlist?.sections?.[song.id] ?? song.librarySections ?? song.sections
}

/**
 * Keeps a song's edited sections with a setlist (null: back to the song's own). Saved, but not an
 * undo step of its own: the song edit that made them is.
 */
export function setSetlistSections(setlistId: string, songId: string, sections: Section[] | null) {
  replaceSetlist(setlistId, (s) => {
    const map = { ...s.sections }
    if (sections) map[songId] = sections.map((x) => ({ ...x }))
    else delete map[songId]
    return { ...s, sections: map }
  })
}

/**
 * Makes a song's sections its own, for every setlist: the setlists' own edits of them are dropped.
 * Call it inside a song edit (editSong), which makes it one undoable step.
 */
export function setSectionsEverywhere(song: Song) {
  song.librarySections = song.sections.map((x) => ({ ...x }))
  for (const sl of state.setlists) if (sl.sections?.[song.id]) setSetlistSections(sl.id, song.id, null)
}

/** The setlists a song is in. */
export function setlistsWith(songId: string, s = state): Setlist[] {
  return s.setlists.filter((sl) => sl.songs.includes(songId))
}

const title = (id: string) => `“${state.songs[id]?.title ?? 'song'}”`

// ------------------------------------------------------------ setlist edits

function replaceSetlist(id: string, f: (sl: Setlist) => Setlist) {
  set({ setlists: state.setlists.map((sl) => (sl.id === id ? f(sl) : sl)) })
}

/** Runs a change and records it, with a snapshot of the setlists to go back to. */
function setlistStep(label: string, change: () => void) {
  const before = state.setlists
  const beforeCurrent = state.currentSetlistId
  change()
  const after = state.setlists
  const afterCurrent = state.currentSetlistId
  record({
    label,
    undo: () => set({ setlists: before, currentSetlistId: beforeCurrent }),
    redo: () => set({ setlists: after, currentSetlistId: afterCurrent }),
  })
}

export function setCurrentSetlist(id: string) {
  if (state.setlists.some((s) => s.id === id)) set({ currentSetlistId: id })
}

export function addToSetlist(setlistId: string, songIds: string[], index?: number) {
  const sl = state.setlists.find((s) => s.id === setlistId)
  if (!sl || !songIds.length) return
  const label = songIds.length === 1 ? `Add ${title(songIds[0])} to ${sl.name}` : `Add ${songIds.length} Songs to ${sl.name}`
  setlistStep(label, () =>
    replaceSetlist(setlistId, (s) => {
      const songs = [...s.songs]
      songs.splice(index ?? songs.length, 0, ...songIds)
      return { ...s, songs }
    }),
  )
}

/** Takes one entry out of a setlist; the song stays in the library. */
export function removeFromSetlist(setlistId: string, index: number) {
  const sl = state.setlists.find((s) => s.id === setlistId)
  const songId = sl?.songs[index]
  if (!sl || !songId) return
  setlistStep(`Remove ${title(songId)} from ${sl.name}`, () =>
    replaceSetlist(setlistId, (s) => ({ ...s, songs: s.songs.filter((_, i) => i !== index) })),
  )
  showNote(`Removed ${title(songId)} from “${sl.name}”. It’s still in the library. ${UNDO_KEY} undoes this.`, true)
}

export function moveInSetlist(setlistId: string, from: number, to: number) {
  const sl = state.setlists.find((s) => s.id === setlistId)
  if (!sl || from === to || to < 0 || to >= sl.songs.length) return
  setlistStep(`Move ${title(sl.songs[from])}`, () =>
    replaceSetlist(setlistId, (s) => {
      const songs = [...s.songs]
      const [moved] = songs.splice(from, 1)
      songs.splice(to, 0, moved)
      return { ...s, songs }
    }),
  )
}

const END_LABEL: Record<SongEnd, string> = {
  cue: 'Cue Next Song After',
  stay: 'Stay In',
  link: 'AutoLink',
  overlap: 'Overlap',
  crossfade: 'Crossfade',
}

/** Sets what happens when a song in a setlist ends (the button on its card in edit mode). */
export function setSongEnd(setlistId: string, songId: string, patch: Partial<SongEndSetting>) {
  const sl = state.setlists.find((s) => s.id === setlistId)
  if (!sl) return
  const was = songEnd(sl, songId)
  const next = { ...was, ...patch }
  if (next.end === was.end && next.continuePad === was.continuePad) return
  const label =
    next.end !== was.end ? `${END_LABEL[next.end]} ${title(songId)}` : `${next.continuePad ? 'Continue' : 'Stop'} Pad After ${title(songId)}`
  setlistStep(label, () =>
    replaceSetlist(setlistId, (s) => {
      const ends = { ...s.ends }
      const e: { end?: SongEnd; pad?: boolean } = {}
      if (next.end !== 'cue') e.end = next.end
      if (next.continuePad) e.pad = true
      if (e.end || e.pad) ends[songId] = e
      else delete ends[songId]
      return { ...s, ends }
    }),
  )
}

export function songEnd(setlist: Setlist | undefined, songId: string): SongEndSetting {
  const e = setlist?.ends?.[songId]
  return { end: e?.end ?? 'cue', continuePad: e?.pad === true }
}

/** A new setlist, made the current one unless `makeCurrent` is false. */
export function newSetlist(name: string, songs: string[] = [], makeCurrent = true): string {
  const id = uid('setlist')
  setlistStep(`New Setlist “${name}”`, () =>
    set({ setlists: [...state.setlists, { id, name, songs }], ...(makeCurrent ? { currentSetlistId: id } : {}) }),
  )
  return id
}

export function renameSetlist(id: string, name: string) {
  const sl = state.setlists.find((s) => s.id === id)
  const clean = name.trim()
  // "Sunday " for "Sunday" changes nothing, so there's nothing to undo.
  if (!sl || !clean || sl.name === clean) return
  setlistStep(`Rename Setlist to “${clean}”`, () => replaceSetlist(id, (s) => ({ ...s, name: clean })))
}

export function duplicateSetlist(id: string) {
  const sl = state.setlists.find((s) => s.id === id)
  if (!sl) return
  const copy = { id: uid('setlist'), name: `${sl.name} copy`, songs: [...sl.songs], ends: { ...sl.ends }, sections: { ...sl.sections } }
  const at = state.setlists.indexOf(sl) + 1
  setlistStep(`Duplicate Setlist “${sl.name}”`, () => {
    const setlists = [...state.setlists]
    setlists.splice(at, 0, copy)
    set({ setlists, currentSetlistId: copy.id })
  })
}

/** Deletes a setlist (its songs stay in the library). There is always at least one setlist. */
export function deleteSetlist(id: string) {
  const i = state.setlists.findIndex((s) => s.id === id)
  if (i < 0) return
  const sl = state.setlists[i]
  setlistStep(`Delete Setlist “${sl.name}”`, () => {
    let setlists = state.setlists.filter((s) => s.id !== id)
    if (!setlists.length) setlists = [{ id: uid('setlist'), name: 'My Setlist', songs: [] }]
    const current = state.currentSetlistId === id ? setlists[Math.min(i, setlists.length - 1)].id : state.currentSetlistId
    set({ setlists, currentSetlistId: current })
  })
  showNote(`Deleted the setlist “${sl.name}”. ${UNDO_KEY} undoes this.`, true)
}

// ------------------------------------------------------------- song edits

/** Adds newly imported songs to the library, and to a setlist. Undo deletes them again. */
export function importSongs(songs: Song[], setlistId = state.currentSetlistId) {
  const before = { songs: state.songs, setlists: state.setlists }
  const add = () => {
    const all = { ...state.songs }
    for (const s of songs) all[s.id] = s
    set({
      songs: all,
      setlists: state.setlists.map((sl) => (sl.id === setlistId ? { ...sl, songs: [...sl.songs, ...songs.map((s) => s.id)] } : sl)),
    })
  }
  add()
  const after = { songs: state.songs, setlists: state.setlists }
  const library = songs.filter((s) => s.source === 'library')
  record({
    label: songs.length === 1 ? `Import “${songs[0].title}”` : `Import ${songs.length} Songs`,
    undo: async () => {
      for (const s of library) await desktop?.library.deleteSong(s.id)
      set({ songs: before.songs, setlists: before.setlists })
    },
    redo: async () => {
      for (const s of library) await desktop?.library.restoreSong(s.id)
      set({ songs: after.songs, setlists: after.setlists })
    },
  })
}

/**
 * Deletes a song from the library and every setlist. Its files are kept until Player next
 * starts, so Undo brings it back (a demo song is just hidden).
 */
export async function deleteSong(songId: string) {
  const song = state.songs[songId]
  if (!song) return
  const before = { songs: state.songs, setlists: state.setlists, hiddenDemos: state.hiddenDemos }
  const remove = async () => {
    if (song.source === 'library') await desktop?.library.deleteSong(songId)
    const songs = { ...state.songs }
    delete songs[songId]
    set({
      songs,
      setlists: state.setlists.map((sl) => ({ ...sl, songs: sl.songs.filter((id) => id !== songId) })),
      hiddenDemos: song.source === 'demo' ? [...state.hiddenDemos, songId] : state.hiddenDemos,
    })
  }
  try {
    await remove()
  } catch (e) {
    showNote(`Couldn’t delete “${song.title}”: ${(e as Error).message}`)
    return
  }
  showNote(`Deleted “${song.title}” from the library. ${UNDO_KEY} undoes this.`, true)
  record({
    label: `Delete “${song.title}”`,
    undo: async () => {
      if (song.source === 'library') await desktop?.library.restoreSong(songId)
      set({ songs: { ...state.songs, [songId]: song }, setlists: before.setlists, hiddenDemos: before.hiddenDemos })
    },
    redo: remove,
  })
}

/** Opens a song's folder, or the whole library's (desktop only). */
export async function showFiles(songId?: string) {
  try {
    await desktop?.library.reveal(songId)
  } catch (e) {
    showNote(`Couldn’t open ${songId ? 'the song’s' : 'the library'} folder: ${(e as Error).message}`)
  }
}

/** Call after changing a song in place (title, tempo, sections…) so views update. */
export function songChanged() {
  set({ version: state.version + 1 }, false)
}
