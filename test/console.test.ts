// The console faders (electron/console.ts) with a stand-in X32: nothing goes on the network, and the
// tests move the clock themselves.

import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { ALL_TARGETS, ConsoleLink, decode, encode, nameAddress } from '../electron/console'
import type { ConsoleStrip, ConsoleTarget } from '../src/platform/types'

const NAME = 'X32-TEST'
const ADDRESS = '192.0.2.10'
const BAND: ConsoleTarget = { kind: 'dca', number: 5 }
const VOICES: ConsoleTarget = { kind: 'dca', number: 6 }

/** The stand-in: it answers a little after it's asked, and never says what it wasn't asked. */
const desk = {
  /** What it has, by address: for a strip's on/off, 1 is on and 0 muted. */
  has: {} as Record<string, number | string>,
  /** Every change sent to it ("/dca/5/on 0"), those that got lost too. */
  sent: [] as string[],
  /** How long an answer takes, in ms. */
  lag: 5,
  /** Off the network: nothing gets there, or back. */
  gone: false,
  /** How many of the next changes get lost on the way. */
  losing: 0,
  /** Its answers get lost; what's sent to it arrives. */
  silent: false,
  /** It answers, but keeps everything as it is. */
  stubborn: false,
  /** Of the questions about names, every so many get lost (0: none), and how many were asked. */
  losingNames: 0,
  names: 0,
}

/** Where the X32 puts a fader: it has 1024 steps. Down to the next one here, the farthest it could be. */
const step = (level: number) => Math.fround(Math.floor(level * 1023) / 1023)

class FakeSocket extends EventEmitter {
  bind(_port: number, done: () => void) {
    done()
  }
  setBroadcast() {}
  close() {}
  send(packet: Buffer, _port: number, address: string, done: (err: Error | null) => void) {
    done(null)
    const m = decode(packet)
    if (!m || address !== ADDRESS) return
    if (m.args.length) {
      const value = m.args[0] as number
      desk.sent.push(`${m.address} ${Math.round(value * 1000) / 1000}`)
      if (desk.losing > 0) desk.losing--
      else if (!desk.gone && !desk.stubborn) desk.has[m.address] = m.address.endsWith('/fader') ? step(value) : value
      return
    }
    if (desk.gone) return
    if (m.address.endsWith('/name') && ++desk.names % desk.losingNames === 0) return
    const value = m.address === '/xinfo' ? null : desk.has[m.address]
    if (value === undefined || desk.silent) return
    const reply =
      value === null
        ? encode('/xinfo', [ADDRESS, NAME, 'X32C', '4.06'].map((s) => ({ type: 's', value: s })))
        : encode(m.address, [typeof value === 'string' ? { type: 's', value } : { type: m.address.endsWith('/on') ? 'i' : 'f', value }])
    setTimeout(() => !desk.gone && this.emit('message', reply, { address: ADDRESS }), desk.lag)
  }
}

let dir = ''
let link: ConsoleLink
/** How often the window was told that something changed. */
let told = 0

const strip = (i = 0) => link.state().faders!.strips[i]

/** The strip shows its fader at this level, give or take one of its steps. */
function at(level: number, i = 0) {
  const shown = strip(i).level ?? NaN
  assert.ok(Math.abs(shown - level) < 0.0012, `shown at ${shown}, not ${level}`)
}

/** Drags fader `i` from one level to another as a hand does: a move for every frame. */
function drag(from: number, to: number, moves: number, each?: () => void, i = 0) {
  for (let n = 1; n <= moves; n++) {
    void link.setLevel(i, from + ((to - from) * n) / moves)
    each?.()
    wait(16, each)
  }
}

