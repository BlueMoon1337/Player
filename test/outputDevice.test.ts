// The audio device (src/audio/outputDevice.ts) coming and going, with a stand-in audio context that
// does what Chromium's does then. The tests move the clock themselves.

import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { OutputDevice } from '../src/audio/outputDevice'

interface Device {
  id: string
  label: string
  /** It's there, but takes no sound. */
  hangs?: boolean
}
const LAPTOP: Device = { id: 'laptop-id', label: 'Laptop' }
const USB: Device = { id: 'usb-id', label: 'USB Interface' }

/** What's plugged in; the first one is the system's default. */
let devices: Device[] = []
let contexts: FakeContext[] = []
let media: EventTarget
const enumerateDevices = async () =>
  devices.length ? [{ id: 'default', label: 'Default' }, ...devices].map((d) => ({ kind: 'audiooutput', deviceId: d.id, label: d.label })) : []

class FakeContext extends EventTarget {
  state = 'running'
  sinkId: string
  currentTime = 0
  /** Everything asked of it. */
  asked: string[] = []
  /** Started, but not running: starting it again does nothing until it's stopped. */
  private starting = false

  constructor(options?: { sinkId?: string }) {
    super()
    this.sinkId = options?.sinkId ?? ''
    contexts.push(this)
  }
  get device(): Device | undefined {
    return this.sinkId ? devices.find((d) => d.id === this.sinkId) : devices[0]
  }
  /** 10 ms go by. */
  turn() {
    if (this.state !== 'running') return
    if (!this.device) {
      this.dispatchEvent(new Event('error'))
      this.become('suspended')
    } else if (!this.device.hangs) this.currentTime += 0.01
  }
  async setSinkId(id: string) {
    this.asked.push(`sink ${id}`)
    if (!devices.length || (id && !devices.some((d) => d.id === id))) throw new Error(`the device ${id} is not found`)
    const { state } = this
    if (state === 'running') this.become('suspended')
    this.sinkId = id
    this.dispatchEvent(new Event('sinkchange'))
    if (state === 'running') this.become('running')
  }
  async suspend() {
    this.asked.push('suspend')
    this.starting = false
    if (this.state === 'running') this.become('suspended')
  }
  async resume() {
    this.asked.push('resume')
    if (this.state === 'running') return
    if (!this.starting && this.device) return this.become('running')
    if (!this.starting) setTimeout(() => this.dispatchEvent(new Event('error')), 5)
    this.starting = true
    await new Promise(() => {})
  }
  async close() {
    this.state = 'closed'
  }
  private become(state: string) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

const KEY = 'player.output.v1'
const stored = new Map<string, string>()
const saved = () => JSON.parse(stored.get(KEY) ?? 'null')

let ctx: FakeContext
let out: OutputDevice
let news: string[] = []

/** Time goes by, and whatever waits for it gets its turn. */
async function wait(ms: number) {
  for (let t = 0; t < ms; t += 10) {
    mock.timers.tick(10)
    for (const c of contexts) c.turn()
    await new Promise((done) => setImmediate(done))
  }
}
/** The same while a song plays: the engine looks all the time. */
async function play(ms: number) {
  for (let t = 0; t < ms; t += 50) {
    out.watch()
    await wait(50)
  }
}
const plugged = (...now: Device[]) => {
  devices = now
  media.dispatchEvent(new Event('devicechange'))
}
/** Player starts anew: nothing's left of the one before. */
const newPlayer = (state = 'running') => {
  contexts = []
  media = Object.assign(new EventTarget(), { enumerateDevices })
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: media }, configurable: true })
  ctx = new FakeContext()
  ctx.state = state
  out = new OutputDevice(
    ctx as unknown as AudioContext,
    () => {},
    (what, name) => news.push(`${what} ${name}`.trim()),
  )
}
/** Sound comes out of this device now, and this one is shown as chosen. */
async function playsOutOf(device: Device, chosen = device) {
  const from = ctx.currentTime
  await wait(300)
  assert.deepEqual([ctx.device?.label, ctx.currentTime > from + 0.2], [device.label, true])
  assert.deepEqual([out.id, out.away], chosen === LAPTOP ? ['', null] : [chosen.id, chosen === device ? null : chosen.label])
}

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  mock.method(performance, 'now', () => Date.now())
  Object.assign(globalThis, {
    AudioContext: FakeContext,
    localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) },
  })
  devices = [LAPTOP, USB]
  news = []
  stored.clear()
  newPlayer()
  await out.choose(USB.id, USB.label)
  await playsOutOf(USB)
})
afterEach(() => {
  mock.reset()
  mock.timers.reset()
})

test('unplugged in the middle of a song: it goes on out of the default device, and back once it’s there again', async () => {
  devices = [LAPTOP]
  await play(600)
  await playsOutOf(LAPTOP, USB)
  assert.deepEqual(news.splice(0), ['gone USB Interface'])
  await play(20_000)
  await playsOutOf(LAPTOP, USB)
  plugged(LAPTOP, USB)
  await play(2000)
  await playsOutOf(USB)
  assert.deepEqual(news, ['back USB Interface'])
})

test('back at once: Chromium would still play into the old connection, so it waits for that to go', async () => {
  plugged(LAPTOP)
  await play(500)
  plugged(LAPTOP, USB)
  await play(4500)
  await playsOutOf(LAPTOP, USB)
  await play(1500)
  await playsOutOf(USB)
})

