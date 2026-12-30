// The console faders' link to a Behringer / Midas X32 on the local network: up to three of its
// channels, buses or DCAs, each with a fader (and mute) beside Player's Master.
//
// The X32 speaks OSC over UDP port 10023 and answers whatever address and port asked: an address
// with no value reads it, with a value sets it. `/xinfo` makes it say who it is, and `/xremote`
// makes it push every change to us for the next 10 seconds. This is the same protocol FaderLink
// uses; Player talks to the console directly, so FaderLink doesn't have to be running.
//
// Player only looks for consoles while it has a reason to: console faders are set up (so their
// console is found again, at whatever address it's on now), or the user is setting them up (a
// search, started by the picker). Otherwise it sends nothing on the network.

import dgram from 'node:dgram'
import fs from 'node:fs'
import os from 'node:os'
import { type ConsoleState, type ConsoleStrip, type ConsoleTarget, type KnownConsole, MAX_CONSOLE_FADERS } from '../src/platform/types'

const PORT = 10023
/** How often consoles are looked for, and the linked one asked how it is. */
const TICK_MS = 2000
/** A console that hasn't answered for this long has gone. */
const GONE_MS = 7000
/** Every address on the subnet is asked this often while no console is found (broadcasts may be filtered). */
const SWEEP_MS = 30_000
/** How long a search started from the Console Faders picker lasts (it's renewed while the picker is open). */
const SEARCH_MS = 60_000
/** The names of a console's strips are asked for again this often, and waited for this long. */
const NAMES_AGAIN_MS = 300
const NAMES_MS = 900
/** A mute or a fader move is sent again this often until the console says it has it, and for this long: then it has failed. */
const AGAIN_MS = 150
const TRY_MS = 1000
/**
 * How long one that failed shows as failed. No shorter than it takes to find that the console has
 * gone, so its strip doesn't go back to looking fine in between.
 */
const FAILED_MS = GONE_MS + TICK_MS
/** The X32 puts a fader on one of 1024 steps, up or down from where it was sent: that near, it's there. */
const NEAR = 1.5 / 1023

// ------------------------------------------------------------------------------- OSC

type OscArg = { type: 'i'; value: number } | { type: 'f'; value: number } | { type: 's'; value: string }

/** A string, its terminating zero, then zeros to the next multiple of 4 bytes. */
function oscString(s: string): Buffer {
  const raw = Buffer.from(s + '\0', 'utf8')
  return Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)])
}

export function encode(address: string, args: OscArg[] = []): Buffer {
  const parts = [oscString(address), oscString(',' + args.map((a) => a.type).join(''))]
  for (const a of args) {
    if (a.type === 's') {
      parts.push(oscString(a.value))
    } else {
      const b = Buffer.alloc(4)
      if (a.type === 'i') b.writeInt32BE(a.value)
      else b.writeFloatBE(a.value)
      parts.push(b)
    }
  }
  return Buffer.concat(parts)
}

export function decode(buf: Buffer): { address: string; args: (number | string)[] } | null {
  let off = 0
  const str = () => {
    const end = buf.indexOf(0, off)
    if (end < 0) throw new Error('truncated')
    const s = buf.toString('utf8', off, end)
    off = (end + 4) & ~3
    return s
  }
  try {
    const address = str()
    if (!address.startsWith('/')) return null
    const args: (number | string)[] = []
    if (off < buf.length) {
      const tags = str()
      if (tags.startsWith(',')) {
        for (const t of tags.slice(1)) {
          if (t === 'i' || t === 'f') {
            args.push(t === 'i' ? buf.readInt32BE(off) : buf.readFloatBE(off))
            off += 4
          } else if (t === 's') {
            args.push(str())
          } else {
            return null
          }
        }
      }
    }
    return { address, args }
  } catch {
    return null
  }
}

// --------------------------------------------------------------------------- strips

const two = (n: number) => String(n).padStart(2, '0')

/** Where a strip's on/off lives: 1 is on, 0 muted. DCAs have no /mix level. */
export const onAddress = (t: ConsoleTarget) =>
  t.kind === 'dca' ? `/dca/${t.number}/on` : `/${t.kind === 'channel' ? 'ch' : 'bus'}/${two(t.number)}/mix/on`

export const nameAddress = (t: ConsoleTarget) =>
  t.kind === 'dca' ? `/dca/${t.number}/config/name` : `/${t.kind === 'channel' ? 'ch' : 'bus'}/${two(t.number)}/config/name`

