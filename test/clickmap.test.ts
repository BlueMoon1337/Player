// What a song's click track says about its tempo, its bars and where bar 1 falls
// (src/audio/clickmap.ts), and which track is taken for the click (src/import/multitracks.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectClickMap } from '../src/audio/clickmap'
import { isClickStem } from '../src/import/multitracks'

const SR = 16000

type Sound = (t: number, accent: boolean) => number

/** A click track: a click at each time, the accented ones as `sound` makes them, `long` seconds each. */
function clickTrack(times: number[], accented: (i: number) => boolean, sound: Sound, long: number): Float32Array {
  const data = new Float32Array(Math.ceil((times[times.length - 1] + 1) * SR))
  times.forEach((at, i) => {
    const from = Math.round(at * SR)
    for (let k = 0; k < long * SR; k++) data[from + k] += sound(k / SR, accented(i))
  })
  return data
}

const beats = (count: number, bpm: number, from = 0) => Array.from({ length: count }, (_, i) => from + (i * 60) / bpm)

const beep: Sound = (t, accent) => 0.7 * Math.sin(2 * Math.PI * (accent ? 1500 : 1000) * t)
const cowbell: Sound = (t, accent) => {
  const f = accent ? 1000 : 700
  return 0.35 * (Math.sign(Math.sin(2 * Math.PI * f * 0.54 * t)) + Math.sign(Math.sin(2 * Math.PI * f * 0.8 * t))) * Math.exp(-10 * t)
}
/** A stick or a shaker: noise, the first beat louder. Always the same noise, so the test always is. */
const noise = (): Sound => {
  let seed = 7
  return (t, accent) => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return (accent ? 0.8 : 0.45) * ((seed / 4294967296) * 2 - 1) * Math.exp(-40 * t)
  }
}

/** Tempo, bar 1 (in hundredths of a second) and beats a bar. */
const read = (data: Float32Array) => {
  const map = detectClickMap(data, SR)
  return map && { bpm: map.tempos.map((t) => t.bpm), bar1: Math.round(map.offset * 100) / 100, bars: map.meters.map((m) => m.timeSig[0]) }
}

test('a click that rings on is one click, not several', () => {
  // Two beats before bar 1, in 4/4.
  const accented = (i: number) => i % 4 === 2
  for (const long of [0.004, 0.03, 0.08, 0.15])
    assert.deepEqual(read(clickTrack(beats(48, 84, 0.5), accented, beep, long)), { bpm: [84], bar1: 1.93, bars: [4] }, `a beep of ${long * 1000} ms`)
  assert.deepEqual(read(clickTrack(beats(48, 84, 0.5), accented, cowbell, 0.35)), { bpm: [84], bar1: 1.93, bars: [4] }, 'a cowbell')
})

test('accents are told by their loudness where every click sounds a little different', () => {
  assert.deepEqual(read(clickTrack(beats(60, 96, 0.5), (i) => i % 3 === 1, noise(), 0.12)), { bpm: [96], bar1: 1.13, bars: [3] })
  // All alike: the first click is bar 1, and nothing is said about the bars.
  assert.deepEqual(read(clickTrack(beats(60, 96, 0.5), () => false, noise(), 0.06)), { bpm: [96], bar1: 0.5, bars: [] })
})

test('a count-in with every beat accented counts as bars', () => {
  assert.deepEqual(read(clickTrack(beats(52, 72, 0.25), (i) => i < 4 || i % 4 === 0, beep, 0.03)), { bpm: [72], bar1: 0.25, bars: [4] })
})

test('bars and tempos that change are followed', () => {
  // Five bars of 4, four of 3, five of 4.
  const starts = new Set([0, 4, 8, 12, 16, 20, 23, 26, 29, 32, 36, 40, 44, 48])
  assert.deepEqual(read(clickTrack(beats(52, 120), (i) => starts.has(i), beep, 0.03))?.bars, [4, 3, 4])
  const first = beats(33, 80)
  assert.deepEqual(read(clickTrack([...first, ...beats(32, 104, first[32]).slice(1)], (i) => i % 4 === 0, beep, 0.03)), { bpm: [80, 104], bar1: 0, bars: [4] })
})

test('a tempo is rounded to a whole number only where it is one', () => {
  const tempo = (count: number, bpm: number) => read(clickTrack(beats(count, bpm), (i) => i % 4 === 0, beep, 0.02))?.bpm
  assert.deepEqual(tempo(360, 72), [72])
  // 0.05 BPM is a fifth of a second after five minutes.
  assert.deepEqual(tempo(360, 72.05), [72.05])
  assert.deepEqual(tempo(12, 120.5), [120.5])
  assert.deepEqual(tempo(12, 120), [120])
})

test('the click is known by any of its usual names, and nothing else is', () => {
  for (const name of ['Click', 'Click Track', 'CLICK TRACK.wav', 'Click_Track', 'click-track', 'ClickTrack', '01 Click', '01. Click', '1 - Click Track', 'Click 1', 'Clicks', 'Click (72 BPM)', 'Click 72bpm', 'Click 72.5 BPM.wav', 'Click [Mono]', 'Click L', 'Click Trk', 'CLK', 'Metronome', 'Metro 2'])
    assert.equal(isClickStem(name), true, name)
  for (const name of ['Click + Guide', 'Click & Cues', 'Stereo Click + Tracks', 'Finger Clicks', 'Tongue Click', 'Clicky Keys', 'Guide', 'Metro Boom', 'Track 1', '72 BPM', '01', ''])
    assert.equal(isClickStem(name), false, name)
})
