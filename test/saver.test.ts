// Saving to a library folder that can go away and come back (src/library/saver.ts), with the clock
// moved by the tests.

import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { Saver, onSaving } from '../src/library/saver'

let told: string[] = []
beforeEach(() => {
  told = []
  mock.timers.enable({ apis: ['setTimeout'] })
  onSaving(({ saved, text }) => told.push(`${saved ? 'ok' : 'no'}: ${text}`))
})
afterEach(() => mock.timers.reset())

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
const wait = async (ms: number) => {
  mock.timers.tick(ms)
  await settle()
}

/** A folder to save to, and what was saved in it. */
function folder() {
  const f = { there: true, value: 0, saved: [] as number[], tries: 0 }
  return Object.assign(f, {
    save: async () => {
      f.tries++
      if (!f.there) throw new Error('the library folder can’t be reached')
      f.saved.push(f.value)
    },
  })
}

test('several changes are saved once, a moment after the last', async () => {
  const f = folder()
  const saver = new Saver(() => 'the setlists', 150, f.save)
  for (f.value = 1; f.value < 4; f.value++) {
    saver.soon()
    await wait(100)
  }
  assert.deepEqual(f.saved, [])
  await wait(50)
  assert.deepEqual(f.saved, [4])
  await wait(60_000)
  assert.equal(f.tries, 1)
  assert.deepEqual(told, [])
})

test("what couldn't be saved is told once, and saved when the folder is back", async () => {
  const f = folder()
  const songs = folder()
  const saver = new Saver(() => 'the setlists', 150, f.save)
  const song = new Saver(() => '“Way Maker”', 400, songs.save)
  f.there = songs.there = false
  saver.soon()
  song.soon()
  await wait(400)
  for (let i = 0; i < 5; i++) await wait(5000)
  assert.deepEqual(told, [
    'no: Couldn’t save the setlists: the library folder can’t be reached. Player keeps trying.',
    'no: Couldn’t save “Way Maker”: the library folder can’t be reached. Player keeps trying.',
  ])
  // Changed again meanwhile: the latest is what's saved.
  f.value = 7
  saver.soon()
  await wait(150)
  assert.equal(told.length, 2)
  f.there = songs.there = true
  await wait(5000)
  assert.deepEqual([f.saved, songs.saved], [[7], [0]])
  // Told once, when all of it is saved.
  assert.deepEqual(told.slice(2), ['ok: Everything is saved now.'])
  const tries = f.tries
  await wait(60_000)
  assert.equal(f.tries, tries)
})

test('a change during a save is saved after it, and closing waits for both', async () => {
  const landed: number[] = []
  let value = 1
  let finish: (() => void) | null = null
  const saver = new Saver(
    () => 'the setlists',
    150,
    async () => {
      const v = value
      await new Promise<void>((done) => (finish = done))
      landed.push(v)
    },
  )
  saver.soon()
  await wait(150)
  value = 2
  saver.soon()
  let closed = false
  void saver.now().then(() => (closed = true))
  await settle()
  assert.deepEqual([landed, closed], [[], false])
  finish!()
  await settle()
  assert.deepEqual([landed, closed], [[1], false])
  finish!()
  await settle()
  assert.deepEqual([landed, closed], [[1, 2], true])
})

test("closing isn't held up by a folder that's gone", async () => {
  const f = folder()
  f.there = false
  const saver = new Saver(() => 'the setlists', 150, f.save)
  saver.soon()
  await saver.now()
  assert.equal(f.tries, 1)
  // Nothing waiting: nothing is saved.
  const idle = folder()
  await new Saver(() => 'the setlists', 150, idle.save).now()
  assert.equal(idle.tries, 0)
})