/** Where a strip's fader lives: 0–1, with 0 dB at 0.75 (the X32's own scale). */
export const faderAddress = (t: ConsoleTarget) =>
  t.kind === 'dca' ? `/dca/${t.number}/fader` : `/${t.kind === 'channel' ? 'ch' : 'bus'}/${two(t.number)}/mix/fader`

const COUNTS = { channel: 32, bus: 16, dca: 8 } as const

/** Every strip a fader can be linked to. */
export const ALL_TARGETS: ConsoleTarget[] = (['channel', 'bus', 'dca'] as const).flatMap((kind) =>
  Array.from({ length: COUNTS[kind] }, (_, i) => ({ kind, number: i + 1 })),
)

export function isTarget(v: unknown): v is ConsoleTarget {
  if (typeof v !== 'object' || !v) return false
  const t = v as ConsoleTarget
  return (t.kind === 'channel' || t.kind === 'bus' || t.kind === 'dca') && Number.isInteger(t.number) && t.number >= 1 && t.number <= COUNTS[t.kind]
}

const keyOf = (t: ConsoleTarget) => `${t.kind}:${t.number}`
const sameTargets = (a: ConsoleTarget[], b: ConsoleTarget[]) => a.length === b.length && a.every((t, i) => keyOf(t) === keyOf(b[i]))

/** Strips to give faders: real ones, each once, in order, no more than there's room for. */
export function cleanTargets(list: unknown): ConsoleTarget[] {
  if (!Array.isArray(list)) return []
  const out: ConsoleTarget[] = []
  for (const t of list) {
    if (isTarget(t) && !out.some((x) => keyOf(x) === keyOf(t))) out.push({ kind: t.kind, number: t.number })
  }
  return out.slice(0, MAX_CONSOLE_FADERS)
}

/** What's known of one fader's strip on the console: what it last said, never what was only asked of it (see Change). */
interface StripNow {
  label: string
  muted: boolean | null
  level: number | null
}

/** A mute or a fader move made here that the console hasn't said it has. */
interface Change {
  arg: Exclude<OscArg, { type: 's' }>
  /** When it was made: it's sent again for TRY_MS from then. */
  made: number
  /** It took the place of one that the console hadn't said it had either: an answer may still be about that one. */
  replaced: boolean
  /** Since when the console hasn't followed: a fader being dragged is changed all the time. */
  since: number
  /** It's taking longer than it should; the window is told. */
  slow: boolean
  /** It has taken so long that it doesn't look like it will. */
  failed: boolean
  timer: NodeJS.Timeout
}

// -------------------------------------------------------------------------- network

/** IPv4 networks this computer is on: broadcast address and every other host, as dotted strings. */
function localNetworks() {
  const toInt = (ip: string) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0
  const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')
  const nets: { broadcast: string; hosts: string[] }[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue
      const ip = toInt(a.address)
      const mask = toInt(a.netmask)
      const size = ~mask >>> 0
      if (size < 2) continue
      const base = (ip & mask) >>> 0
      const hosts: string[] = []
      // Small subnets only: sweeping more would be rude.
      if (size <= 1024) for (let h = 1; h < size; h++) if (((base | h) >>> 0) !== ip) hosts.push(toIp((base | h) >>> 0))
      nets.push({ broadcast: toIp((base | size) >>> 0), hosts })
    }
  }
  return nets
}

// -------------------------------------------------------------------------- service

interface Online {
  address: string
  model: string
  seen: number
}

export class ConsoleLink {
  private socket: dgram.Socket | null = null
  /** Player is quitting: nothing more is sent. */
  private stopped = false
  private timer: NodeJS.Timeout | null = null
  private ticks = 0
  private lastSweep = 0
  private consoles: KnownConsole[] = []
  /** The console and strips the faders are for; see choose(). */
  private current: { name: string; targets: ConsoleTarget[] } | null = null
  private online = new Map<string, Online>()
  /** Consoles already asked about this run, so a "Not Now" isn't asked again straight away. */
  private asked = new Set<string>()
  private newConsole: ConsoleState['newConsole'] = null
  /** The faders' strips as the console has them, by strip ("channel:4"). */
  private stripState = new Map<string, StripNow>()
  /** What was changed on them here, by address ("/ch/04/mix/on"), until the console says it has it. */
  private changes = new Map<string, Change>()
  private blocked = false
  /** The network questions of the current tick, and how many failed: blocked if all of them do. */
  private round = { sent: 0, failed: 0, done: 0 }
  /** Until when a search asked for by the user runs (see search()). */
  private searchUntil = 0
  private lastSent = ''
  /** Gather the replies while a console is asked for its strips' names. */
  private collectors = new Set<(from: string, address: string, value: unknown) => void>()

