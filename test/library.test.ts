// The library folder (electron/library.ts) as someone may have left it: an odd file never hides the rest.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Library } from '../electron/library'
import { importPads } from '../electron/pads'

let root: string
beforeEach(() => void (root = fs.mkdtempSync(path.join(os.tmpdir(), 'player-library-'))))
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
}

test('an imported pad with something missing is still there, and so are the others', async () => {
  const c = [{ key: 'C', file: 'Warm - C.wav' }]
  write('Pads/pad-warm/pad.json', { version: 1, id: 'pad-warm', name: 'Warm', files: c })
  write('Pads/pad-odd/pad.json', { version: 1, id: 'pad-odd', files: [null, { key: 5, file: 'Odd.wav' }, { key: 'D' }] })
  // Not pads: another folder's record, one without files, and one half written.
  write('Pads/pad-copy/pad.json', { version: 1, id: 'pad-warm', name: 'Warm', files: c })
  write('Pads/pad-empty/pad.json', { version: 1, id: 'pad-empty', name: 'Empty', files: [] })
  write('Pads/pad-half/pad.json', '{"version": 1, "id": "pad-ha')
  assert.deepEqual(await new Library(root).listPads(), [
    { version: 1, id: 'pad-odd', name: 'Pad', files: [{ key: null, file: 'Odd.wav' }] },
    { version: 1, id: 'pad-warm', name: 'Warm', files: c },
  ])
})

test("a library folder that's gone isn't made again, and says so", async () => {
  const lib = new Library(root)
  await lib.load()
  const song = { version: 1, id: 'song-1', title: 'One', key: 'C', bpm: 120, timeSig: [4, 4], clickOffset: 0, duration: 10, sections: [], stems: [] }
  const saves = () => [
    lib.saveState({ setlists: [], currentSetlist: 'a', hiddenDemos: [] }),
    lib.saveSectionTimes({ version: 1, entries: [] }),
    lib.saveSong(song as unknown as Parameters<Library['saveSong']>[0]),
    lib.deleteSong('song-1'),
  ]
  // (The song has no folder of its own: only the library's own files can be saved.)
  assert.deepEqual((await Promise.allSettled(saves())).map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'saved')), ['saved', 'saved', 'its folder is gone', 'saved'])
  assert.deepEqual(fs.readdirSync(root).sort(), ['Section Times.json', 'Songs', 'library.json'])

  fs.renameSync(root, `${root}-away`)
  try {
    for (const r of await Promise.allSettled(saves())) assert.match(r.status === 'rejected' ? (r.reason as Error).message : 'saved', /library folder can’t be reached/)
    await assert.rejects(lib.restoreSong('song-1'), /library folder can’t be reached/)
    assert.equal(fs.existsSync(root), false)
  } finally {
    fs.renameSync(`${root}-away`, root)
  }
  assert.ok((await Promise.allSettled(saves())).slice(0, 2).every((r) => r.status === 'fulfilled'))
})

test("a library that can't be opened says which folder, and opens once it's there", async () => {
  // Kept on another drive, with a link to it in its usual place.
  const link = path.join(root, 'Player Library')
  const drive = path.join(root, 'drive')
  fs.symlinkSync(path.join(drive, 'Player Library'), link)
  const lib = new Library(link)
  await assert.rejects(lib.load(), { message: `its folder (${link}) can’t be reached` })
  assert.equal(fs.existsSync(drive), false)
  write('drive/Player Library/library.json', { version: 2, setlists: [{ id: 'a', name: 'Sunday', songs: [] }], currentSetlist: 'a', hiddenDemos: [] })
  assert.equal((await lib.load()).state?.setlists[0].name, 'Sunday')
})

test('a folder of pads is a pad for each folder in it, and a pad of its own with WAVs in it', async () => {
  const lib = new Library(path.join(root, 'Library'))
  await lib.load()
  const wavs = (dir: string, ...names: string[]) => names.forEach((n) => write(`${dir}/${n}`, 'RIFF'))
  wavs('Collection/Warm/WAV', 'Warm - C.wav', 'Warm - D.wav', '._Warm - C.wav')
  wavs('Collection/Shimmer', 'Shimmer - C.wav', 'Shimmer - F#.wav')
  wavs('Collection/Notes', 'Read Me.txt')
  wavs('Collection/__MACOSX/Shimmer', '._Shimmer - C.wav')
  wavs('Unzipped/WAV Files', 'Glass - Eb.wav')
  wavs('Plain', 'Plain - G.wav')
  wavs('Plain/Old', 'Old - G.wav')
  wavs('Nothing/Here', 'Read Me.txt')
  const { pads, failed } = await importPads(lib, ['Collection', 'Unzipped', 'Plain', 'Nothing', 'Gone'].map((n) => path.join(root, n)))
  assert.deepEqual(
    pads.map((p) => [p.name, p.files.map((f) => f.key).join()]),
    [
      ['Shimmer', 'C,Gb'],
      ['Warm', 'C,D'],
      ['Unzipped', 'Eb'],
      ['Plain', 'G'],
    ],
  )
  assert.deepEqual(failed, [
    { name: 'Nothing', reason: 'no WAV files in it' },
    { name: 'Gone', reason: 'file not found' },
  ])
  // They're all there at the next start, and what found nothing left nothing behind.
  assert.deepEqual((await lib.listPads()).map((p) => p.name).sort(), ['Plain', 'Shimmer', 'Unzipped', 'Warm'])
  assert.equal(fs.readdirSync(path.join(root, 'Library', 'Pads')).length, 4)
})

test('changes to a demo song are kept with the setlists', async () => {
  const lib = new Library(root)
  await lib.load()
  const demo = {
    version: 1 as const,
    id: 'demo-0',
    title: 'Morning Song',
    artist: 'Someone',
    key: 'Db',
    bpm: 99,
    timeSig: [6, 8] as [number, number],
    clickOffset: 0.25,
    duration: 72,
    sections: [
      { id: 'a', name: 'Intro', start: 0 },
      { id: 'b', name: 'Verse', start: 7.5, skip: true },
    ],
    stems: [],
  }
  const state = { setlists: [{ id: 'one', name: 'One', songs: ['demo-0'] }], currentSetlist: 'one', hiddenDemos: ['demo-1'] }
  await lib.saveState({ ...state, editedDemos: [demo] })
  const kept = (await lib.load()).state!
  assert.deepEqual([kept.editedDemos!.length, kept.hiddenDemos], [1, ['demo-1']])
  for (const [field, value] of Object.entries(demo)) assert.deepEqual(kept.editedDemos![0][field as keyof typeof demo], value, field)

  // Odd ones are left out, and never the setlists with them. A file from before has none.
  write('library.json', { version: 2, ...state, editedDemos: [null, 5, { id: 'demo-2' }, { ...demo, id: '../x' }, { ...demo, id: 'demo-2', bpm: 'fast' }] })
  const odd = (await lib.load()).state!
  assert.deepEqual([odd.setlists[0].songs, odd.editedDemos!.map((d) => [d.id, d.bpm])], [['demo-0'], [['demo-2', 120]]])
  write('library.json', { version: 2, ...state })
  assert.equal((await lib.load()).state!.editedDemos, undefined)
})