/** Lets time pass, a millisecond at a time, so what one timer starts runs in turn. */
function wait(ms: number, each?: () => void) {
  for (let i = 0; i < ms; i++) {
    mock.timers.tick(1)
    each?.()
  }
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 })
  mock.method(dgram, 'createSocket', () => new FakeSocket())
  mock.method(os, 'networkInterfaces', () => ({}))
  Object.assign(desk, { sent: [], lag: 5, gone: false, losing: 0, silent: false, stubborn: false, losingNames: 0, names: 0 })
  desk.has = {}
  for (const [t, name] of [[BAND, 'Band'], [VOICES, 'Voices']] as const) {
    Object.assign(desk.has, { [`/dca/${t.number}/on`]: 1, [`/dca/${t.number}/fader`]: step(0.75), [`/dca/${t.number}/config/name`]: name })
  }
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-console-'))
  const file = path.join(dir, 'consoles.json')
  const console = { name: NAME, model: 'X32C', address: ADDRESS, lastSeen: 1, targets: [BAND, VOICES] }
  fs.writeFileSync(file, JSON.stringify({ version: 1, consoles: [console] }))
  link = new ConsoleLink(file, () => told++)
  link.start()
  wait(50)
  assert.deepEqual([strip().label, strip().muted], ['Band', false])
  at(0.75)
})

afterEach(() => {
  link.stop()
  mock.timers.reset()
  mock.restoreAll()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a mute shows once the console says it has it, not before', async () => {
  await link.setMuted(0, true)
  assert.equal(strip().muted, false)
  wait(10)
  assert.equal(strip().muted, true)
  assert.equal(strip().newMuted, null)
  // It has it: nothing more to send.
  wait(5000)
  assert.deepEqual(desk.sent, ['/dca/5/on 0'])
})

test('an unmute, too, shows only once the console says so', async () => {
  desk.has['/dca/5/on'] = 0
  wait(2000)
  assert.equal(strip().muted, true)
  await link.setMuted(0, false)
  assert.equal(strip().muted, true)
  wait(10)
  assert.equal(strip().muted, false)
  assert.equal(strip().newMuted, null)
})

test('a mute that got lost on the way is sent again', async () => {
  desk.losing = 2
  await link.setMuted(0, true)
  wait(200)
  assert.equal(strip().muted, false)
  assert.deepEqual(strip().newMuted, { to: true, failed: false })
  wait(200)
  assert.equal(desk.has['/dca/5/on'], 0)
  assert.equal(strip().muted, true)
  assert.equal(strip().newMuted, null)
})

test('with the console gone, it never shows as muted, and says about a second later that it failed', async () => {
  desk.gone = true
  await link.setMuted(0, true)
  const pressed = Date.now()
  let failedAfter = 0
  wait(9000, () => {
    assert.notEqual(strip().muted, true)
    if (!link.state().faders!.online) return
    if (!failedAfter && strip().newMuted?.failed) failedAfter = Date.now() - pressed
    // It has been taking long, and from when it failed until it's found that the console has gone, that shows.
    if (Date.now() - pressed >= 200) assert.deepEqual(strip().newMuted, { to: true, failed: failedAfter > 0 })
  })
  assert.equal(link.state().faders!.online, false)
  assert.ok(failedAfter > 500 && failedAfter <= 1200, `failed after ${failedAfter} ms`)
  assert.ok(desk.sent.length >= 3 && desk.sent.length <= 8, `sent ${desk.sent.length} times`)
})

test('once given up on, it isn’t sent later by itself, when the console is back', async () => {
  desk.gone = true
  await link.setMuted(0, true)
  wait(1500)
  const sent = desk.sent.length
  desk.gone = false
  wait(10_000)
  assert.equal(desk.sent.length, sent)
  assert.equal(desk.has['/dca/5/on'], 1)
  assert.equal(strip().muted, false)
  assert.equal(strip().newMuted, null)
})

test('a computer that slept meanwhile doesn’t send it when it wakes up', async () => {
  desk.gone = true
  await link.setMuted(0, true)
  wait(100)
  const sent = desk.sent.length
  desk.gone = false
  mock.timers.setTime(Date.now() + 60_000)
  wait(3000)
  assert.equal(desk.sent.length, sent)
  assert.equal(desk.has['/dca/5/on'], 1)
  assert.equal(strip().muted, false)
})

