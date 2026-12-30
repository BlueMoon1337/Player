// The song library in the window (src/library/store.ts), as the desktop app loads it from its folder.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LibraryData, SongRecord } from '../src/platform/types'

const saved = new Map<string, string>([['player.prefs.v1', JSON.stringify({ trackBuses: { 'Background V': 'keys', Bass: 'aux' }, trackNames: { 'Background V': 'BGV' } })]])
let folder: LibraryData
globalThis.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) } as unknown as Storage
globalThis.document = { baseURI: 'http://player/' } as unknown as Document
globalThis.window = Object.assign(new EventTarget(), {
  playerDesktop: { library: { load: async () => structuredClone(folder), saveState: async () => {} } },
}) as unknown as typeof window

/** A song as Player saved it until 1.4.35: with its tracks' names cut short. */
const song = (id: string, file: string): SongRecord => ({
  version: 1,
  id,
  title: id,
  artist: '',
  added: 1,
  key: 'C',
  bpm: 120,
  timeSig: [4, 4],
  clickOffset: 0,
  duration: 10,
  sections: [],
  stems: [{ id: `${id}-1`, name: file.slice(0, 12), file: `${file}.wav` }],
  clickStem: null,
})
const data = (songs: SongRecord[], unreadable?: string[]): LibraryData => ({
  root: '/library',
  songs,
  state: { version: 1, setlists: [{ id: 'one', name: 'One', songs: songs.map((s) => s.id) }], currentSetlist: 'one', hiddenDemos: [] },
  ...(unreadable ? { unreadable } : {}),
})

test('a song that can’t be read at the first start still gets what was chosen for its cut name, later', async () => {
  const { loadLibrary } = await import('../src/library/store')
  const { getSettings } = await import('../src/settings')
  const [first, second] = [song('first', 'Background Vocals'), song('second', 'Background Vocals 2')]

  folder = data([first], ['second'])
  await loadLibrary()
  assert.deepEqual(getSettings().trackBuses, { 'Background V': 'keys', Bass: 'aux', 'Background Vocals': 'keys' })
  assert.deepEqual(getSettings().trackNames, { 'Background V': 'BGV', 'Background Vocals': 'BGV' })

  folder = data([first, second])
  await loadLibrary()
  assert.deepEqual(getSettings().trackBuses, { Bass: 'aux', 'Background Vocals': 'keys', 'Background Vocals 2': 'keys' })
  assert.deepEqual(getSettings().trackNames, { 'Background Vocals': 'BGV', 'Background Vocals 2': 'BGV' })
})