  constructor(
    private readonly file: string,
    private readonly onChange: (s: ConsoleState) => void,
  ) {}

  start() {
    this.consoles = this.load()
    this.choose()
    this.tick()
    this.timer = setInterval(() => this.tick(), TICK_MS)
  }

  /**
   * The socket, made the first time something is sent: with no faders set up Player never opens
   * one, so nothing asks about the network (Windows' firewall asks when a program first listens).
   * One that fails is dropped, and the next send makes another.
   */
  private ensureSocket(): dgram.Socket | null {
    if (this.socket || this.stopped) return this.socket
    const socket = dgram.createSocket('udp4')
    this.socket = socket
    socket.on('message', (msg, rinfo) => this.receive(msg, rinfo.address))
    socket.on('error', () => {
      if (this.socket === socket) this.socket = null
      try {
        socket.close()
      } catch {
        /* already closed */
      }
    })
    socket.bind(0, () => socket.setBroadcast(true))
    return socket
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.dropChanges()
    this.save()
    this.stopped = true
    this.socket?.close()
    this.socket = null
  }

  state(): ConsoleState {
    const b = this.fadersConsole()
    const online = b ? this.online.has(b.name) : false
    return {
      consoles: this.consoles.map((c) => ({ ...c, targets: c.targets.map((t) => ({ ...t })) })),
      online: [...this.online.keys()],
      faders: b
        ? {
            console: b.name,
            online,
            strips: b.targets.map((target) => {
              const now = this.stripState.get(keyOf(target))
              const mute = this.changes.get(onAddress(target))
              const move = this.changes.get(faderAddress(target))
              return {
                target: { ...target },
                label: now?.label ?? '',
                muted: online ? (now?.muted ?? null) : null,
                level: online ? (now?.level ?? null) : null,
                newMuted: mute?.slow ? { to: mute.arg.value === 0, failed: mute.failed } : null,
                newLevel: move?.slow ? { to: move.arg.value, failed: move.failed } : null,
              }
            }),
          }
        : null,
      models: Object.fromEntries([...this.online].map(([name, o]) => [name, o.model])),
      newConsole: this.newConsole,
      blocked: this.blocked && this.online.size === 0,
      searching: this.searching(),
    }
  }

  /**
   * Looks for consoles for the next minute, every address on the network included: the Console
   * Faders picker asks for this while it's open, when no faders are set up yet.
   */
  search() {
    const first = !this.searching()
    this.searchUntil = Date.now() + SEARCH_MS
    if (first) {
      this.lastSweep = 0
      this.tick()
    }
    this.emit()
  }

  async link(name: string, targets: ConsoleTarget[]) {
    let c = this.consoles.find((x) => x.name === name)
    if (!c) {
      const seen = this.online.get(name) ?? (this.newConsole?.name === name ? this.newConsole : null)
      if (!seen) throw new Error(`Console “${name}” isn’t on the network`)
      c = { name, model: seen.model, address: seen.address, lastSeen: Date.now(), targets: [] }
      this.consoles.push(c)
    }
    c.targets = cleanTargets(targets)
    if (this.newConsole?.name === name) this.newConsole = null
    this.save()
    // A console just linked by hand is the one the faders show.
    this.choose(c.targets.length ? name : undefined)
    this.emit()
  }

  async forget(name: string) {
    this.consoles = this.consoles.filter((c) => c.name !== name)
    // Not asked about as a new console straight away, just because it's still on the network.
    this.asked.add(name)
    if (this.newConsole?.name === name) this.newConsole = null
    this.save()
    this.choose()
    this.emit()
  }

  /** Fader `index`'s strip; throws when its console can't be reached. */
  private reach(index: number): ConsoleTarget {
    const b = this.fadersConsole()
    const target = b?.targets[index]
    if (!b || !this.online.has(b.name)) throw new Error('The console isn’t on the network')
    if (!target) throw new Error('There’s no such console fader')
    return target
  }