test('a mute the console took, though its answers got lost, shows as soon as it answers again', async () => {
  desk.silent = true
  await link.setMuted(0, true)
  wait(1200)
  assert.equal(strip().muted, false)
  assert.equal(strip().newMuted?.failed, true)
  desk.silent = false
  wait(2100)
  assert.equal(strip().muted, true)
  assert.equal(strip().newMuted, null)
})

test('a console that answers but doesn’t take it: shown as it is, and that it failed', async () => {
  desk.stubborn = true
  await link.setMuted(0, true)
  wait(1200, () => assert.equal(strip().muted, false))
  assert.equal(strip().newMuted?.failed, true)
  // Long enough to be seen, though the console has answered since.
  wait(5000)
  assert.equal(strip().newMuted?.failed, true)
  wait(5000)
  assert.equal(strip().newMuted, null)
})

test('a second press takes the first one’s place: the first isn’t sent again', async () => {
  desk.gone = true
  await link.setMuted(0, true)
  wait(50)
  await link.setMuted(0, false)
  const first = desk.sent.indexOf('/dca/5/on 1')
  wait(3000)
  assert.ok(first > 0)
  assert.ok(desk.sent.slice(first).every((x) => x === '/dca/5/on 1'), desk.sent.join(', '))
  assert.ok(desk.sent.length - first <= 8, `sent ${desk.sent.length - first} times`)
  assert.deepEqual(strip().newMuted, { to: false, failed: true })
})

test('pressing again after it failed starts over', async () => {
  desk.stubborn = true
  await link.setMuted(0, true)
  wait(9200)
  assert.deepEqual(strip().newMuted, { to: true, failed: true })
  await link.setMuted(0, true)
  // The first one would stop showing as failed about now; that's not to end this one.
  wait(870, () => assert.notEqual(strip().newMuted?.failed, true))
  assert.deepEqual(strip().newMuted, { to: true, failed: false })
  desk.stubborn = false
  wait(100)
  assert.equal(strip().muted, true)
  assert.equal(strip().newMuted, null)
})

test('pressed over and over with the console gone, it still says that it failed', async () => {
  desk.gone = true
  for (let n = 0; n < 8; n++) {
    await link.setMuted(0, true)
    wait(200)
    if (n >= 5) assert.deepEqual(strip().newMuted, { to: true, failed: true })
  }
  assert.equal(strip().muted, false)
})

test('pressed faster than the console answers: an answer about an earlier press isn’t taken for one about the last', async () => {
  desk.lag = 60
  await link.setMuted(0, true)
  wait(20)
  await link.setMuted(0, false)
  wait(20)
  desk.losing = 1
  await link.setMuted(0, true)
  // It says it was muted (the first press), then that it's on (the second; the third got lost).
  wait(80)
  assert.equal(strip().muted, false)
  wait(200)
  assert.equal(strip().muted, true)
  assert.equal(strip().newMuted, null)
})

test('each fader waits for its own answer', async () => {
  desk.losing = 1
  await link.setMuted(0, true)
  await link.setMuted(1, true)
  wait(152)
  assert.deepEqual([strip(0).muted, strip(1).muted], [false, true])
  assert.deepEqual([strip(0).newMuted?.to, strip(1).newMuted], [true, null])
  wait(500)
  assert.deepEqual([strip(0).muted, strip(1).muted], [true, true])
})

test('a fader shows where the console has it, not where it was only asked to be', async () => {
  await link.setLevel(0, 0.4)
  at(0.75)
  wait(10)
  at(0.4)
  assert.equal(strip().newLevel, null)
  // It has it: nothing more to send.
  wait(5000)
  assert.deepEqual(desk.sent, ['/dca/5/fader 0.4'])
})

test('a fader move that got lost is sent again', async () => {
  desk.losing = 2
  await link.setLevel(0, 0)
  wait(200)
  at(0.75)
  assert.deepEqual(strip().newLevel, { to: 0, failed: false })
  wait(200)
  at(0)
  assert.equal(strip().newLevel, null)
})

