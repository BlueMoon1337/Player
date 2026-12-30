// The audio device Player plays out of: the one chosen in Settings, or the system's default.
//
// A device can go in the middle of a song: a cable knocked out, an interface switched off. The
// audio context stops then, with an error (or, with some devices, without a word), and stays
// stopped. So it's started again on the system's default output, where the song goes on; and once
// the chosen device is there again, the sound goes back to it. With no device to play out of at
// all, the song waits until there is one.

type SinkContext = AudioContext & { sinkId?: unknown; setSinkId?: (id: string) => Promise<void> }

const KEY = 'player.output.v1'
/** A device that hasn't started after this long isn't going to (Bluetooth ones take a second or two). */
const START_MS = 3500
/** While a song plays, the audio clock standing still for this long means that the device has stopped. */
const STUCK_MS = 4000
/**
 * Chromium keeps a device's stream for 5 s after its last use, and uses it again if the device is
 * opened in that time. The stream of a device that was unplugged is dead, or plays somewhere else
 * by then: such a device is gone back to only after this long.
 */
const KEPT_MS = 5500
/** A device plugged in just now is given a moment to get ready. */
const READY_MS = 1000
/** A device that's there but doesn't play is tried this often, until one is plugged in or it's chosen again. */
const TRIES = 5

/** gone: the chosen device doesn't play any more; back: the sound is back (out of it); silent: nothing to play out of. */
export type OutputNews = 'gone' | 'back' | 'silent'

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** An answer that may never come isn't waited for forever. */
const within = <T>(answer: Promise<T>): Promise<T> =>
  Promise.race([answer, wait(START_MS).then(() => Promise.reject(new Error('The audio device doesn’t answer')))])

/** The device takes the sound it's given: the audio clock moves on (by more than fills it at first). */
async function plays(ctx: AudioContext): Promise<boolean> {
  const from = ctx.currentTime
  for (const until = performance.now() + START_MS; performance.now() < until; await wait(30)) {
    if (ctx.currentTime - from > 0.2) return true
    if (ctx.state !== 'running') return false
  }
  return false
}

/** Asks the context to run. False: its device doesn't start (asking can go unanswered, for good). */
function resume(ctx: AudioContext): Promise<boolean> {
  if (ctx.state === 'running') return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer)
      ctx.removeEventListener('statechange', changed)
      ctx.removeEventListener('error', failed)
      resolve(ok)
    }
    const changed = () => {
      if (ctx.state === 'running') done(true)
    }
    // (The error may be a late one, of the device before: it's given a moment all the same.)
    const failed = () => {
      clearTimeout(timer)
      timer = setTimeout(done, 300, false)
    }
    let timer = setTimeout(done, START_MS, false)
    ctx.addEventListener('statechange', changed)
    ctx.addEventListener('error', failed)
    ctx.resume().then(changed, () => {})
  })
}

/** Whether a device plays: tried beside the one in use, where a song goes on meanwhile. */
async function works(id: string): Promise<boolean> {
  let ctx: AudioContext | undefined
  try {
    ctx = new AudioContext({ sinkId: id } as AudioContextOptions)
    return (await resume(ctx)) && (await plays(ctx))
  } catch {
    return false
  } finally {
    ctx?.close().catch(() => {})
  }
}

export class OutputDevice {
  /** The device chosen ('': the system's default). It stays chosen while it's away. */
  private chosen = { id: '', name: '' }
  /** The chosen device isn't connected, or doesn't play: the default one does. */
  private isAway = false
  /** When the chosen device was let go of, and how often it was there since but didn't play. */
  private leftAt = -Infinity
  private tries = 0
  /** Nothing to play out of: tried again until there is. */
  private silent = false
  /** The context has run. It's kept running from then on (before that, a browser waits for a click). */
  private started: boolean
  /** One thing at a time: devices come and go while one is still being opened. */
  private busy: Promise<unknown> = Promise.resolve()
  /** A device is being opened: whether it plays is seen to there. */
  private opening = false
  private repairing: Promise<boolean> | null = null
  private repairedAt = -Infinity
  private again: ReturnType<typeof setTimeout> | undefined
  private clock = { time: -1, movedAt: 0, lookedAt: 0 }