  private stripNow(target: ConsoleTarget): StripNow {
    let now = this.stripState.get(keyOf(target))
    if (!now) this.stripState.set(keyOf(target), (now = { label: '', muted: null, level: null }))
    return now
  }

  async setMuted(index: number, muted: boolean) {
    this.change(onAddress(this.reach(index)), { type: 'i', value: muted ? 0 : 1 })
  }

  async setLevel(index: number, level: number) {
    this.change(faderAddress(this.reach(index)), { type: 'f', value: Math.max(0, Math.min(1, level)) })
  }

  /**
   * Changes something on the faders' console. What's sent can get lost, and the console may have
   * just gone, so it's sent again until the console says it has it (see heard()), and the strip
   * keeps showing what the console has until then.
   */
  private change(address: string, arg: Change['arg']) {
    const now = Date.now()
    const last = this.changes.get(address)
    if (last && now - last.made < TRY_MS) {
      // Pressed again, or the fader dragged on, while the last one is still being sent: this one goes in its place.
      Object.assign(last, { arg, made: now, replaced: true })
    } else {
      this.dropChange(address)
      this.changes.set(address, { arg, made: now, replaced: false, since: now, slow: false, failed: false, timer: this.sendLater(address) })
    }
    this.sendChange(address, arg)
    this.emit()
  }

  /** Sends a change, and asks the console what it has now. */
  private sendChange(address: string, arg: Change['arg']) {
    const at = this.current && this.online.get(this.current.name)
    if (!at) return
    this.send(encode(address, [arg]), at.address, true)
    this.send(encode(address), at.address, true)
  }

  private sendLater(address: string) {
    return setTimeout(() => this.sendAgain(address), AGAIN_MS)
  }

  /** The console hasn't followed a change for a while: it's sent again, or given up on. */
  private sendAgain(address: string) {
    const c = this.changes.get(address)
    if (!c) return
    const now = Date.now()
    c.slow = true
    if (now - c.made < TRY_MS) {
      if (now - c.since >= TRY_MS) c.failed = true
      c.timer = this.sendLater(address)
      this.sendChange(address, c.arg)
    } else {
      // Given up on: a change made when no one expects it any more (the computer slept meanwhile,
      // say) would be worse.
      c.failed = true
      c.timer = setTimeout(() => {
        this.dropChange(address)
        this.emit()
      }, FAILED_MS)
    }
    this.emit()
  }

  /** The console said what it has at an address (`news`: not what it had before). Is that what was changed there? */
  private heard(address: string, value: number, news: boolean) {
    const c = this.changes.get(address)
    if (!c) return
    const now = Date.now()
    const justMade = now - c.made < AGAIN_MS
    const has = Math.abs(value - c.arg.value) <= NEAR
    if (has && !(c.replaced && justMade)) return this.dropChange(address)
    if (!justMade || !(has || news)) return
    // It follows the hand that's dragging the fader, a little behind. (Once that has let go, it's
    // only a late answer from partway.)
    c.since = now
    c.slow = c.failed = false
    clearTimeout(c.timer)
    c.timer = this.sendLater(address)
  }

  /** A change the console has, or that doesn't matter any more: it isn't sent again. */
  private dropChange(address: string) {
    clearTimeout(this.changes.get(address)?.timer)
    this.changes.delete(address)
  }

  private dropChanges() {
    for (const address of this.changes.keys()) this.dropChange(address)
  }

  /** Asks an online console for the names of everything a console fader can link to. */
  strips(name: string): Promise<ConsoleStrip[]> {
    const away = new Error(`Console “${name}” isn’t on the network`)
    const at = this.online.get(name)
    if (!at) return Promise.reject(away)
    const missing = new Set(ALL_TARGETS.map(nameAddress))
    const names = new Map<string, string>()
    return new Promise((resolve, reject) => {
      const ask = () => missing.forEach((address) => this.send(encode(address), at.address, true))
      const done = () => {
        clearInterval(again)
        clearTimeout(late)
        this.collectors.delete(collect)
        // (It names every strip, those without a name too: not one answer means that it's gone.)
        if (!names.size) reject(away)
        else resolve(ALL_TARGETS.map((target) => ({ target, label: names.get(nameAddress(target)) ?? '' })))
      }
      const collect = (from: string, address: string, value: unknown) => {
        if (from !== at.address || typeof value !== 'string' || !missing.delete(address)) return
        names.set(address, value)
        if (!missing.size) done()
      }
      const again = setInterval(ask, NAMES_AGAIN_MS)
      const late = setTimeout(done, NAMES_MS)
      this.collectors.add(collect)
      ask()
    })
  }