test('a drag whose end got lost: only where it ended is sent again', () => {
  drag(0.75, 0.3, 30)
  desk.losing = 3
  drag(0.3, 0.2, 3)
  at(0.3)
  const dragged = desk.sent.length
  wait(150)
  at(0.2)
  wait(5000)
  assert.equal(strip().newLevel, null)
  // Once more than it takes, at most: an answer that comes this soon could be about a move before.
  const again = desk.sent.slice(dragged)
  assert.ok(again.length <= 2 && again.every((x) => x === '/dca/5/fader 0.2'), again.join(', '))
})

test('pulled all the way down as the console goes: it never shows as down, and says that it failed', async () => {
  desk.gone = true
  await link.setLevel(0, 0)
  let failedAfter = 0
  const moved = Date.now()
  wait(9000, () => {
    if (!link.state().faders!.online) return
    at(0.75)
    if (!failedAfter && strip().newLevel?.failed) failedAfter = Date.now() - moved
    if (Date.now() - moved >= 200) assert.deepEqual(strip().newLevel, { to: 0, failed: failedAfter > 0 })
  })
  assert.equal(link.state().faders!.online, false)
  assert.ok(failedAfter > 500 && failedAfter <= 1200, `failed after ${failedAfter} ms`)
  // Back: it's where the console kept it, and nothing is sent by itself.
  const sent = desk.sent.length
  desk.gone = false
  wait(10_000)
  at(0.75)
  assert.equal(desk.sent.length, sent)
})

test('a console that follows a drag a little behind isn’t taken for one that doesn’t', () => {
  desk.lag = 120
  drag(0.75, 0.2, 60, () => assert.equal(strip().newLevel, null))
  wait(140, () => assert.equal(strip().newLevel, null))
  at(0.2)
})

test('once it’s let go, an answer from partway through the drag doesn’t put the fader back there', async () => {
  desk.silent = true
  await link.setLevel(0, 0.5)
  desk.gone = true
  await link.setLevel(0, 0.2)
  wait(200)
  // The console answers again, but the next try gets lost: what it says it has is the move before.
  Object.assign(desk, { silent: false, gone: false, losing: 1 })
  wait(150)
  at(0.5)
  assert.deepEqual(strip().newLevel, { to: 0.2, failed: false })
  wait(150)
  at(0.2)
  assert.equal(strip().newLevel, null)
})

test('the network drops during a drag: that shows a second later, and the fader catches up once it’s back', () => {
  drag(0.75, 0.6, 20)
  desk.gone = true
  drag(0.6, 0.4, 80)
  at(0.6)
  assert.equal(strip().newLevel?.failed, true)
  desk.gone = false
  drag(0.4, 0.3, 12)
  wait(10)
  at(0.3)
  assert.equal(strip().newLevel, null)
})

test('a drag that goes on long after the console has gone ends with it: nothing is sent once it’s let go', () => {
  desk.gone = true
  drag(0.75, 0, 150)
  wait(1200)
  const sent = desk.sent.length
  desk.gone = false
  wait(5000)
  assert.equal(desk.sent.length, sent)
  at(0.75)
})

test('a fader moved at the console shows where it is now', () => {
  desk.has['/dca/5/fader'] = step(0.5)
  wait(2010)
  at(0.5)
  assert.equal(desk.sent.length, 0)
})

test('a move that failed still says so when that fader is moved at the console', async () => {
  desk.stubborn = true
  await link.setLevel(0, 0)
  wait(1200)
  desk.has['/dca/5/fader'] = step(0.5)
  wait(2500, () => assert.deepEqual(strip().newLevel, { to: 0, failed: true }))
  at(0.5)
})

test('a mute and a move of one fader each wait for their own answer', async () => {
  desk.losing = 1
  await link.setMuted(0, true)
  await link.setLevel(0, 0.4)
  wait(152)
  at(0.4)
  assert.equal(strip().muted, false)
  assert.deepEqual([strip().newMuted, strip().newLevel], [{ to: true, failed: false }, null])
  wait(200)
  assert.equal(strip().muted, true)
})

