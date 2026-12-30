// The Random Countdown, Fade Out Music and Outro boxes' link to Lumen
// (github.com/BlueMoon1337/lumen), the presentation app, on this computer or another one on the
// local network.
//
// Lumen Remote is JSON over UDP port 57312 (Lumen's src-tauri/src/remote.rs). Player asks
// `{"app":"lumen-remote","v":1,"cmd":"hello"}` and each Lumen answers with its name and what it can
// do; `{"cmd":"play","what":"random-countdown"|"outro"|"fade-music","id":…}` does it (a fade with
// its "seconds"), and Lumen answers whether it did. Player only asks while the boxes are showing (Settings ▸ Connections ▸ Show Lumen Features): one
// question to the network every few seconds, so a box can say whether Lumen is there.
//
// Pairing (Lumen 1.0.22 and later): Lumen on another computer only plays for a Player paired with
// it. `{"cmd":"pair","player":…,"device":…}` makes Lumen show a six-digit code; sending it back
// (`"code"`) gets a secret token, kept in lumen.json in Player's settings folder by Lumen's id and
// sent with each play (never in the hellos, which go to the whole network). Lumen on this computer
// needs no pairing.

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import fs from 'node:fs'
import os from 'node:os'
import type { LumenPairResult, LumenPlayResult, LumenState, LumenWhat } from '../src/platform/types'

const PORT = 57312
const APP = 'lumen-remote'
/** How often Lumen is asked who's there while the boxes show. */
const LOOK_MS = 4000
/** A Lumen that hasn't answered for this long has gone. */
const GONE_MS = 10_000
/** How long a play request waits for Lumen's answer. */
const REPLY_MS = 2500

interface Found {
  name: string
  /** Where it answered from on the network (not this computer's loopback). */
  address: string
  /** When it last answered on 127.0.0.1, i.e. it's on this computer (0: never). */
  local: number
  version: string
  ready: boolean
  allowed: boolean
  countdowns: number
  outro: string | null
  music: string | null
  logo: string | null
  can: Partial<Record<LumenWhat, string | null>> | null
  seen: number
  /** Lumen's own id (1.0.22 and later), which its token is kept by. */
  id: string | null
  /** It plays only for paired Players (1.0.22 and later). */
  pairing: boolean
  /** It says this Player is paired (or on this computer, where none is needed). */
  paired: boolean
}

/** What Player keeps: its own id, and the token each Lumen gave it, by Lumen's id. */
interface Saved {
  player: string
  tokens: Record<string, string>
}

/** This computer's name, as its user knows it ("Jason's iMac"): what Lumen shows when pairing. */
function computerName(): string {
  if (process.platform === 'darwin') {
    try {
      const name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim()
      if (name) return name
    } catch {
      /* the host name will do */
    }
  }
  return os.hostname().replace(/\.local$/, '') || 'Player'
}

/** The broadcast address of each IPv4 network this computer is on. */
function broadcasts(): string[] {
  const toInt = (ip: string) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0
  const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')
  const out: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue
      const mask = toInt(a.netmask)
      out.push(toIp(((toInt(a.address) & mask) | ~mask) >>> 0))
    }
  }
  return out
}

export class LumenLink {
  private socket: dgram.Socket | null = null
  /** Player is quitting: nothing more is sent. */
  private stopped = false
  private timer: NodeJS.Timeout | null = null
  private found = new Map<string, Found>()
  /** Requests waiting for their answer, by id: only an answer from where it was sent counts. */
  private waiting = new Map<string, { to: string; done: (reply: Record<string, unknown>) => void }>()
  private blocked = false
  /** The network questions of the current look, and how many failed: blocked if all of them do. */
  private round = { sent: 0, failed: 0, done: 0 }
  private lastSent = ''
  private seq = 0

  private saved: Saved

  constructor(
    private readonly onChange: (s: LumenState) => void,
    /** lumen.json in Player's settings folder. */
    private readonly file: string,
  ) {
    this.saved = this.load()
  }