  // ------------------------------------------------------------------------ internals

  /** The linked console the faders are showing (see choose()). */
  private fadersConsole(): KnownConsole | null {
    return (this.current && this.consoles.find((c) => c.name === this.current!.name && c.targets.length)) || null
  }

  /**
   * Decides which linked console the faders are for. It stays with the one it has while that one
   * is on the network, so two linked consoles online at once can't make them flip between them.
   * Otherwise: `prefer` (just linked by hand), else the linked console online that was seen most
   * recently, else the most recently seen of all (not shown until it's back). When the choice
   * changes, what was known of the old strips is dropped and the console is asked. True if it changed.
   */
  private choose(prefer?: string): boolean {
    const linked = this.consoles.filter((c) => c.targets.length)
    const online = linked.filter((c) => this.online.has(c.name))
    const latest = (list: KnownConsole[]) => [...list].sort((a, b) => b.lastSeen - a.lastSeen)[0] ?? null
    const preferred = prefer ? linked.find((c) => c.name === prefer) : undefined
    const kept = linked.find((c) => c.name === this.current?.name)
    const next =
      preferred ?? (kept && (this.online.has(kept.name) || online.length === 0) ? kept : (latest(online) ?? latest(linked)))
    const changed = next?.name !== this.current?.name || !sameTargets(next?.targets ?? [], this.current?.targets ?? [])
    this.current = next?.targets.length ? { name: next.name, targets: next.targets.map((t) => ({ ...t })) } : null
    if (changed) {
      this.dropChanges()
      this.stripState.clear()
      this.pollFaders(true)
    }
    return changed
  }

  private tick() {
    this.ticks++
    const now = Date.now()

    // Consoles that stopped answering have gone.
    let changed = false
    for (const [name, o] of this.online) {
      if (now - o.seen > GONE_MS) {
        this.online.delete(name)
        changed = true
      }
    }
    if (changed) {
      this.choose()
      // Gone: what it said of its strips is out of date (the names stay).
      if (!this.fadersOnline()) {
        this.dropChanges()
        for (const now of this.stripState.values()) Object.assign(now, { muted: null, level: null })
      }
    }

    // Nothing to look for: no faders, and no one setting them up. Stay quiet on the network.
    // (emit() sends only what changed: a search that has just ended, say.)
    if (!this.hasFaders() && !this.searching()) {
      this.emit()
      return
    }

    // Who's there: every remembered console directly, then a broadcast on each network.
    // (Only the broadcasts' errors count as "blocked": a remembered console that's switched
    // off can make its own address fail too.)
    const xinfo = encode('/xinfo')
    for (const c of this.consoles) this.send(xinfo, c.address, true)
    const nets = localNetworks()
    this.round = { sent: 0, failed: 0, done: 0 }
    this.send(xinfo, '255.255.255.255')
    for (const n of nets) this.send(xinfo, n.broadcast)
    if (this.online.size === 0 && now - this.lastSweep > SWEEP_MS) {
      this.lastSweep = now
      for (const n of nets) for (const h of n.hosts) this.send(xinfo, h, true)
    }

    this.pollFaders(this.ticks % 4 === 1)
    this.emit()
  }

  /** Faders are set up: their console is looked for all the time. */
  private hasFaders() {
    return this.consoles.some((c) => c.targets.length)
  }

  private searching() {
    return Date.now() < this.searchUntil
  }

  private fadersOnline() {
    const b = this.fadersConsole()
    return !!b && this.online.has(b.name)
  }

  /** Asks the faders' console how their strips are; with `subscribe`, renews /xremote too. */
  private pollFaders(subscribe: boolean) {
    const b = this.fadersConsole()
    const at = b && this.online.get(b.name)
    if (!b || !at) return
    if (subscribe) this.send(encode('/xremote'), at.address)
    for (const t of b.targets) {
      this.send(encode(onAddress(t)), at.address)
      this.send(encode(nameAddress(t)), at.address)
      this.send(encode(faderAddress(t)), at.address)
    }
  }

