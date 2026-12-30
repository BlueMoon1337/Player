// The ambient pad's sound (src/audio/pad.ts): what plays when the imported pads turn up late.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ImportedPad, PadPlayer } from '../src/audio/pad'

globalThis.window = globalThis as unknown as typeof window

/** An audio context that only counts the built-in pads' oscillators still going. */
function counting() {
  const going = new Set<object>()
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} })
  const node = (more: object = {}) => ({ gain: param(), frequency: param(), detune: param(), Q: param(), connect: (to: unknown) => to, disconnect() {}, ...more })
  const createOscillator = () => {
    const osc = node({ start: () => void going.add(osc), stop: () => void going.delete(osc) })
    return osc
  }
  const ctx = { currentTime: 0, destination: node(), createGain: () => node(), createAnalyser: () => node(), createBiquadFilter: () => node(), createOscillator }
  return { ctx: ctx as unknown as AudioContext, going }
}

const mine: ImportedPad = { id: 'pad-mine', name: 'My Pad', files: [{ key: 'C', name: 'C.wav', input: new ArrayBuffer(0) as never }] }
const other: ImportedPad = { ...mine, id: 'pad-other', name: 'Other Pad' }

test('an imported pad chosen before the library was open takes over once it’s there', async () => {
  const { ctx, going } = counting()
  const pad = new PadPlayer(ctx, async () => {})
  pad.setSound('pad-mine')
  await pad.setOn(true)
  assert.ok(going.size > 0, 'a built-in sound plays for it until then')

  pad.setImported([other])
  assert.ok(going.size > 0, 'other pads turning up change nothing')
  pad.setSound('pad-mine')

  const read: string[] = []
  pad.onError = (text) => read.push(text)
  pad.setImported([other, mine])
  assert.equal(going.size, 0, 'the built-in sound ends')
  await new Promise((r) => setTimeout(r, 50))
  assert.match(read.join(), /“My Pad” \(C\.wav\)/, 'its own file was asked for (empty here, so it can’t be played)')

  // Pads added or deleted later leave the one that’s playing alone.
  read.length = 0
  pad.setImported([mine])
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(read, [])
  await pad.setOn(false)
})

test('a built-in pad plays on when imported ones turn up, and one that’s off stays off', async () => {
  const { ctx, going } = counting()
  const pad = new PadPlayer(ctx, async () => {})
  pad.setSound('soft')
  await pad.setOn(true)
  const before = [...going]
  pad.setImported([mine])
  assert.deepEqual([...going], before)
  assert.equal(pad.sound, 'soft')

  await pad.setOn(false)
  assert.equal(going.size, 0)
  pad.setSound('pad-mine')
  pad.setImported([])
  assert.equal(pad.sound, 'warm')
  assert.equal(going.size, 0)
})