  private load(): Saved {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Saved>
      if (typeof data.player === 'string' && data.player) {
        const tokens: Record<string, string> = {}
        for (const [k, v] of Object.entries(data.tokens ?? {})) if (typeof v === 'string' && v) tokens[k] = v
        return { player: data.player, tokens }
      }
    } catch {
      /* none yet */
    }
    const fresh = { player: randomUUID(), tokens: {} }
    this.write(fresh)
    return fresh
  }

  /** The token kept for a Lumen (only a real entry: an id like "constructor" isn't one). */
  private tokenFor(id: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(this.saved.tokens, id) ? this.saved.tokens[id] : undefined
  }

  private write(saved: Saved) {
    try {
      const tmp = `${this.file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(saved, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } catch {
      /* kept for this session only */
    }
  }

  start() {
    // The socket is made when the boxes first look for Lumen (see ensureSocket).
  }

  /**
   * The socket, made the first time something is sent: with the boxes hidden Player never opens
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
    this.setLooking(false)
    this.stopped = true
    this.socket?.close()
    this.socket = null
  }

  /** While the boxes show, Lumen is looked for; otherwise Player sends nothing. */
  setLooking(on: boolean) {
    if (on && !this.timer) {
      this.look()
      this.timer = setInterval(() => this.look(), LOOK_MS)
    } else if (!on && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  state(): LumenState {
    const lumen = this.chosen()
    return {
      lumen: lumen
        ? {
            name: lumen.name,
            ready: lumen.ready,
            allowed: lumen.allowed,
            countdowns: lumen.countdowns,
            outro: lumen.outro,
            music: lumen.music,
            logo: lumen.logo,
            can: lumen.can,
            paired: !lumen.pairing || lumen.paired,
          }
        : null,
      others: Math.max(0, this.found.size - 1),
      blocked: this.blocked && this.found.size === 0,
    }
  }

  /** Asks Lumen to play a random countdown or the outro, or to fade its music out over `seconds`. */
  async play(what: LumenWhat, seconds?: number): Promise<LumenPlayResult> {
    let lumen = this.chosen()
    if (!lumen) {
      // Not heard from yet: ask, and give it a moment.
      this.look()
      await new Promise((r) => setTimeout(r, 800))
      lumen = this.chosen()
    }
    if (!lumen) return { ok: false, message: 'Lumen wasn’t found on the network. Check it’s open, on the same network, and allowed to use it.' }
    const token = lumen.id ? this.tokenFor(lumen.id) : undefined
    const r = await this.ask(lumen, { cmd: 'play', what, ...(seconds !== undefined ? { seconds } : {}), ...(token ? { token } : {}) })
    // Lumen only answers: ask again straight away, so the boxes show what's changed (the music gone).
    setTimeout(() => this.look(), 300)
    if (!r) return { ok: false, message: `Lumen on “${lumen.name}” didn’t answer.` }
    if (r.pair === true) {
      // Not paired (or removed in Lumen): the box offers pairing.
      if (lumen.id && this.tokenFor(lumen.id)) {
        delete this.saved.tokens[lumen.id]
        this.write(this.saved)
      }
      lumen.paired = false
      this.emit()
    }
    return { ok: r.ok === true, message: typeof r.message === 'string' ? r.message : null, lumen: lumen.name }
  }

  /**
   * Pairs with the Lumen the boxes use: without `code` Lumen shows one (askCode: type it in), with
   * it Player gets its token. `cancel`: the code box was closed, so Lumen takes the code down.
   */
  async pair(code?: string, cancel = false): Promise<LumenPairResult> {
    const lumen = this.chosen()
    if (!lumen) return { ok: false, askCode: false, message: 'Lumen wasn’t found on the network.' }
    const r = await this.ask(lumen, {
      cmd: 'pair',
      player: this.saved.player,
      device: computerName(),
      ...(code !== undefined ? { code } : {}),
      ...(cancel ? { cancel: true } : {}),
    })
    if (!r) return { ok: false, askCode: false, message: `Lumen on “${lumen.name}” didn’t answer.`, lumen: lumen.name }
    if (r.type !== 'pair') {
      return { ok: false, askCode: false, message: `Lumen on “${lumen.name}” can’t pair: update it to 1.0.22 or later.`, lumen: lumen.name }
    }
    // Kept by the id the Lumen asked gave in its hellos; one it didn't give (1.0.22 always does) by its answer's.
    const id = lumen.id ?? (typeof r.lumen === 'string' ? r.lumen : null)
    if (r.ok === true && typeof r.token === 'string' && r.token && id) {
      this.saved.tokens[id] = r.token
      this.write(this.saved)
      lumen.paired = true
      this.emit()
      setTimeout(() => this.look(), 300)
    }
    return {
      ok: r.ok === true,
      askCode: r.askCode === true,
      message: typeof r.message === 'string' ? r.message : null,
      lumen: lumen.name,
    }
  }

  /** Forgets the token for the Lumen the boxes use (it's removed in Lumen's Settings ▸ Player too). */
  forget() {
    const lumen = this.chosen()
    if (!lumen?.id || !this.tokenFor(lumen.id)) return
    delete this.saved.tokens[lumen.id]
    this.write(this.saved)
    lumen.paired = false
    this.emit()
  }

  /** Sends one request to a Lumen and waits for its answer (null when none comes). */
  private async ask(lumen: Found, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    // Not guessable, so something else on the network can't answer in Lumen's place.
    const id = `${++this.seq}-${randomUUID()}`
    // Lumen on this computer is asked on 127.0.0.1, which keeps working when the network changes
    // (Wi-Fi drops, a new address) and is never blocked by macOS.
    const to = Date.now() - lumen.local < GONE_MS ? '127.0.0.1' : lumen.address
    const reply = new Promise<Record<string, unknown> | null>((resolve) => {
      const t = setTimeout(() => {
        this.waiting.delete(id)
        resolve(null)
      }, REPLY_MS)
      this.waiting.set(id, {
        to,
        done: (r) => {
          clearTimeout(t)
          resolve(r)
        },
      })
    })
    this.send({ app: APP, v: 1, ...body, id }, to, true)
    return reply
  }

  /** The Lumen the boxes use: one that lets Player play, else any, the most recently heard first. */
  private chosen(): Found | null {
    const list = [...this.found.values()].sort((a, b) => Number(b.allowed) - Number(a.allowed) || b.seen - a.seen)
    return list[0] ?? null
  }

  private look() {
    const now = Date.now()
    let changed = false
    for (const [key, f] of this.found) {
      if (now - f.seen > GONE_MS) {
        this.found.delete(key)
        changed = true
      }
    }
    if (changed) this.emit()
    // Player's id isn't a secret: Lumen says whether it knows it (paired), for the boxes.
    const hello = { app: APP, v: 1, cmd: 'hello', player: this.saved.player }
    // Lumen on this computer, then on the network.
    this.send(hello, '127.0.0.1', true)
    this.round = { sent: 0, failed: 0, done: 0 }
    this.send(hello, '255.255.255.255')
    for (const b of broadcasts()) this.send(hello, b)
  }

  private receive(msg: Buffer, from: string) {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(msg.toString('utf8'))
    } catch {
      return
    }
    if (m?.app !== APP || m.v !== 1) return
    this.blocked = false
    if (m.type === 'hello' && typeof m.name === 'string') {
      // One entry per copy of Lumen: by its name (the same Lumen can answer on two addresses).
      const key = m.name
      // On this computer it answers on 127.0.0.1 as well as on its network address.
      const prev = this.found.get(key)
      const loopback = from === '127.0.0.1'
      this.found.set(key, {
        name: m.name,
        address: loopback ? (prev?.address ?? from) : from,
        local: loopback ? Date.now() : (prev?.local ?? 0),
        version: typeof m.version === 'string' ? m.version : '',
        ready: m.ready === true,
        allowed: m.allowed === true,
        countdowns: typeof m.countdowns === 'number' ? m.countdowns : 0,
        outro: typeof m.outro === 'string' ? m.outro : null,
        music: typeof m.music === 'string' ? m.music : null,
        logo: typeof (m.details as { logo?: unknown } | undefined)?.logo === 'string' ? (m.details as { logo: string }).logo : null,
        can: m.can && typeof m.can === 'object' ? (m.can as Partial<Record<LumenWhat, string | null>>) : null,
        seen: Date.now(),
        id: typeof m.id === 'string' ? m.id : null,
        pairing: m.pairing === true,
        // Paired when Lumen knows this Player and Player still has its token; on this computer none is
        // needed (it answers on 127.0.0.1 as well, so either answer will do).
        paired:
          loopback ||
          (m.paired === true && typeof m.id === 'string' && !!this.tokenFor(m.id)) ||
          (!!prev && prev.paired && Date.now() - prev.local < GONE_MS),
      })
      this.emit()
    } else if ((m.type === 'played' || m.type === 'pair') && typeof m.id === 'string') {
      // An answer counts only from the Lumen that was asked.
      const w = this.waiting.get(m.id)
      if (!w || w.to !== from) return
      this.waiting.delete(m.id)
      w.done(m)
    }
  }

  /**
   * `quiet`: its failure doesn't count. Otherwise it's one of a look's network questions: macOS
   * refuses them all until Player is allowed the local network (Local Network privacy), so when
   * all of them fail Player is blocked, and once they go through again (allowed) it isn't.
   */
  private send(body: object, address: string, quiet = false) {
    const round = this.round
    if (!quiet) round.sent++
    this.ensureSocket()?.send(Buffer.from(JSON.stringify(body)), PORT, address, (err) => {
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

  private emit() {
    const s = this.state()
    const json = JSON.stringify(s)
    if (json === this.lastSent) return
    this.lastSent = json
    this.onChange(s)
  }
}