  private receive(msg: Buffer, from: string) {
    const m = decode(msg)
    if (!m) return
    this.blocked = false

    if (m.address === '/xinfo') {
      const [, name, model] = m.args
      if (typeof name !== 'string' || !name) return
      const wasOnline = this.online.has(name)
      this.online.set(name, { address: from, model: String(model ?? ''), seen: Date.now() })
      const known = this.consoles.find((c) => c.name === name)
      if (known) {
        known.lastSeen = Date.now()
        if (known.address !== from || known.model !== model) {
          known.address = from
          known.model = String(model ?? known.model)
          this.save()
        }
      } else if (this.hasFaders() && !this.searching() && !this.newConsole && !this.asked.has(name)) {
        // Another console, with faders already set up: ask about it once. (While the user is
        // setting them up, the picker shows the consoles found instead.)
        this.asked.add(name)
        this.newConsole = { name, model: String(model ?? ''), address: from }
      }
      if (!wasOnline) {
        // A linked console arriving may take over faders whose console is away.
        if (!this.choose() && this.fadersConsole()?.name === name) this.pollFaders(true)
        this.emit()
      }
      return
    }

    for (const collect of this.collectors) collect(from, m.address, m.args[0])

    // The faders' strips: replies to our questions, or pushed when they change on the console.
    const b = this.fadersConsole()
    const at = b && this.online.get(b.name)
    if (!b || !at || at.address !== from) return
    const value = m.args[0]
    for (const t of b.targets) {
      const now = this.stripNow(t)
      const { muted, level } = now
      if (m.address === onAddress(t) && typeof value === 'number') {
        now.muted = value === 0
        this.heard(m.address, value, now.muted !== muted)
      } else if (m.address === nameAddress(t) && typeof value === 'string') {
        now.label = value
      } else if (m.address === faderAddress(t) && typeof value === 'number' && Number.isFinite(value)) {
        // Rounded: a float32 from the console (0.6000000238…), and the X32 has 1024 steps anyway.
        now.level = Math.round(Math.max(0, Math.min(1, value)) * 10000) / 10000
        this.heard(m.address, value, now.level !== level)
      } else {
        continue
      }
      this.emit()
      return
    }
  }

  /**
   * `quiet`: its failure doesn't count. Otherwise it's one of a tick's broadcasts: macOS refuses
   * them all until Player is allowed the local network (Local Network privacy), so when all of
   * them fail Player is blocked, and once they go through again (allowed) it isn't.
   */
  private send(packet: Buffer, address: string, quiet = false) {
    const round = this.round
    if (!quiet) round.sent++
    this.ensureSocket()?.send(packet, PORT, address, (err) => {
      if (quiet || round !== this.round) return
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code === 'EHOSTUNREACH' || code === 'EPERM' || code === 'ENETDOWN') round.failed++
      if (++round.done < round.sent) return
      const blocked = round.failed === round.sent
      if (blocked !== this.blocked) {
        this.blocked = blocked
        this.emit()
      }
    })
  }

  /** Tells the window, when anything it shows has changed (when each was last seen shows only once it has gone). */
  private emit() {
    const s = this.state()
    const json = JSON.stringify(s, (key, value) => (key === 'lastSeen' ? undefined : value))
    if (json === this.lastSent) return
    this.lastSent = json
    this.onChange(s)
  }

  private load(): KnownConsole[] {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const list: unknown[] = Array.isArray(data?.consoles) ? data.consoles : []
      return list.flatMap((c) => {
        const k = c as KnownConsole
        if (typeof k?.name !== 'string' || !k.name || typeof k.address !== 'string') return []
        return [{
          name: k.name,
          model: typeof k.model === 'string' ? k.model : '',
          address: k.address,
          lastSeen: typeof k.lastSeen === 'number' ? k.lastSeen : 0,
          // Saved before there were three: its one strip.
          targets: cleanTargets(Array.isArray(k.targets) ? k.targets : [(k as { target?: unknown }).target]),
        }]
      })
    } catch {
      return []
    }
  }

  /** Saved whole or not at all (a new file renamed over the old one), so a crash can't lose the consoles. */
  private save() {
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      // `target` too (the first fader's strip): a Player from before the faders keeps its first one.
      const consoles = this.consoles.map((c) => ({ ...c, target: c.targets[0] ?? null }))
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, consoles }, null, 2))
      fs.renameSync(tmp, this.file)
    } catch {
      /* not writable: remembered for this run only */
      fs.rmSync(tmp, { force: true })
    }
  }
}
