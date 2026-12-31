// What a song's tracks are called (src/audio/trackNames.ts), the bus each goes to by its name, and
// what becomes of the settings made for names that were cut short until 1.4.35.

import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { TRACK_DEFAULTS, defaultTrackBus, referenceOf } from '../src/audio/routing'
import { trackNames, wholeNames } from '../src/audio/trackNames'

test('tracks are named after their files, whole, without what every file starts with', () => {
  const files = ['Way Maker_Electric Guitar 1.wav', 'Way Maker_Electric Guitar 2.wav', 'Way Maker_Background Vocals.wav', 'Way Maker_Bass.wav']
  assert.deepEqual(trackNames(files), { names: ['Electric Guitar 1', 'Electric Guitar 2', 'Background Vocals', 'Bass'], prefix: 'Way Maker_' })
  // No word in common: nothing is taken off.
  assert.deepEqual(trackNames(['Bass.wav', 'Bells.wav', 'Brass.wav']).names, ['Bass', 'Bells', 'Brass'])
  // A number isn't a name.
  assert.deepEqual(trackNames(['Keys 1.wav', 'Keys 2.wav']).names, ['Keys 1', 'Keys 2'])
  assert.deepEqual(trackNames(['One Song.mp3']).names, ['One Song'])
  // A sentence of a name stops somewhere, never in the middle of an emoji.
  assert.equal(trackNames([`${'a'.repeat(59)}🎹🎹.wav`]).names[0], `${'a'.repeat(59)}🎹`)
})

test("every track Playback names goes to its own bus, by its file's name", () => {
  for (const { name, bus } of TRACK_DEFAULTS) {
    const [track] = trackNames([`${name.replace(/[/:]/g, '_')}.wav`]).names
    if (track === name) assert.equal(defaultTrackBus(track), bus, name)
  }
  for (const [name, bus] of [
    ['Background Vocals 2', 'vocals'],
    ['Background Vocals FX', 'fx'],
    ['Electric Piano', 'piano'],
    ['Suspended Cymbals', 'percussion'],
  ]) assert.equal(defaultTrackBus(name), TRACK_DEFAULTS.find((t) => t.name === name)?.bus ?? bus, name)
})

test("a name Playback doesn't list goes where it belongs, not where one of its words would", () => {
  for (const [name, bus] of [
    ['Bass Guitar', 'bass'],
    ['Acoustic Bass', 'bass'],
    ['E Bass', 'bass'],
    ['808', 'bass'],
    ['Bass Drum', 'drums'],
    ['Bass Synth', 'bass'],
    ['Lead', 'vocals'],
    ['Lead Vox 2', 'vocals'],
    ['Lead Synth', 'keys'],
    ['Lead Guitar', 'eg'],
    ['12 String', 'ag'],
    ['12-String Acoustic', 'ag'],
    ['Electric 12 String', 'eg'],
    ['Strings 12', 'strings'],
    ['B3', 'keys'],
    ['Hammond', 'keys'],
    ['Keyboard 2', 'keys'],
    ['Metronome', 'click'],
    ['01 Click', 'click'],
    // What's in brackets says nothing about where it goes.
    ['Shaker 2 (Guide Mix)', 'percussion'],
    ['Kazoo', 'aux'],
  ]) assert.equal(defaultTrackBus(name), bus, name)
})

const track = (name: string, file = `${name}.wav`, id = file) => ({ id, name, file })

test('names cut to twelve letters are put right from the files', () => {
  const files = ['Electric Guitar 1', 'Electric Guitar 2', 'Background Vocals', 'Sleigh Bells', 'Bass', 'Guitar: Lead (Live)']
  const cut = files.map((f) => track(f.slice(0, 12), `${f.replace(/:/g, '_')}.wav`))
  assert.deepEqual(
    wholeNames(cut).map((t) => t.name),
    // (What a file's name can't have comes back as far as it was kept.)
    ['Electric Guitar 1', 'Electric Guitar 2', 'Background Vocals', 'Sleigh Bells', 'Bass', 'Guitar: Lead (Live)'],
  )
  // The song's name at the start of every file isn't the tracks'.
  assert.deepEqual(
    wholeNames([track('Acoustic Gui', 'Oceans - Acoustic Guitar.wav'), track('Bass', 'Oceans - Bass.wav')]).map((t) => t.name),
    ['Acoustic Guitar', 'Bass'],
  )
  // A name that isn't the start of its file's stays, and so does everything else about a track.
  const other = [track('Lead Singers', 'track 04.wav'), track('Drums', 'Drums Complete.wav')]
  assert.deepEqual(wholeNames(other), other)
  assert.deepEqual(wholeNames([track('Synth String', 'Synth Strings.wav', 'st7')]), [track('Synth Strings', 'Synth Strings.wav', 'st7')])
})

test("a song's original mix is a reference only beside its other tracks", () => {
  const of = (names: string[], clickStem: string | null = null) => {
    const stems = names.map((n) => track(n))
    const reference = referenceOf({ stems, clickStem })
    return stems.filter(reference).map((t) => t.name)
  }
  assert.deepEqual(of(['Drums', 'Bass', 'Reference Mix']), ['Reference Mix'])
  assert.deepEqual(of(['Drums', 'Original Song (Reference)']), ['Original Song (Reference)'])
  assert.deepEqual(of(['Drums', 'Reference Vocals', 'Originals']), [])
  // All the music there is: it plays.
  assert.deepEqual(of(['Original Mix']), [])
  assert.deepEqual(of(['Click Track', 'Guide', 'Full Mix'], 'Click Track.wav'), [])
})

// The settings are read from the browser's storage as their file loads.
const storage = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) },
})
const settings = import('../src/settings')
beforeEach(() => storage.clear())

test('what was chosen for a short name goes to the whole names, once', async () => {
  const { carryToWholeNames, getSettings, setSetting } = await settings
  setSetting('trackBuses', { 'Electric Gui': 'aux', 'Background V': 'vocals', Bass: 'aux' })
  setSetting('trackNames', { 'Background V': 'BGV', 'Suspended Cy': 'Suspended Cymbals' })
  setSetting('faderSides', { 'Sleigh Bells': 'L', 'electric gui': 'R', 'Electric Guitar 2': 'B' })
  const renamed = [
    { from: 'Electric Gui', to: 'Electric Guitar 1' },
    { from: 'Electric Gui', to: 'Electric Guitar 2' },
    { from: 'Background V', to: 'Background Vocals' },
    { from: 'Suspended Cy', to: 'Suspended Cymbals' },
    { from: 'Sleigh Bells', to: 'Sleigh Bells 2' },
  ]
  // One song has a track that's really called "Sleigh Bells".
  const carry = () => carryToWholeNames(renamed, (name) => name === 'Sleigh Bells')
  carry()
  const { trackBuses, trackNames: names, faderSides } = getSettings()
  // (The vocals' bus is where "Background Vocals" goes by itself, and a name that's a track's own needs no rename.)
  assert.deepEqual(trackBuses, { Bass: 'aux', 'Electric Guitar 1': 'aux', 'Electric Guitar 2': 'aux' })
  assert.deepEqual(names, { 'Background Vocals': 'BGV' })
  // What a whole name had already stays.
  assert.deepEqual(faderSides, { 'Sleigh Bells': 'L', 'Sleigh Bells 2': 'L', 'Electric Guitar 1': 'R', 'Electric Guitar 2': 'B' })

  // Put back to its default, it stays there the next time Player starts.
  setSetting('faderSides', { 'Sleigh Bells': 'L' })
  carry()
  assert.deepEqual(getSettings().faderSides, { 'Sleigh Bells': 'L' })
})