  constructor(
    private readonly ctx: AudioContext,
    /** The device in use, or what's known of it, changed. */
    private readonly onChange: () => void,
    private readonly onNews: (news: OutputNews, name: string) => void,
  ) {
    this.started = this.running
    ctx.addEventListener('statechange', () => {
      if (this.running) this.started = true
    })
    ctx.addEventListener('error', () => {
      if (!this.opening) void this.repair(true)
    })
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.devicesChanged())
  }

  get canChoose(): boolean {
    return typeof (this.ctx as SinkContext).setSinkId === 'function'
  }

  get running(): boolean {
    return this.ctx.state === 'running'
  }

  /** The device chosen ('': the system's default). */
  get id(): string {
    return this.chosen.id
  }

  /** The chosen device's name, while it's away and the default one plays instead. */
  get away(): string | null {
    return this.isAway ? this.chosen.name || 'The chosen device' : null
  }

  /** Settings: plays out of this device from now on ('': the system's default). */
  choose(id: string, name: string): Promise<void> {
    return this.inTurn(async () => {
      if (!this.canChoose) throw new Error('This runtime cannot choose an audio output device')
      const halted = this.started && !this.running
      await within((this.ctx as SinkContext).setSinkId!(id))
      clearTimeout(this.again)
      this.chosen = { id, name: id ? name : '' }
      this.isAway = this.silent = false
      this.save()
      this.onChange()
      if (halted ? !(await this.open(id)) : this.started && !(await resume(this.ctx))) void this.repair()
    })
  }

  /** At startup: back to the device chosen last time, now or once it's plugged in. */
  async restore(): Promise<void> {
    let saved: { deviceId?: unknown; label?: unknown } | null = null
    try {
      saved = JSON.parse(localStorage.getItem(KEY) || 'null')
    } catch {
      /* unreadable: the default */
    }
    const id = saved?.deviceId
    if (typeof id !== 'string' || !id || !this.canChoose || this.chosen.id) return
    this.chosen = { id, name: typeof saved!.label === 'string' ? saved!.label : '' }
    this.isAway = true
    await this.look(false)
  }

  /** Before anything plays: gets the sound going, on the default device if it has to. False: on none. */
  async start(): Promise<boolean> {
    if (this.running) return true
    const { silent } = this
    // Asked for at once: a browser starts it only for a click that has just been made.
    if (!silent && (await resume(this.ctx))) return true
    const ok = await this.repair()
    // (Said again each time that Play is pressed.)
    if (!ok && silent) this.onNews('silent', '')
    return ok
  }

  /** While a song plays, called all the time: notices a device that has stopped without a word. */
  watch() {
    const now = performance.now()
    const { currentTime } = this.ctx
    // Not looked for a while (the computer slept): that says nothing about the device.
    if (currentTime !== this.clock.time || now - this.clock.lookedAt > 1000 || this.opening) this.clock.movedAt = now
    this.clock.time = currentTime
    this.clock.lookedAt = now
    if (now - this.clock.movedAt < STUCK_MS || this.repairing || this.silent) return
    this.clock.movedAt = now
    void this.repair()
  }

  // ------------------------------------------------------------------------ internals

  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const done = this.busy.then(fn)
    this.busy = done.catch(() => {})
    return done
  }

  /**
   * The device in use stopped, or can't be started: on to the default one. False: that doesn't play
   * either. `stumbled`: it may play on if it's opened anew, as when its sample rate was changed.
   */
  private repair(stumbled = false): Promise<boolean> {
    this.repairing ??= this.inTurn(async () => {
      if (this.chosen.id && !this.isAway) {
        const once = performance.now() - this.repairedAt > 10_000
        this.repairedAt = performance.now()
        if (stumbled && once && (await this.find()) && (await this.open(this.chosen.id))) {
          this.onChange()
          return true
        }
        this.isAway = true
        this.leftAt = performance.now()
        this.tries = 0
        this.onNews('gone', this.chosen.name)
      }
      return this.fallBack()
    }).finally(() => (this.repairing = null))
    return this.repairing
  }

  private async fallBack(): Promise<boolean> {
    const ok = await this.open('')
    const news = ok === this.silent
    this.silent = !ok
    this.onChange()
    if (news) this.onNews(ok ? 'back' : 'silent', '')
    if (!ok || this.isAway) this.lookIn(KEPT_MS)
    return ok
  }

  private async devicesChanged() {
    this.tries = 0
    if (this.isAway || this.silent) this.lookIn(Math.max(READY_MS, this.leftAt + KEPT_MS - performance.now()))
    else if (this.chosen.id && !(await this.find())) await this.repair()
    // (Another default device can have more outputs, or fewer.)
    else this.onChange()
  }

  private lookIn(ms: number) {
    clearTimeout(this.again)
    this.again = setTimeout(() => void this.look(), ms)
  }

  /** Back to the chosen device if it's there again; or to the default one, if there was none at all. */
  private look(tell = true): Promise<void> {
    return this.inTurn(async () => {
      let playing = !this.silent
      const there = this.isAway && this.tries < TRIES ? await this.find() : null
      if (there) {
        this.tries++
        // (Before a browser's first click nothing can be tried: Play sees to it then.)
        if (!playing || !this.started || (await works(there.id))) {
          if (await this.open(there.id)) {
            this.chosen = there
            this.isAway = this.silent = false
            this.save()
            this.onChange()
            if (tell) this.onNews('back', there.name)
            return
          }
          playing = false
        }
        this.leftAt = performance.now()
        this.lookIn(KEPT_MS)
      }
      if (playing) this.onChange()
      else await this.fallBack()
    })
  }

  /** The chosen device, if it's connected: by its id, else by its name (another USB port can give it another id). */
  private async find(): Promise<{ id: string; name: string } | null> {
    const all = await within(navigator.mediaDevices.enumerateDevices()).catch(() => [])
    const outs = all.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default')
    const named = outs.filter((d) => d.label && d.label === this.chosen.name)
    const d = outs.find((x) => x.deviceId === this.chosen.id) ?? (named.length === 1 ? named[0] : undefined)
    return d ? { id: d.deviceId, name: d.label || this.chosen.name } : null
  }

  /** Plays out of a device, opened anew if it's the one in use already. False: it doesn't play. */
  private async open(id: string): Promise<boolean> {
    const ctx = this.ctx as SinkContext
    this.opening = true
    try {
      // Stopped first: after a start that went unanswered, starting is ignored until it's stopped.
      if (this.started) await within(ctx.suspend())
      if (this.canChoose && ctx.sinkId !== id) await within(ctx.setSinkId!(id))
      return !this.started || ((await resume(ctx)) && (await plays(ctx)))
    } catch {
      return false
    } finally {
      this.opening = false
    }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ deviceId: this.chosen.id, label: this.chosen.name }))
    } catch {
      /* storage unavailable */
    }
  }
}
