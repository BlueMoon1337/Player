// The song library in the window (src/library/store.ts), as the web version keeps it: in the browser's storage.

import assert from 'node:assert/strict'
import { test } from 'node:test'

const saved = new Map<string, string>()
globalThis.window = new EventTarget() as unknown as typeof window
globalThis.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) } as unknown as Storage
globalThis.document = { baseURI: 'http://player/' } as unknown as Document

test('a demo song that was changed is still changed the next time, and the others are as they were', async () => {
  const { flushLibrarySave, getLibrary, loadLibrary, saveDemo, setSectionsEverywhere } = await import('../src/library/store')
  await loadLibrary()
  const [first, second] = ['demo-0', 'demo-1'].map((id) => getLibrary().songs[id])
  const { artwork, duration } = first
  first.title = 'Morning Song'
  first.bpm = 99
  first.tempos = [{ start: 10, bpm: 80 }]
  first.sections = [
    { id: 'a', name: 'Intro', start: 0 },
    { id: 'b', name: 'Verse', start: 7.5 },
  ]
  setSectionsEverywhere(first)
  saveDemo(first)
  await flushLibrarySave()

  await loadLibrary()
  const again = getLibrary().songs
  assert.notEqual(again['demo-0'], first)
  assert.deepEqual([again['demo-0'].title, again['demo-0'].bpm, again['demo-0'].tempos], ['Morning Song', 99, [{ start: 10, bpm: 80 }]])
  assert.deepEqual(again['demo-0'].sections.map((s) => [s.name, s.start]), [['Intro', 0], ['Verse', 7.5]])
  // Still a demo: its sound is made as it plays, as long as it was, with its own cover.
  assert.deepEqual([again['demo-0'].source, again['demo-0'].stemFiles, again['demo-0'].duration, again['demo-0'].artwork], ['demo', undefined, duration, artwork])
  assert.deepEqual([again['demo-1'].title, again['demo-1'].bpm, again['demo-1'].sections.length], [second.title, second.bpm, second.sections.length])
})

test('files of a song that can’t be loaded are named once for each reason, and not when it’s all of them', async () => {
  const { missingText, songFromRecord } = await import('../src/platform/library')
  const files = ['Bass.wav', 'Drums.wav', 'Keys.wav']
  const song = songFromRecord({
    version: 1,
    id: 'song-1',
    title: 'One',
    key: 'C',
    bpm: 120,
    timeSig: [4, 4],
    clickOffset: 0,
    duration: 10,
    sections: [],
    stems: files.map((file) => ({ id: file, name: file, file })),
  })
  const because = (...reasons: (string | null)[]) => missingText(song, files.flatMap((file, i) => (reasons[i] ? [{ file, reason: reasons[i]! }] : [])))
  assert.equal(because('gone', null, null), '“One”: couldn\'t load Bass.wav (gone)')
  assert.equal(because('gone', 'damaged', 'gone'), '“One”: couldn\'t load Bass.wav, Keys.wav (gone); Drums.wav (damaged)')
  assert.equal(because('gone', 'gone', 'gone'), '“One”: couldn\'t load any of its files (gone)')
})