for (const [what, change] of [
  ['the faders are removed', () => link.link(NAME, [])],
  ['the fader is given another strip', () => link.link(NAME, [VOICES])],
  ['the console is forgotten', () => link.forget(NAME)],
  ['Player quits', async () => link.stop()],
] as const) {
  test(`nothing more is sent once ${what}`, async () => {
    desk.losing = 100
    await link.setMuted(0, true)
    await link.setLevel(0, 0)
    wait(20)
    const sent = desk.sent.length
    await change()
    wait(5000)
    assert.equal(desk.sent.length, sent)
  })
}

test('a console that has gone takes the press with it', async () => {
  desk.gone = true
  wait(7450)
  await link.setMuted(0, true)
  await link.setLevel(0, 0)
  wait(400)
  assert.deepEqual([link.state().faders!.online, strip().newMuted], [true, { to: true, failed: false }])
  wait(200)
  assert.equal(link.state().faders!.online, false)
  assert.deepEqual([strip().muted, strip().newMuted, strip().level, strip().newLevel], [null, null, null, null])
  const sent = desk.sent.length
  desk.gone = false
  wait(10_000)
  assert.equal(link.state().faders!.online, true)
  assert.deepEqual([strip().muted, strip().newMuted, desk.sent.length], [false, null, sent])
})

test('the window isn’t told anything while nothing changes', async () => {
  told = 0
  wait(20_000)
  assert.equal(told, 0)
  // When it was last seen is right once it has gone, though.
  const seen = Date.now()
  desk.gone = true
  wait(10_000)
  assert.equal(told, 1)
  assert.deepEqual(link.state().online, [])
  assert.ok(seen - link.state().consoles[0].lastSeen <= 2000)
})

/** Asks for all the names of the console, and how long that takes. */
function askNames() {
  const asked = Date.now()
  const got = { names: null as string[] | null, ms: 0 }
  void link.strips(NAME).then((strips: ConsoleStrip[]) => Object.assign(got, { names: strips.map((s) => s.label), ms: Date.now() - asked }))
  return got
}
async function waitForNames(ms: number) {
  for (let i = 0; i < ms; i += 10) {
    wait(10)
    await new Promise((done) => setImmediate(done))
  }
}
const ALL_NAMES = ALL_TARGETS.map((t) => `${t.kind} ${t.number}`)
const nameAll = () => ALL_TARGETS.forEach((t, i) => (desk.has[nameAddress(t)] = ALL_NAMES[i]))

test('the names of its strips: there as soon as they have all come', async () => {
  nameAll()
  const got = askNames()
  await waitForNames(20)
  assert.deepEqual(got.names, ALL_NAMES)
  // Once for each, and no more.
  const asked = desk.names
  await waitForNames(1500)
  assert.ok(desk.names - asked <= 2, `asked ${desk.names - asked} more times`)
})

test('asked for twice at once, both get all of them', async () => {
  nameAll()
  desk.lag = 200
  const first = askNames()
  await waitForNames(100)
  const second = askNames()
  await waitForNames(300)
  assert.deepEqual([first.names, second.names], [ALL_NAMES, ALL_NAMES])
})

test('names that get lost on the way are asked for again', async () => {
  nameAll()
  desk.losingNames = 7
  const got = askNames()
  await waitForNames(900)
  assert.deepEqual(got.names, ALL_NAMES)
  assert.ok(got.ms > 300 && got.ms < 700, `took ${got.ms} ms`)
})

test('names that never come aren’t waited for forever', async () => {
  nameAll()
  delete desk.has[nameAddress(ALL_TARGETS[3])]
  const got = askNames()
  await waitForNames(880)
  assert.equal(got.names, null)
  await waitForNames(30)
  assert.deepEqual(got.names, ALL_NAMES.map((n, i) => (i === 3 ? '' : n)))
  // None at all: the console has just gone.
  desk.gone = true
  const nothing = link.strips(NAME).then(
    () => 'names',
    (e: Error) => e.message,
  )
  await waitForNames(910)
  assert.match(await nothing, /isn’t on the network/)
})