test('plugged into another port, with another id: found by its name', async () => {
  plugged(LAPTOP)
  await play(500)
  const moved = { ...USB, id: 'usb-other-port' }
  plugged(LAPTOP, moved)
  await play(7000)
  await playsOutOf(moved)
  assert.deepEqual(saved(), { deviceId: moved.id, label: USB.label })
  // Of two with that name, it could be either.
  plugged(LAPTOP)
  await play(500)
  plugged(LAPTOP, { ...USB, id: 'one' }, { ...USB, id: 'two' })
  await play(7000)
  await playsOutOf(LAPTOP, moved)
})

test('a device that stops without a word', async () => {
  const usb = { ...USB }
  devices = [LAPTOP, usb]
  usb.hangs = true
  await play(3500)
  assert.deepEqual(news, [])
  await play(1500)
  await playsOutOf(LAPTOP, USB)
  assert.deepEqual(news.splice(0), ['gone USB Interface'])
  // Tried again now and then, and the song isn't interrupted for that.
  ctx.asked = []
  await play(15_000)
  assert.deepEqual([ctx.asked, contexts.length > 1], [[], true])
  usb.hangs = false
  await play(10_000)
  await playsOutOf(USB)
  assert.deepEqual(news, ['back USB Interface'])
  assert.deepEqual(contexts.slice(1).filter((c) => c.state !== 'closed'), [])
})

test('one that never comes to is left alone after a while, until something is plugged in', async () => {
  const usb = { ...USB, hangs: true }
  devices = [LAPTOP, usb]
  await play(90_000)
  const tried = contexts.length
  usb.hangs = false
  await play(60_000)
  assert.equal(contexts.length, tried)
  await playsOutOf(LAPTOP, USB)
  plugged(LAPTOP, usb)
  await play(2000)
  await playsOutOf(USB)
})

test('an error of a device that’s still there: opened anew, without a word', async () => {
  ctx.dispatchEvent(new Event('error'))
  ctx.state = 'suspended'
  await play(500)
  await playsOutOf(USB)
  assert.deepEqual(news, [])
  // Again straight away: it isn't trusted any more.
  ctx.dispatchEvent(new Event('error'))
  await play(500)
  await playsOutOf(LAPTOP, USB)
})

test('nothing left to play out of: Play says so each time, and the sound is back with a device', async () => {
  plugged()
  await play(1000)
  assert.deepEqual([ctx.state, news.splice(0)], ['suspended', ['gone USB Interface', 'silent']])
  await play(30_000)
  assert.deepEqual(news, [])
  for (let i = 0; i < 2; i++) {
    const started = out.start()
    await wait(2000)
    assert.equal(await started, false)
    assert.deepEqual(news.splice(0), ['silent'])
  }
  plugged(LAPTOP)
  await play(2000)
  await playsOutOf(LAPTOP, USB)
  assert.deepEqual(news.splice(0), ['back'])
  plugged(LAPTOP, USB)
  await play(7000)
  await playsOutOf(USB)
  assert.deepEqual(news, ['back USB Interface'])
})

test('Play starts a device that had stopped, on the default one if it has to', async () => {
  await ctx.suspend()
  assert.equal(await out.start(), true)
  await playsOutOf(USB)
  await ctx.suspend()
  devices = [LAPTOP]
  const started = out.start()
  await wait(2000)
  assert.equal(await started, true)
  await playsOutOf(LAPTOP, USB)
})

test('another choice in Settings ends the waiting for it', async () => {
  plugged(LAPTOP)
  await play(1000)
  await out.choose('', 'System default')
  await playsOutOf(LAPTOP)
  plugged(LAPTOP, USB)
  await play(30_000)
  await playsOutOf(LAPTOP)
  assert.deepEqual(saved(), { deviceId: '', label: '' })
})

test('a choice that’s refused changes nothing', async () => {
  await assert.rejects(out.choose('nowhere', 'Nowhere'), /not found/)
  await playsOutOf(USB)
  assert.equal(saved().deviceId, USB.id)
})

test('at startup: back to the one chosen last time, now or once it’s plugged in, without a word if it isn’t', async () => {
  newPlayer()
  void out.restore()
  await wait(1000)
  await playsOutOf(USB)
  devices = [LAPTOP]
  // (Up to 1.4.34 its name got lost.)
  stored.set(KEY, JSON.stringify({ deviceId: USB.id, label: '' }))
  newPlayer()
  void out.restore()
  await wait(1000)
  await playsOutOf(LAPTOP, { ...USB, label: 'The chosen device' })
  assert.deepEqual(news, [])
  plugged(LAPTOP, USB)
  await play(2000)
  await playsOutOf(USB)
  assert.deepEqual([news, saved()], [['back USB Interface'], { deviceId: USB.id, label: USB.label }])
})

test('in a browser, nothing starts before the first click', async () => {
  newPlayer('suspended')
  void out.restore()
  await wait(10_000)
  assert.deepEqual([ctx.asked, ctx.state, out.id, out.away], [[`sink ${USB.id}`], 'suspended', USB.id, null])
  assert.equal(await out.start(), true)
  await playsOutOf(USB)
})
