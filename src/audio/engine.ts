import { BUSES, type BusId, autoPanOutput, busOutput, entryOf, referenceOf, trackBus } from './routing'
import { cuts, fadeOut, fullEnd, nextCut, pastCut, toHeard } from './arrangement'
import { freeMemory, isFoldedStereo } from './decoder'
import { barBefore, nextBar } from './grid'
import { peakOf } from './level'
import { OutputDevice, type OutputNews } from './outputDevice'
import { type ClickSoundName, renderClick } from './synth'
import { type Bus, type ChannelSettings, CLICK_CHANNELS, type Song, busTopChannel, parseBus, sectionEnd } from './types'

export type JumpMode = 'immediate' | 'bar' | 'section'

interface Channel {
  id: string
  name: string
  group: 'click' | 'stem'
  buffer: AudioBuffer | null
  /** Sources connect here. */
  input: GainNode
  gain: GainNode
  panner: StereoPannerNode
  /**
   * Put on a side (without Auto Pan): folded to one channel, as a side's own output folds it,
   * and into that side of its pair. Hard panning would sum a stereo track's two sides instead,
   * 6 dB louder than the same track on a side under Auto Pan.
   */
  fold: GainNode
  sideMerger: ChannelMergerNode
  analyser: AnalyserNode
  settings: ChannelSettings
  /** One of the loaded song's stems (removed when another song loads). */
  fromSong: boolean
  /** The bus it goes to (stems only), by its name: Settings ▸ Tracks. */
  busGroup: BusId | null
  /** The song's original mix, kept beside its stems: it starts muted, and Settings ▸ Reference Track can hide it. */
  reference: boolean
}

/** A bus in the Buses view: a fader, mute and solo over a group of stems. */
export interface GroupSettings {
  volume: number
  mute: boolean
  solo: boolean
}

/** Repeat a section once and carry on, or until the loop is turned off. */
export type LoopMode = 'once' | 'forever'

/** Per-route output stage: its own fade, master and limiter, then into the device channels. */
interface Output {
  input: GainNode
  fade: GainNode
  master: GainNode
  /** The limiter (limiter.worklet.js), or until it has loaded, the compressor chain below. */
  limiter: AudioNode
  /** What feeds the device channels: the limiter, or the end of the compressor chain. */
  tail: AudioNode
  splitter: ChannelSplitterNode | null
}

/** The lookahead limiter, run on the audio thread. */
const LIMITER_URL = new URL('./limiter.worklet.js', import.meta.url).href

const LIMIT_DB = -1
const LIMIT_RATIO = 20
/**
 * The make-up gain a DynamicsCompressorNode adds by itself (Web Audio: the reciprocal of its
 * curve's gain at 0 dBFS, to the power 0.6): +0.57 dB for this limiter, turning every song up
 * and pushing peaks over the top. It's taken back off after it.
 */
const LIMITER_MAKEUP = (10 ** (-(LIMIT_DB + -LIMIT_DB / LIMIT_RATIO) / 20)) ** 0.6

/*
 * Until the limiter worklet has loaded (or where AudioWorklet is missing), a compressor stands
 * in, followed by a soft ceiling for what its attack is too slow to catch.
 */

/** The ceiling's input is scaled by this, so its curve spans ±2 (+6 dBFS) of real level. */
const CEILING_RANGE = 2
/**
 * The ceiling: untouched up to -2 dBFS, then a smooth bend that never passes -0.2 dBFS, so a
 * peak the limiter misses is rounded off rather than clipped by the audio device (hard clipping
 * is what sounds crunchy, on every click).
 */
const CEILING_CURVE = (() => {
  const knee = 10 ** (-2 / 20)
  const top = 10 ** (-0.2 / 20)
  const n = 8193
  const curve = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const u = ((i / (n - 1)) * 2 - 1) * CEILING_RANGE
    const a = Math.abs(u)
    const y = a <= knee ? a : knee + (top - knee) * Math.tanh((a - knee) / (top - knee))
    curve[i] = Math.sign(u) * y
  }
  return curve
})()

interface Loop {
  sectionId: string
  start: number
  end: number
  mode: LoopMode
}

interface PendingJump {
  sectionId: string
  when: number
}

export interface EngineState {
  playing: boolean
  loop: Loop | null
  pendingJump: PendingJump | null
  /** A fade in progress: in (from Fade while stopped) or out (Fade while playing). */
  fade: 'in' | 'out' | null
  channels: {
    id: string
    name: string
    group: 'click' | 'stem'
    busGroup: BusId | null
    /** The output it plays out of (click and stems; the click's parts go with the click). */
    output: Bus | null
    /** The song's reference (original) recording. */
    reference: boolean
    settings: ChannelSettings
    /** Put on the left or right (Mixer ▸ right-click ▸ Left / Right), itself or by its bus; null as usual. */
    side: Side | null
  }[]
  /** Spoken section cues are made for the loaded song. */
  cues: boolean
  /** The Cue is muted because the song has its own Guide track (setCuesOverGuide lets it play). */
  cueGuided: boolean
  /** The loaded song has a track on the Guide bus. */
  guideTrack: boolean
  /** Auto Pan is on: click and guide out 1 (left), tracks out 2 (right). */
  autoPan: boolean
  /** Settings ▸ MIDI Out. */
  midiOut: boolean
  /** The loaded song's buses (with their stems), in Playback's bus order; the Click bus is the click channel. */
  groups: { id: BusId; settings: GroupSettings; members: string[]; output: Bus; side: Side | null }[]
  masterVolume: number
  /** Channels on the current output device (2 for plain stereo). */
  outputCount: number
  /** The audio device chosen: '' means the system default device. */
  outputDeviceId: string
  /** Its name, while it isn't connected (or doesn't play) and the system default plays instead. */
  outputAway: string | null
  /** The song's own click stem is playing as the click (the generated one is silent). */
  audioClick: boolean
}

/**
 * A fader put on one side: out the left or right output with Auto Pan, else panned hard there.
 * 'B' is both: with Auto Pan, out the left and the right outputs (the in-ears and front of house);
 * without, in the middle of its pair as usual.
 */
export type Side = 'L' | 'R' | 'B'

/**
 * Whose side a setting is: a track by its own name (every song), the Click and the Cue by their
 * channel ("@click", "@cues"), a bus as "bus:<id>".
 */
export const sideKey = (c: { group: 'click' | 'stem'; id: string; name: string }) =>
  // A song's own click stem (its Click Track) is a track: by its name, like the others.
  CLICK_CHANNELS.some((x) => x.id === c.id) ? `@${c.id}` : c.name

/** A bus's side setting: the Click bus is the Click's fader, so it's the Click's. */
export const busSideKey = (bus: string) => (bus === 'click' ? '@click' : `bus:${bus}`)

const MIX_KEY = 'player.mix.v1'

const DEFAULT_SETTINGS: ChannelSettings = { volume: 0.75, mute: false, solo: false }
const GROUP_PREFIX = 'bus:'

/** Fader position (0..1) to linear gain. 0.75 is unity, 1.0 is about +6 dB. */
export function faderToGain(p: number): number {
  if (p <= 0) return 0
  return Math.pow(p / 0.75, 2.4)
}

export function faderToDb(p: number): string {
  const g = faderToGain(p)
  if (g <= 0.0001) return '-∞'
  const db = 20 * Math.log10(g)
  return (db > 0 ? '+' : '') + db.toFixed(1)
}

/**
 * Every fader's level and mute, for every song: read from storage once and kept here. It grows
 * with each song played, so a fader being dragged doesn't read and write all of it on every
 * move: changes are written a moment after the last one (and when Player closes).
 */
let mixCache: Record<string, Partial<ChannelSettings>> | null = null
let mixTimer: ReturnType<typeof setTimeout> | undefined

function loadMix(): Record<string, Partial<ChannelSettings>> {
  if (!mixCache) {
    try {
      const v = JSON.parse(localStorage.getItem(MIX_KEY) || '{}')
      mixCache = v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    } catch {
      mixCache = {}
    }
  }
  return mixCache!
}

function writeMix() {
  clearTimeout(mixTimer)
  mixTimer = undefined
  try {
    localStorage.setItem(MIX_KEY, JSON.stringify(loadMix()))
  } catch {
    /* storage unavailable */
  }
}

/** Writes the mix now if a change is waiting (before quitting). */
export function flushMix() {
  if (mixTimer !== undefined) writeMix()
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushMix)

export class Engine {
  readonly ctx: AudioContext
  private outputs = new Map<Bus, Output>()
  private merger!: ChannelMergerNode
  private outputCount = 0
  private readonly device: OutputDevice
  /** The chosen audio device was disconnected, the sound is back, or there's nothing to play out of (for a notice). */
  onOutputNews?: (news: OutputNews, name: string) => void
  private clickBus!: Channel
  private channels = new Map<string, Channel>()
  private groups = new Map<string, GroupSettings>()
  private order: string[] = []
  private masterMeters: [AnalyserNode, AnalyserNode] | null = null
  private sources: AudioBufferSourceNode[] = []
  /** What a jump (or a skipped cut) on its way is leaving: still heard until it lands. */
  private leaving: AudioBufferSourceNode[] = []
  private sourceChannel = new WeakMap<AudioBufferSourceNode, Channel>()
  /** The previous song's stems, still sounding under the next one after an Overlap / Crossfade. */
  private ringing: AudioBufferSourceNode[] = []
  private song: Song | null = null
  /** Overlap / Crossfade: when playback crosses this point the next song is handed in. */
  private handoffAt: number | null = null
  private handoffListeners = new Set<() => void>()
  private lastTickPos: number | null = null

  private playing = false
  private startCtxTime = 0
  private startOffset = 0
  /** Timeline base in effect before a scheduled (quantised) jump lands. */
  private prevBase: { ctxTime: number; offset: number } | null = null
  private pausedPos = 0
  /**
   * The section Fade Out applies: playback started before the fade's end. Started after it (to play
   * the sections after the fade), the song plays on to its real end, without the fade.
   */
  private fadeArmed = true
  /** The fade-out's ramp is scheduled on the tracks. */
  private fadeOutScheduled = false
  /** The song stopped at its end (or its fade's end): Play starts it from the top. */
  private atEnd = false
  private loop: Loop | null = null
  private pendingJump: PendingJump | null = null
  private fading: 'in' | 'out' | null = null
  private fadeTimer: number | undefined
  private masterVolume = 0.75
  private listeners = new Set<() => void>()
  private endedListeners = new Set<(faded: boolean) => void>()
  private state: EngineState
  private tickTimer: number | undefined
  private midi: MIDIOutput[] = []
  private midiStarted = false
  private midiOut = false
  midiMuted = false
  fadeSeconds = 4
  // Settings ▸ General (set from the app's settings).
  private autoPan = false
  private clickSound: ClickSoundName = 'classic'
  private songBuses = false
  private songMaster = false
  private hideReference = false
  /** Settings ▸ Tracks and ▸ Buses: tracks routed to other buses, and the buses' outputs. */
  private trackBuses: Record<string, string> = {}
  private busOutputs: Record<string, string> = {}
  private sides: Record<string, string> = {}
  /** A song's channels start here when they have no saved level (Fader Default Level 80%). */
  private defaultVolume = 0.75
  /** Playing from the start of a section gives a bar of count-in with the tracks fading in. */
  sectionPreroll = false

  /** `ctx` is injectable so tests can render the graph offline with any channel count. */
  constructor(ctx?: AudioContext) {
    this.ctx = ctx ?? new AudioContext({ latencyHint: 'interactive' })
    this.ready = this.loadLimiter()
    this.padInput = this.ctx.createGain()
    const saved = loadMix()
    if (typeof saved.__master?.volume === 'number') this.masterVolume = saved.__master.volume
    this.configureOutputs()
    for (const c of CLICK_CHANNELS) {
      const ch = this.createChannel(c.id, c.name, 'click')
      if (c.id === 'click') this.clickBus = ch
    }
    this.routePad()
    const changed = () => {
      this.configureOutputs()
      this.emit()
    }
    this.device = new OutputDevice(this.ctx, changed, (news, name) => this.onOutputNews?.(news, name))
    this.state = this.buildState()
    this.ctx.addEventListener('sinkchange', changed)
  }

  // ---------------------------------------------------------------- settings

  /** Auto Pan: click and guide out the left output (1), everything else out the right (2). */
  setAutoPan(on: boolean) {
    if (on === this.autoPan) return
    this.autoPan = on
    for (const ch of this.channels.values()) this.route(ch)
    this.routePad()
    this.emit()
  }

  /** Auto Pan holds on any device, as in Playback: Settings ▸ Buses routes once it's off. */
  private get autoPanning() {
    return this.autoPan
  }

  /**
   * Where the pad player plays: with the tracks (out the right while Auto Pan is splitting the
   * output, else Main), through the master fader and limiter.
   */
  readonly padInput: GainNode

  private routePad() {
    this.padInput.disconnect()
    // After the Fade stage: fading a song out leaves the pad playing.
    const bus = this.busRoute('pad')
    const out = this.output(bus)
    if (parseBus(bus).kind === 'mono') {
      // The master stage of a mono output isn't folded to one channel; fold the pad first.
      const mono = this.ctx.createGain()
      mono.channelCount = 1
      mono.channelCountMode = 'explicit'
      this.padInput.connect(mono).connect(out.master)
    } else {
      this.padInput.connect(out.master)
    }
  }

  setClickSound(sound: ClickSoundName) {
    if (sound === this.clickSound) return
    this.clickSound = sound
    this.regenerateClick()
  }

  /** The song has a track on the Guide bus (its own spoken guide), so the Cue stays quiet. */
  private hasGuideTrack() {
    for (const c of this.channels.values()) if (c.fromSong && c.group === 'stem' && c.busGroup === 'guide') return true
    return false
  }

  /** Cues let play over the song's Guide track anyway (the Cue strip's name, tapped), for this song. */
  private cuesOverGuide = false

  private cueGuided() {
    return !this.cuesOverGuide && this.hasGuideTrack()
  }

  /** Lets the spoken cues play over this song's Guide track, or mutes them for it again. */
  setCuesOverGuide(on: boolean) {
    if (on === this.cuesOverGuide) return
    this.cuesOverGuide = on
    this.applyGains()
    this.emit()
  }

  /** The spoken cues for the loaded song (null: none). */
  setCues(buffer: AudioBuffer | null) {
    const ch = this.channels.get('cues')!
    // No cues (Guide Cue Language off, or none for this song): a Cue solo would go on silencing
    // every track, with its strip gone from the mixer. It's let go.
    if (!buffer && ch.settings.solo) {
      ch.settings = { ...ch.settings, solo: false }
      this.applyGains()
      this.emit()
    }
    if (ch.buffer === buffer) return
    ch.buffer = buffer
    if (this.playing) this.changeOver(ch)
    this.emit()
  }

  /** Settings ▸ Tracks and ▸ Buses: which bus each track goes to, and each bus's output. */
  setRouting(trackBuses: Record<string, string>, busOutputs: Record<string, string>) {
    if (trackBuses === this.trackBuses && busOutputs === this.busOutputs) return
    this.trackBuses = trackBuses
    this.busOutputs = busOutputs
    for (const ch of this.channels.values()) if (ch.group === 'stem') ch.busGroup = trackBus(ch.name, trackBuses)
    this.reloadGroups()
    for (const ch of this.channels.values()) this.route(ch)
    this.routePad()
    this.emit()
  }

  /** Faders put on the left or right (Settings faderSides). */
  setSides(sides: Record<string, string>) {
    if (sides === this.sides) return
    this.sides = sides
    for (const ch of this.channels.values()) this.route(ch)
    this.emit()
  }

  private sideSetting(key: string): Side | null {
    const v = entryOf(this.sides, key)
    return v === 'L' || v === 'R' || v === 'B' ? v : null
  }

  /** Both of Auto Pan's outputs, for a fader put on both sides. */
  private bothSides(side: Side | null) {
    return side === 'B' && this.autoPanning
  }

  /**
   * A channel's side: its own, else its bus's (a track's bus; the Cue goes with the Guide bus);
   * null to go as usual.
   */
  private sideOf(ch: Channel): Side | null {
    if (ch.group === 'click' && ch.id !== 'click' && ch.id !== 'cues') return null
    const bus = ch.id === 'cues' ? 'guide' : ch.group === 'stem' ? ch.busGroup : null
    return this.sideSetting(sideKey(ch)) ?? (bus ? this.sideSetting(busSideKey(bus)) : null)
  }

  /** A bus's output, with its side when Auto Pan is splitting the outputs. */
  private groupRoute(id: BusId): Bus {
    const side = this.sideSetting(`bus:${id}`)
    if (side === 'B' && this.autoPanning) return 'main'
    return side && this.autoPanning ? (side === 'L' ? 'mono:0' : 'mono:1') : this.busRoute(id)
  }

  /** Song Specific Buses: bus levels, mutes and solos kept per song rather than for all songs. */
  setSongSpecificBuses(on: boolean) {
    if (on === this.songBuses) return
    this.songBuses = on
    this.reloadGroups()
    this.emit()
  }

  /** Song Specific Master Fader: the master level kept per song. */
  setSongSpecificMaster(on: boolean) {
    if (on === this.songMaster) return
    this.songMaster = on
    this.reloadMaster()
    this.emit()
  }

  setReferenceVisible(on: boolean) {
    if (on === !this.hideReference) return
    this.hideReference = !on
    this.applyGains()
    this.emit()
  }

  /** Fader Default Level 80%: a song's faders start at 80% of the way to unity. */
  setFaderDefault80(on: boolean) {
    this.defaultVolume = on ? 0.6 : 0.75
  }

  /** MIDI Out: MIDI access is only asked for (and messages sent) while this is on. */
  setMidiOut(on: boolean) {
    this.midiOut = on
    if (on && !this.midiStarted) {
      this.midiStarted = true
      void this.initMidi().then(() => this.emit())
    }
    this.emit()
  }

  private groupKey(name: string) {
    return this.songBuses && this.song ? `${GROUP_PREFIX}${this.song.id}:${name}` : GROUP_PREFIX + name
  }

  private masterKey() {
    return this.songMaster && this.song ? `__master:${this.song.id}` : '__master'
  }

  /** Bus settings for the loaded song's buses, from where they're kept (per song or for all). Solos stay as they are. */
  private reloadGroups() {
    const before = new Map(this.groups)
    this.groups.clear()
    const mix = loadMix()
    for (const ch of this.channels.values()) {
      if (!ch.busGroup || ch.busGroup === 'click' || this.groups.has(ch.busGroup)) continue
      const g = mix[this.groupKey(ch.busGroup)] ?? {}
      this.groups.set(ch.busGroup, { volume: g.volume ?? 0.75, mute: g.mute ?? false, solo: before.get(ch.busGroup)?.solo ?? false })
    }
    this.applyGains()
  }

  private reloadMaster() {
    const mix = loadMix()
    const v = mix[this.masterKey()]?.volume ?? mix.__master?.volume
    this.masterVolume = typeof v === 'number' ? v : 0.75
    for (const out of this.outputs.values()) out.master.gain.setTargetAtTime(faderToGain(this.masterVolume), this.ctx.currentTime, 0.01)
  }

  // ----------------------------------------------------------------- outputs

  /** Matches the graph to the device: every channel it exposes becomes a routable output. */
  private configureOutputs() {
    const dest = this.ctx.destination
    const n = Math.max(2, Math.min(32, dest.maxChannelCount || 2))
    if (n === this.outputCount) return
    this.outputCount = n
    dest.channelCount = n
    dest.channelCountMode = 'explicit'
    dest.channelInterpretation = 'discrete'
    this.merger?.disconnect()
    this.merger = this.ctx.createChannelMerger(n)
    this.merger.connect(dest)
    // Main 1/2 metered on the Master strip.
    const split = this.ctx.createChannelSplitter(n)
    this.merger.connect(split)
    this.masterMeters = [this.ctx.createAnalyser(), this.ctx.createAnalyser()]
    this.masterMeters.forEach((a, i) => {
      a.fftSize = 512
      split.connect(a, i)
    })
    for (const [bus, out] of this.outputs) this.connectOutput(bus, out)
    for (const ch of this.channels.values()) this.route(ch)
    // Before the constructor has made the pad's input, there's nothing to route yet.
    if (this.padInput) this.routePad()
  }

  private connectOutput(bus: Bus, out: Output) {
    out.tail.disconnect()
    out.splitter?.disconnect()
    out.splitter = null
    if (busTopChannel(bus) >= this.outputCount) return
    const { kind, index } = parseBus(bus)
    if (kind === 'mono') {
      out.tail.connect(this.merger, 0, index)
    } else {
      out.splitter = this.ctx.createChannelSplitter(2)
      out.tail.connect(out.splitter)
      out.splitter.connect(this.merger, 0, index * 2)
      out.splitter.connect(this.merger, 1, index * 2 + 1)
    }
  }

  private output(bus: Bus): Output {
    let out = this.outputs.get(bus)
    if (out) return out
    const ctx = this.ctx
    const input = ctx.createGain()
    if (parseBus(bus).kind === 'mono') {
      // Fold whatever arrives (mono click, stereo stem) to one channel.
      input.channelCount = 1
      input.channelCountMode = 'explicit'
    }
    const fade = ctx.createGain()
    fade.gain.value = this.fading === 'out' ? 0 : 1
    const master = ctx.createGain()
    master.gain.value = faderToGain(this.masterVolume)
    input.connect(fade).connect(master)
    const limiter = this.limiterNode(parseBus(bus).kind === 'mono' ? 1 : 2)
    let tail: AudioNode = limiter
    if (limiter instanceof DynamicsCompressorNode) {
      const trim = ctx.createGain()
      trim.gain.value = 1 / LIMITER_MAKEUP / CEILING_RANGE
      const ceiling = ctx.createWaveShaper()
      ceiling.curve = CEILING_CURVE
      limiter.connect(trim).connect(ceiling)
      tail = ceiling
    }
    master.connect(limiter)
    out = { input, fade, master, limiter, tail, splitter: null }
    this.outputs.set(bus, out)
    this.connectOutput(bus, out)
    return out
  }

  private limiterLoaded = false
  /** Resolves once the lookahead limiter is in every output (or can't be, and the compressor stays). */
  readonly ready: Promise<void>

  /** A limiter for an output of `channels` channels: the lookahead one once loaded, else a compressor. */
  private limiterNode(channels: number): AudioNode {
    if (this.limiterLoaded) {
      return new AudioWorkletNode(this.ctx, 'player-limiter', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: channels,
        channelCountMode: 'explicit',
        outputChannelCount: [channels],
        processorOptions: { ceiling: LIMIT_DB, lookahead: 0.0015, release: 0.08 },
      })
    }
    const c = this.ctx.createDynamicsCompressor()
    c.threshold.value = LIMIT_DB
    c.knee.value = 0
    c.ratio.value = LIMIT_RATIO
    c.attack.value = 0.002
    c.release.value = 0.1
    return c
  }

  /** Puts the lookahead limiter in place of the stand-in in every output made before it loaded. */
  private async loadLimiter() {
    try {
      await this.ctx.audioWorklet.addModule(LIMITER_URL)
    } catch {
      return // no AudioWorklet here: the compressor and ceiling stay
    }
    this.limiterLoaded = true
    for (const [bus, out] of this.outputs) {
      if (!(out.limiter instanceof DynamicsCompressorNode)) continue
      const limiter = this.limiterNode(parseBus(bus).kind === 'mono' ? 1 : 2)
      out.master.disconnect(out.limiter)
      out.tail.disconnect()
      out.master.connect(limiter)
      out.limiter = limiter
      out.tail = limiter
      this.connectOutput(bus, out)
    }
  }

  /** Falls back to Main when a route needs more outputs than the device has. */
  private effectiveBus(bus: Bus): Bus {
    return busTopChannel(bus) < this.outputCount ? bus : 'main'
  }

  /** Where a bus plays out: as Auto Pan splits it, else its output in Settings ▸ Buses. */
  private busRoute(id: BusId): Bus {
    return this.autoPanning ? autoPanOutput(id) : this.effectiveBus(busOutput(id, this.busOutputs))
  }

  /**
   * The output a channel plays out of; the click's parts go through the Click channel. The spoken
   * cues go where the Guide bus does (left, with Auto Pan), on their own fader.
   */
  private channelOutput(ch: Channel): Bus | null {
    if (ch.group === 'click' && ch.id !== 'click' && ch.id !== 'cues') return null
    // Put on a side: out that side's output while Auto Pan splits them (else panned, in route()).
    const side = this.sideOf(ch)
    // Both sides: out 1 and 2 (shown as Main; route() feeds the two outputs).
    if (side === 'B' && this.autoPanning) return 'main'
    if (side && this.autoPanning) return side === 'L' ? 'mono:0' : 'mono:1'
    if (ch.id === 'cues') return this.busRoute('guide')
    return this.busRoute(ch.id === 'click' ? 'click' : (ch.busGroup ?? 'aux'))
  }

  private route(ch: Channel) {
    this.disconnectChannel(ch)
    ch.gain.connect(ch.analyser)
    if (ch.group === 'click' && ch.id !== 'click' && ch.id !== 'cues') {
      // Click sub-channels always feed the Click bus, which carries the routing.
      ch.gain.connect(ch.panner).connect(this.clickBus.input)
      return
    }
    const bus = this.channelOutput(ch)!
    const side = this.sideOf(ch)
    if (this.bothSides(side)) {
      // Each of Auto Pan's outputs mixes what it's sent to mono: the whole track out of both.
      ch.gain.connect(this.output('mono:0').input)
      ch.gain.connect(this.output('mono:1').input)
    } else if (parseBus(bus).kind === 'mono') ch.gain.connect(this.output(bus).input)
    else if (side === 'L' || side === 'R') {
      ch.gain.connect(ch.fold)
      ch.fold.connect(ch.sideMerger, 0, side === 'L' ? 0 : 1)
      ch.sideMerger.connect(this.output(bus).input)
    } else ch.gain.connect(ch.panner).connect(this.output(bus).input)
  }

  private disconnectChannel(ch: Channel) {
    ch.gain.disconnect()
    ch.panner.disconnect()
    ch.fold.disconnect()
    ch.sideMerger.disconnect()
  }

  get canSelectOutput(): boolean {
    return this.device.canChoose
  }

  /** Switches the audio device ('' = system default). Routing adapts to its channel count. */
  setOutputDevice(deviceId: string, label = ''): Promise<void> {
    return this.device.choose(deviceId, label)
  }

  /** Reconnects to the last-used device: now if it's plugged in, else once it is. */
  restoreOutputDevice(): Promise<void> {
    return this.device.restore()
  }

  /** Gets the sound going, if it isn't yet (or no longer is). False: there's no device to play out of. */
  wake(): Promise<boolean> {
    return this.device.start()
  }

  // ---------------------------------------------------------------- channels

  private createChannel(id: string, name: string, group: 'click' | 'stem', fromSong = false, reference = false): Channel {
    // A song's track: as kept under its song, else as kept before that (under its own id).
    const mix = loadMix()
    const saved = (fromSong ? mix[this.mixKey(id, true)] : undefined) ?? mix[id] ?? {}
    const input = this.ctx.createGain()
    const gain = this.ctx.createGain()
    const panner = this.ctx.createStereoPanner()
    const fold = this.ctx.createGain()
    fold.channelCount = 1
    fold.channelCountMode = 'explicit'
    const sideMerger = this.ctx.createChannelMerger(2)
    const analyser = this.ctx.createAnalyser()
    analyser.fftSize = 512
    input.connect(gain)
    const ch: Channel = {
      id,
      name,
      group,
      buffer: null,
      input,
      gain,
      panner,
      fold,
      sideMerger,
      analyser,
      settings: {
        ...DEFAULT_SETTINGS,
        volume: this.startVolume({ fromSong }),
        // A song's original mix (a KeyFinder export's Reference) would double the stems: it starts muted.
        mute: reference,
        ...saved,
        solo: false,
      },
      fromSong,
      busGroup: group === 'stem' ? trackBus(name, this.trackBuses) : null,
      reference,
    }
    if (ch.busGroup && ch.busGroup !== 'click' && !this.groups.has(ch.busGroup)) {
      const g = loadMix()[this.groupKey(ch.busGroup)] ?? {}
      this.groups.set(ch.busGroup, { volume: g.volume ?? 0.75, mute: g.mute ?? false, solo: false })
    }
    this.channels.set(id, ch)
    this.order.push(id)
    this.route(ch)
    return ch
  }

  /**
   * Solo works in two places: stems and buses (soloing the Click bus leaves just the click), and
   * the click's own parts among themselves. A stem solo never silences the click.
   */
  private applyGains() {
    const all = [...this.channels.values()]
    // A track on the Click bus (a reference, say) is mixed by the Click strip, like the click itself.
    const onClickBus = (c: Channel) => c.group === 'stem' && c.busGroup === 'click'
    const grp = (c: Channel): GroupSettings | undefined =>
      onClickBus(c) ? this.clickBus?.settings : c.busGroup ? this.groups.get(c.busGroup) : undefined
    // The Cue strip solos like a track: the other tracks go quiet, the click keeps going.
    const cue = (c: Channel) => c.id === 'cues'
    const stemSolo = all.some((c) => (c.group === 'stem' || cue(c)) && (c.settings.solo || (!onClickBus(c) && !cue(c) && grp(c)?.solo)))
    const clickSolo = this.channels.get('click')?.settings.solo ?? false
    const partSolo = all.some((c) => c.group === 'click' && c.id !== 'click' && !cue(c) && c.settings.solo)
    const guided = this.cueGuided()
    const now = this.ctx.currentTime
    for (const ch of all) {
      const s = ch.settings
      const g = grp(ch)
      let on = !s.mute && !g?.mute && !(this.hideReference && ch.reference)
      // The song's own Guide track says the sections: the spoken cues would talk over it.
      if (cue(ch)) on &&= !guided
      if (onClickBus(ch)) on &&= !stemSolo || s.solo || clickSolo
      else if (ch.group === 'stem' || cue(ch)) on &&= stemSolo ? s.solo || !!g?.solo : !clickSolo
      else if (ch.id !== 'click') on &&= !partSolo || s.solo
      const gain = on ? faderToGain(s.volume) * (g ? faderToGain(g.volume) : 1) : 0
      ch.gain.gain.setTargetAtTime(gain, now, 0.01)
    }
  }

  /**
   * Where a song's track keeps its level and mute: under the song, so two songs' tracks never share
   * them (the demo songs' tracks have the same ids). The click's parts and the Cue keep their
   * level for every song, under their own id.
   */
  private mixKey(id: string, fromSong: boolean) {
    return fromSong && this.song ? `${this.song.id}/${id}` : id
  }

  /** Where the click's parts and the Cue keep their mute for a song: mutes stay in their songs. */
  private songMuteKey(id: string) {
    return this.song ? `mute:${this.song.id}:${id}` : null
  }

  private saveMix() {
    const out: Record<string, Partial<ChannelSettings>> = loadMix()
    for (const ch of this.channels.values()) {
      if (ch.fromSong) {
        out[this.mixKey(ch.id, true)] = { volume: ch.settings.volume, mute: ch.settings.mute }
        continue
      }
      // The level for every song; the mute for this one (with no song loaded, for every song).
      const muteKey = this.songMuteKey(ch.id)
      out[ch.id] = { ...out[ch.id], volume: ch.settings.volume, ...(muteKey ? {} : { mute: ch.settings.mute }) }
      if (muteKey) out[muteKey] = { mute: ch.settings.mute }
    }
    for (const [name, g] of this.groups) out[this.groupKey(name)] = { volume: g.volume, mute: g.mute }
    out[this.masterKey()] = { volume: this.masterVolume }
    if (mixTimer === undefined) mixTimer = setTimeout(writeMix, 400)
  }

  setChannel(id: string, patch: Partial<ChannelSettings>) {
    const ch = this.channels.get(id)
    if (!ch) return
    ch.settings = { ...ch.settings, ...patch }
    this.applyGains()
    this.saveMix()
    this.emit()
  }

  /** Where a fader starts: Settings ▸ Fader Default Level 80% is for a song's tracks (its own Click Track too). */
  private startVolume(ch: { fromSong: boolean }) {
    return ch.fromSong ? this.defaultVolume : DEFAULT_SETTINGS.volume
  }

  /** Puts one fader back at its default level. */
  resetVolume(id: string) {
    const ch = this.channels.get(id)
    if (ch) this.setChannel(id, { volume: this.startVolume(ch) })
  }

  /**
   * Puts the faders back at their default level, mutes left as they are: the loaded song's tracks
   * and the click's ('tracks', the Mixer), or the buses and the Click bus ('buses').
   */
  resetVolumes(which: 'tracks' | 'buses') {
    if (which === 'tracks') {
      for (const ch of this.channels.values()) ch.settings = { ...ch.settings, volume: this.startVolume(ch) }
    } else {
      for (const [id, g] of this.groups) this.groups.set(id, { ...g, volume: DEFAULT_SETTINGS.volume })
      this.clickBus.settings = { ...this.clickBus.settings, volume: DEFAULT_SETTINGS.volume }
      // The Cue strip stands beside the Click in the Buses view too.
      const cue = this.channels.get('cues')!
      cue.settings = { ...cue.settings, volume: DEFAULT_SETTINGS.volume }
    }
    this.applyGains()
    this.saveMix()
    this.emit()
  }

  /** A bus in the Buses view: its fader, mute and solo apply on top of its stems' own. */
  setGroup(id: BusId, patch: Partial<GroupSettings>) {
    const g = this.groups.get(id)
    if (!g) return
    this.groups.set(id, { ...g, ...patch })
    this.applyGains()
    this.saveMix()
    this.emit()
  }

  setMasterVolume(v: number) {
    this.masterVolume = v
    for (const out of this.outputs.values()) out.master.gain.setTargetAtTime(faderToGain(v), this.ctx.currentTime, 0.01)
    this.saveMix()
    this.emit()
  }

  /** Peak level (0..1+) of a channel's post-fader signal, for metering. */
  meter(id: string): number {
    const ch = this.channels.get(id)
    if (!ch || !this.playing) return 0
    return peakOf(ch.analyser)
  }

  /** A bus's level: the loudest of its stems. */
  groupMeter(id: BusId): number {
    if (!this.playing) return 0
    let peak = 0
    for (const ch of this.channels.values()) if (ch.busGroup === id) peak = Math.max(peak, peakOf(ch.analyser))
    return peak
  }

  /** The level of Main 1/2's left (0) or right (1), after the master fader and limiter. */
  masterMeter(side: 0 | 1): number {
    return this.masterMeters && this.playing ? peakOf(this.masterMeters[side]) : 0
  }

  // -------------------------------------------------------------------- song

  /** Loads a song (with stems already decoded/rendered). Stops playback. */
  load(song: Song) {
    this.transportRequest++
    this.stopSources()
    this.playing = false
    this.pausedPos = 0
    this.loop = null
    this.pendingJump = null
    this.song = song
    this.fadeArmed = true
    this.fadeOutScheduled = false
    this.atEnd = false
    this.dropSongChannels()
    // Bus settings and the master level may be kept per song; the cues are made for each song.
    this.groups.clear()
    this.channels.get('cues')!.buffer = null
    this.cuesOverGuide = false
    if (this.songMaster) this.reloadMaster()
    const reference = referenceOf(song)
    for (const stem of song.stems) {
      // A click stem (e.g. MultiTracks' Click Track) joins the click group and feeds the Click bus.
      const ch = this.createChannel(stem.id, stem.name, stem.id === song.clickStem ? 'click' : 'stem', true, reference(stem))
      ch.buffer = stem.buffer
      if (isFoldedStereo(stem.buffer)) {
        // Kept as one channel but stereo in the file: out of both sides at its full level, as
        // before (a mono input to the stereo panner would come out 3 dB down).
        ch.input.channelCount = 2
        ch.input.channelCountMode = 'explicit'
        ch.input.channelInterpretation = 'speakers'
      }
    }
    // The click's parts and the Cue: muted as they were in this song (else as for every song).
    const mix = loadMix()
    for (const c of CLICK_CHANNELS) {
      const ch = this.channels.get(c.id)!
      const own = mix[this.songMuteKey(c.id)!]?.mute
      ch.settings = { ...ch.settings, mute: typeof own === 'boolean' ? own : (mix[c.id]?.mute ?? false) }
    }
    this.regenerateClick()
    this.applyGains()
    this.emit()
  }

  /**
   * Overlap / Crossfade: loads the next song and starts it while this one's stems play out
   * underneath, or fade out over `crossfade` seconds as the next song fades in.
   */
  async handOff(next: Song, crossfade: number | null) {
    if (this.playing) this.ringOut(crossfade)
    this.load(next)
    if (crossfade) {
      const now = this.ctx.currentTime
      for (const ch of this.channels.values()) {
        if (!ch.fromSong || ch.group !== 'stem') continue
        ch.input.gain.setValueAtTime(0, now)
        ch.input.gain.linearRampToValueAtTime(1, now + crossfade)
      }
    }
    await this.play()
  }

  /**
   * Takes the playing song's stems out of the mixer but leaves them sounding until the song ends as
   * arranged (or `fade` seconds from now): at its Fade Out's end, fading as it would have, or where
   * a cut at the end leaves off, not at the end of the audio.
   */
  private ringOut(fade: number | null) {
    const isStem = (s: AudioBufferSourceNode) => {
      const ch = this.sourceChannel.get(s)
      return !!ch?.fromSong && ch.group === 'stem'
    }
    const keep = this.sources.filter(isStem)
    if (!keep.length) return
    const song = this.song!
    // Up to the hand-off the song plays without cuts in its way (it's in the last section heard),
    // so heard time runs with the clock.
    const left = Math.max(0, toHeard(song, this.endOfSong()) - toHeard(song, this.position))
    const end = this.ctx.currentTime + (fade ? Math.min(fade, left) : left)
    if (!fade) this.scheduleFadeOut(true)
    this.sources = this.sources.filter((s) => !keep.includes(s))
    // A cut being skipped just now: what it leaves plays up to it (and stops there by itself).
    this.ringing.push(...keep, ...this.leaving.filter(isStem))
    this.leaving = this.leaving.filter((s) => !isStem(s))
    const chans = new Set(keep.map((s) => this.sourceChannel.get(s)!))
    for (const ch of chans) {
      this.channels.delete(ch.id)
      this.order = this.order.filter((o) => o !== ch.id)
    }
    const now = this.ctx.currentTime
    let count = keep.length
    for (const s of keep) {
      s.onended = () => {
        s.disconnect()
        this.ringing = this.ringing.filter((r) => r !== s)
        if (--count > 0) return
        for (const ch of chans) this.disconnectChannel(ch)
      }
      try {
        s.loop = false
        s.stop(end)
      } catch {
        /* already over */
      }
    }
    if (fade) {
      for (const ch of chans) {
        ch.input.gain.setValueAtTime(ch.input.gain.value, now)
        ch.input.gain.linearRampToValueAtTime(0, now + fade)
      }
    }
  }

  /** Stop: the previous song's ring-out stops too (quickly faded, so it doesn't click). */
  private silenceRinging() {
    if (!this.ringing.length) return
    const now = this.ctx.currentTime
    for (const s of this.ringing) {
      const ch = this.sourceChannel.get(s)
      if (ch) {
        ch.input.gain.cancelScheduledValues(now)
        ch.input.gain.setValueAtTime(ch.input.gain.value, now)
        ch.input.gain.linearRampToValueAtTime(0, now + 0.03)
      }
      try {
        s.stop(now + 0.04)
      } catch {
        /* already over */
      }
    }
    this.ringing = []
  }

  /** Where the next song is handed in (Overlap / Crossfade); null for none. */
  setHandoff(time: number | null) {
    this.handoffAt = time
  }

  onHandoff(fn: () => void) {
    this.handoffListeners.add(fn)
    return () => {
      this.handoffListeners.delete(fn)
    }
  }

  /** Undoes a pre-roll or crossfade fade-in that's still under way: the stems back at full level. */
  private resetStemFades() {
    this.fadeOutScheduled = false
    const now = this.ctx.currentTime
    for (const ch of this.channels.values()) {
      if (!ch.fromSong || ch.group !== 'stem') continue
      ch.input.gain.cancelScheduledValues(now)
      ch.input.gain.setValueAtTime(1, now)
    }
  }

  /** Stops and lets go of the current song (e.g. it was deleted). */
  unload() {
    this.silenceRinging()
    this.stopSources()
    if (this.fading) this.cancelFade()
    this.playing = false
    this.pausedPos = 0
    this.atEnd = false
    this.loop = null
    this.pendingJump = null
    this.song = null
    this.dropSongChannels()
    for (const ch of this.channels.values()) ch.buffer = null
    this.emit()
  }

  private dropSongChannels() {
    for (const id of [...this.order]) {
      const ch = this.channels.get(id)!
      if (!ch.fromSong) continue
      this.disconnectChannel(ch)
      this.channels.delete(id)
      this.order = this.order.filter((o) => o !== id)
    }
  }

  /**
   * Lets go of the loaded song's audio, to make room before another song is read: a long
   * MultiTracks song can take a few gigabytes, and two at once may not fit.
   */
  release() {
    this.transportRequest++
    this.silenceRinging()
    this.stopSources()
    if (this.fading) this.cancelFade()
    this.playing = false
    // The clock reads 0:00 while the next song is read, not where the last one was.
    this.pausedPos = 0
    this.atEnd = false
    this.loop = null
    this.pendingJump = null
    this.handoffAt = null
    this.dropSongChannels()
    for (const c of CLICK_CHANNELS) this.channels.get(c.id)!.buffer = null
    this.song = null
    this.emit()
    freeMemory()
  }

  /** Whether the loaded song plays its own click stem instead of the generated click. */
  private get audioClick() {
    const id = this.song?.clickStem
    return !!id && this.channels.get(id)?.fromSong === true
  }

  /** Loads the current song again (after its click source changes), keeping the position and play state. */
  async reloadSong() {
    if (!this.song) return
    const pos = this.position
    const wasPlaying = this.playing
    this.load(this.song)
    this.pausedPos = Math.min(pos, this.song.duration)
    this.emit()
    if (wasPlaying) await this.play()
  }

  /** Re-renders the click after tempo / meter / offset changes. */
  regenerateClick() {
    if (!this.song) return
    // With the song's own click stem playing, the generated click stays silent.
    const bufs = this.audioClick ? null : renderClick(this.ctx, this.song, this.clickSound)
    for (const id of ['accent', 'q', 'e', 's'] as const) {
      const ch = this.channels.get(id)!
      const buffer = bufs?.[id] ?? null
      if (ch.buffer === buffer) continue
      ch.buffer = buffer
      if (this.playing) this.changeOver(ch)
    }
  }

  /** Call after mutating song.sections so an active loop follows its section. */
  sectionsChanged() {
    if (!this.song) return
    // A fade-out added, moved or changed: it applies from here on (one already behind the
    // playhead doesn't stop the song), and one under way follows the change.
    this.armFade(this.position)
    if (this.fadeOutScheduled) {
      this.clearFadeOut()
      if (this.playing) this.scheduleFadeOut()
    }
    if (this.loop) {
      // Not a section that's gone or cut: its music would go round with no button left to stop it.
      const own = this.song.sections.find((s) => s.id === this.loop!.sectionId)
      if (!own || own.skip) this.setLoop(null)
      else this.setLoop(own.id, this.loop.mode)
    }
    // The section playing was cut: on to where the music picks up again.
    if (this.playing && pastCut(this.song, this.position) !== null) this.seek(this.position)
  }

  get currentSong() {
    return this.song
  }

  // --------------------------------------------------------------- transport

  get position(): number {
    return this.playing ? this.positionAt(this.ctx.currentTime) : this.pausedPos
  }

  /** Where playback is, or will be, at a time on the audio clock: a jump on its way counts once it lands. */
  private positionAt(time: number): number {
    let base = { ctxTime: this.startCtxTime, offset: this.startOffset }
    if (time < this.startCtxTime && this.prevBase) base = this.prevBase
    let p = base.offset + Math.max(0, time - base.ctxTime)
    const l = this.loop
    if (l && base.offset < l.end && p >= l.end) {
      p = l.start + ((p - l.end) % (l.end - l.start))
    }
    return p
  }

  get isPlaying() {
    return this.playing
  }

  private startSources(offset: number, when: number) {
    // Starting inside a cut section starts where its music picks up again.
    if (this.song) offset = pastCut(this.song, offset) ?? offset
    for (const ch of this.channels.values()) if (ch.buffer) this.sources.push(this.startSource(ch, ch.buffer, offset, when))
    this.startCtxTime = when
    this.startOffset = offset
    this.lastTickPos = null
  }

  private startSource(ch: Channel, buffer: AudioBuffer, offset: number, when: number) {
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    this.loopSource(src, offset)
    src.connect(ch.input)
    src.start(when, Math.min(offset, buffer.duration))
    this.sourceChannel.set(src, ch)
    return src
  }

  /** Keeps a source playing from `from` in the section being repeated, unless it's already past it. */
  private loopSource(src: AudioBufferSourceNode, from: number) {
    const l = this.loop
    if (l) {
      src.loopStart = l.start
      src.loopEnd = l.end
    }
    src.loop = !!l && from < l.end
  }

  /**
   * Stops what's playing (and what a jump on its way is still leaving) now, or at `when`: where a
   * jump or a skipped cut lands. Until then it can still be stopped (`leaving`).
   */
  private stopSources(when?: number) {
    const old = this.sources
    this.sources = []
    if (when === undefined) {
      old.push(...this.leaving)
      this.leaving = []
      for (const s of old) {
        this.stopSource(s)
        s.disconnect()
      }
      return
    }
    this.leaving.push(...old)
    for (const s of old) {
      s.onended = () => {
        s.disconnect()
        this.leaving = this.leaving.filter((x) => x !== s)
      }
      this.stopSource(s, when)
    }
  }

  private stopSource(s: AudioBufferSourceNode, when?: number) {
    try {
      s.stop(when)
    } catch {
      /* already stopped */
    }
  }

  /** Takes back a jump (or a skipped cut) that hasn't landed: what's playing plays on. */
  private stayHere() {
    if (!this.playing || !this.prevBase || this.ctx.currentTime >= this.startCtxTime) return
    const staying = this.leaving
    this.leaving = []
    this.stopSources()
    this.sources = staying
    for (const s of staying) {
      s.onended = null
      // Stopping again, far off, is how a stop already scheduled is taken back.
      this.stopSource(s, 1e9)
    }
    this.startCtxTime = this.prevBase.ctxTime
    this.startOffset = this.prevBase.offset
    this.prevBase = null
    this.pendingJump = null
  }

  /**
   * A channel's new audio (the cues made, the click rendered again) comes in where the song is, the
   * others playing on. Starting them all again would leave a gap in the music, and undo a jump on
   * its way, a loop waiting further on or a fade-in.
   */
  private changeOver(ch: Channel) {
    const at = this.ctx.currentTime + 0.03
    const old = (list: AudioBufferSourceNode[]) => list.filter((s) => this.sourceChannel.get(s) === ch)
    const others = (list: AudioBufferSourceNode[]) => list.filter((s) => this.sourceChannel.get(s) !== ch)
    const going = old(this.sources)
    const left = old(this.leaving)
    this.sources = others(this.sources)
    const drop = (s: AudioBufferSourceNode, when?: number) => {
      s.onended = () => s.disconnect()
      this.stopSource(s, when)
    }
    if (at >= this.startCtxTime) {
      for (const s of going) drop(s, at)
      if (ch.buffer) this.sources.push(this.startSource(ch, ch.buffer, this.positionAt(at), at))
      return
    }
    // A jump on its way (or a start a moment off): the new audio waits for it, and what's playing
    // until then changes over too.
    for (const s of going) drop(s)
    if (ch.buffer) this.sources.push(this.startSource(ch, ch.buffer, this.startOffset, this.startCtxTime))
    if (!this.prevBase) return
    this.leaving = others(this.leaving)
    for (const s of left) drop(s, at)
    if (!ch.buffer) return
    const s = this.startSource(ch, ch.buffer, this.positionAt(at), at)
    s.onended = () => {
      s.disconnect()
      this.leaving = this.leaving.filter((x) => x !== s)
    }
    this.stopSource(s, this.startCtxTime)
    this.leaving.push(s)
  }

  /** The loop keeping playback in its section from `at`: none, if the loop's section is already behind. */
  private holding(at = this.position): Loop | null {
    return this.loop && at < this.loop.end ? this.loop : null
  }

  /**
   * Bumped by every play, pause and song load. A play that had to wait for the audio device to
   * wake up goes ahead only if nothing came after it: otherwise a Stop pressed meanwhile would be
   * undone, and two Plays would start the song twice, one copy beyond the reach of Stop.
   */
  private transportRequest = 0

  async play() {
    if (!this.song || this.playing) return
    const request = ++this.transportRequest
    if (!this.device.running && !(await this.wake())) return
    if (request !== this.transportRequest || !this.song || this.playing) return
    if (this.fading !== 'in') this.cancelFade()
    if (this.atEnd || this.pausedPos >= fullEnd(this.song) - 0.05) this.pausedPos = 0
    this.atEnd = false
    this.armFade(this.pausedPos)
    this.fadeOutScheduled = false
    // Song Section Pre-roll: from the start of a section, start a bar early, the click counting
    // in and the tracks fading up to full by the section's downbeat.
    let preroll = 0
    if (this.sectionPreroll && this.pausedPos > 0) {
      const sec = this.song.sections.find((s) => Math.abs(s.start - this.pausedPos) < 0.02)
      const from = sec ? barBefore(this.song, sec.start) : -1
      // Not when the bar before is cut: that music isn't heard before this section any more.
      const cutBefore = sec && cuts(this.song).some((c) => c.end > from + 1e-3 && c.start < sec.start - 1e-3)
      if (sec && from >= 0 && !cutBefore) {
        this.pausedPos = from
        preroll = sec.start - from
      }
    }
    const when = this.ctx.currentTime + 0.04
    this.startSources(this.pausedPos, when)
    if (preroll) {
      for (const ch of this.channels.values()) {
        if (!ch.fromSong || ch.group !== 'stem') continue
        ch.input.gain.cancelScheduledValues(when)
        ch.input.gain.setValueAtTime(0, when)
        ch.input.gain.linearRampToValueAtTime(1, when + preroll)
      }
    }
    this.prevBase = null
    this.playing = true
    this.sendMidi([this.pausedPos === 0 ? 0xfa : 0xfb])
    this.emit()
  }

  pause() {
    this.transportRequest++
    this.silenceRinging()
    if (!this.playing) return
    this.pausedPos = this.position
    this.stopSources()
    this.resetStemFades()
    this.playing = false
    this.pendingJump = null
    this.cancelFade()
    this.sendMidi([0xfc])
    this.emit()
  }

  toggle() {
    if (this.playing) this.pause()
    else void this.play()
  }

  seek(time: number) {
    if (!this.song) return
    time = Math.max(0, Math.min(time, this.song.duration))
    time = pastCut(this.song, time) ?? time
    if (this.loop && (time < this.loop.start || time >= this.loop.end)) this.loop = null
    this.pendingJump = null
    this.atEnd = false
    this.armFade(time)
    if (this.playing) {
      this.stopSources()
      this.resetStemFades()
      this.startSources(time, this.ctx.currentTime + 0.03)
      this.prevBase = null
    } else {
      this.pausedPos = time
      this.lastTickPos = null
    }
    this.emit()
  }

  /** Jump to a section. While playing, the jump is quantised according to `mode`. */
  jumpToSection(sectionId: string, mode: JumpMode) {
    const song = this.song
    if (!song) return
    const idx = song.sections.findIndex((s) => s.id === sectionId)
    if (idx < 0) return
    const target = song.sections[idx].start
    if (!this.playing || mode === 'immediate') {
      this.seek(target)
      return
    }
    // A cut about to be skipped: the jump leaves from here instead.
    if (!this.pendingJump) this.stayHere()
    if (this.loop && this.loop.sectionId !== sectionId) {
      // Let the current pass of the loop finish, then leave it.
      for (const s of [...this.sources, ...this.leaving]) s.loop = false
      this.rebase()
      this.loop = null
    }
    let when: number
    if (this.pendingJump) {
      // Re-target a jump that hasn't landed yet: what's playing goes on until its landing time.
      when = this.pendingJump.when
      const leaving = this.leaving
      this.leaving = []
      this.stopSources()
      this.leaving = leaving
    } else {
      const pos = this.position
      let landAt: number
      if (mode === 'bar') {
        // At the next bar, or at a cut that comes first (its music isn't heard).
        landAt = Math.min(nextBar(song, pos + 0.02), nextCut(song, pos - 0.001)?.start ?? Infinity)
      } else {
        // At the end of the section playing (in a loop, of this pass), wherever a loop may wait.
        const cur = song.sections.findIndex((_, i) => sectionEnd(song, i) > pos)
        landAt = sectionEnd(song, Math.max(0, cur))
      }
      when = this.ctx.currentTime + Math.max(0.03, landAt - pos)
      this.prevBase = { ctxTime: this.startCtxTime, offset: this.startOffset }
      this.stopSources(when)
    }
    this.startSources(target, when)
    // A fade-out under way stops where the jump lands; the fade comes again if the song reaches it.
    this.clearFadeOut(when)
    this.pendingJump = { sectionId, when }
    this.emit()
  }

  /** Re-anchors the position calculation at "now" so live loop changes stay consistent. */
  private rebase() {
    if (!this.playing) return
    const now = this.ctx.currentTime
    const pos = this.position
    if (now < this.startCtxTime) {
      // A jump on its way lands when and where it was going to; only what plays until then moves on.
      if (this.prevBase) this.prevBase = { ctxTime: now, offset: pos }
      return
    }
    this.startOffset = pos
    this.startCtxTime = now
    this.prevBase = null
  }

  setLoop(sectionId: string | null, mode: LoopMode = 'forever') {
    const song = this.song
    if (!song) return
    let loop: Loop | null = null
    if (sectionId !== null) {
      const idx = song.sections.findIndex((s) => s.id === sectionId)
      if (idx < 0) return
      loop = { sectionId, start: song.sections[idx].start, end: sectionEnd(song, idx), mode }
    }
    const inLoop = (t: number) => !!loop && t >= loop.start && t < loop.end
    // Repeating the section playing now is staying in it: a jump on its way out is taken back.
    if (inLoop(this.position) && !inLoop(this.startOffset)) this.stayHere()
    this.rebase()
    this.loop = loop
    const pos = this.position
    for (const s of this.leaving) this.loopSource(s, pos)
    // A jump on its way plays from where it lands.
    const from = this.ctx.currentTime < this.startCtxTime ? this.startOffset : pos
    for (const s of this.sources) this.loopSource(s, from)
    // While a loop holds playback, the fade waits: the tracks come back up.
    if (this.holding(pos)) this.clearFadeOut()
    this.emit()
  }

  /** Turns this kind of loop on for the section, or off if it's already on. */
  toggleLoop(sectionId: string, mode: LoopMode = 'forever') {
    const l = this.loop
    this.setLoop(l?.sectionId === sectionId && l.mode === mode ? null : sectionId, mode)
  }

  /** A section's loop button: off → repeat once → repeat until turned off → off. */
  cycleLoop(sectionId: string) {
    const l = this.loop?.sectionId === sectionId ? this.loop : null
    if (!l) this.setLoop(sectionId, 'once')
    else if (l.mode === 'once') this.setLoop(sectionId, 'forever')
    else this.setLoop(null)
  }

  /** Ramps every output's fade stage from where it is now to `to` over `seconds`. */
  private rampFade(to: number, seconds: number, from?: number) {
    const now = this.ctx.currentTime
    for (const { fade } of this.outputs.values()) {
      fade.gain.cancelScheduledValues(now)
      fade.gain.setValueAtTime(from ?? fade.gain.value, now)
      fade.gain.linearRampToValueAtTime(to, now + seconds)
    }
  }

  fadeOut(seconds = this.fadeSeconds) {
    if (!this.playing || this.fading === 'out') return
    window.clearTimeout(this.fadeTimer)
    this.fading = 'out'
    this.rampFade(0, seconds)
    this.fadeTimer = window.setTimeout(() => {
      this.pause()
    }, seconds * 1000 + 50)
    this.emit()
  }

  /** Starts playback from silence and brings the tracks up over `seconds`. */
  async fadeIn(seconds = this.fadeSeconds) {
    if (!this.song || this.playing) return
    const request = ++this.transportRequest
    if (!this.device.running && !(await this.wake())) return
    if (request !== this.transportRequest || this.playing) return
    window.clearTimeout(this.fadeTimer)
    this.fading = 'in'
    this.rampFade(1, seconds, 0)
    await this.play()
    this.fadeTimer = window.setTimeout(() => {
      this.fading = null
      this.emit()
    }, seconds * 1000)
  }

  /**
   * The Fade button: fades in from a stop, fades out while playing, and turns a fade-out
   * that's under way back up.
   */
  toggleFade(seconds = this.fadeSeconds) {
    if (!this.playing) return void this.fadeIn(seconds)
    if (this.fading !== 'out') return this.fadeOut(seconds)
    window.clearTimeout(this.fadeTimer)
    this.fading = 'in'
    this.rampFade(1, seconds / 2)
    this.fadeTimer = window.setTimeout(() => {
      this.fading = null
      this.emit()
    }, (seconds / 2) * 1000)
    this.emit()
  }

  private cancelFade() {
    window.clearTimeout(this.fadeTimer)
    const now = this.ctx.currentTime
    for (const { fade } of this.outputs.values()) {
      fade.gain.cancelScheduledValues(now)
      fade.gain.setValueAtTime(1, now)
    }
    this.fading = null
  }

  /** The song played to its end. `faded`: under a Fade Out from the Fade button, which stops the music there. */
  onEnded(fn: (faded: boolean) => void) {
    this.endedListeners.add(fn)
    return () => {
      this.endedListeners.delete(fn)
    }
  }

  /** Where playback stops: the fade-out's end, while it applies, else where the music runs out. */
  private endOfSong(): number {
    const song = this.song!
    const f = this.fadeArmed ? fadeOut(song) : null
    return f ? Math.min(f.end, fullEnd(song)) : fullEnd(song)
  }

  /** Whether a fade-out applies to playback started (or landing) at `from`. */
  private armFade(from: number) {
    const f = this.song ? fadeOut(this.song) : null
    this.fadeArmed = !f || from < f.end - 0.05
  }

  /** Takes a scheduled fade-out off the tracks at `when` (now if not given): back to full level. */
  private clearFadeOut(when?: number) {
    if (!this.fadeOutScheduled) return
    this.fadeOutScheduled = false
    const at = when ?? this.ctx.currentTime
    for (const ch of this.channels.values()) {
      if (!ch.fromSong || ch.group !== 'stem') continue
      const g = ch.input.gain
      if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(at)
      else g.cancelScheduledValues(at)
      g.setValueAtTime(1, at)
    }
  }

  /**
   * Section Fade Out: as playback reaches the fade, the tracks ramp down to silence by its end (the
   * click and spoken cues keep going, to count the band out). Started inside the fade, they come in
   * at the level the fade has reached there. `ahead`: schedule it now, however far off it is (a
   * song ringing out under the next one, which this no longer ticks for).
   */
  private scheduleFadeOut(ahead = false) {
    const song = this.song!
    const f = fadeOut(song)
    if (!f || !this.fadeArmed || this.fadeOutScheduled || this.holding()) return
    const now = this.ctx.currentTime
    // Before a scheduled start (a jump or a cut on its way), the position still runs on the old start.
    if (now < this.startCtxTime && !this.prevBase) return
    const at = toHeard(song, this.position)
    const start = toHeard(song, f.start)
    const end = toHeard(song, f.end)
    if ((!ahead && at < start - 0.3) || at >= end) return
    // Heard time runs with the clock (cuts are skipped without a gap).
    const t0 = now + Math.max(0, start - at)
    const t1 = now + (end - at)
    const g0 = at > start ? Math.max(0, Math.min(1, (end - at) / f.length)) : 1
    for (const ch of this.channels.values()) {
      if (!ch.fromSong || ch.group !== 'stem') continue
      const g = ch.input.gain
      if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(t0)
      else g.cancelScheduledValues(t0)
      g.setValueAtTime(g0, t0)
      g.linearRampToValueAtTime(0, t1)
      // A jump on its way: the fade runs until it lands, and the tracks are back at full level there.
      const jump = this.pendingJump
      if (jump && jump.when < t1) {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(jump.when)
        else g.cancelScheduledValues(jump.when)
        g.setValueAtTime(1, jump.when)
      }
    }
    this.fadeOutScheduled = true
  }

  private tick() {
    if (!this.playing || !this.song) return
    this.device.watch()
    if (this.pendingJump && this.ctx.currentTime >= this.pendingJump.when) {
      this.pendingJump = null
      // Landed: the fade-out applies (again) if the song plays into it from here.
      this.fadeOutScheduled = false
      this.armFade(this.position)
      this.prevBase = null
      this.lastTickPos = null
      this.emit()
    }
    // Repeat once: as soon as the loop has gone round, let playback carry on past its end.
    const l = this.loop
    if (l?.mode === 'once' && !this.pendingJump && this.startOffset < l.end) {
      const raw = this.startOffset + (this.ctx.currentTime - this.startCtxTime)
      if (raw >= l.end + 0.02) {
        const pos = this.position
        for (const s of this.sources) s.loop = false
        this.loop = null
        this.startOffset = pos
        this.startCtxTime = this.ctx.currentTime
        this.prevBase = null
        this.lastTickPos = null
        this.emit()
      }
    }
    // A cut section coming up: carry on from the end of it at the same instant, as a section jump
    // does. (Not while a loop holds playback in its section, or a jump is landing.)
    if (!this.pendingJump && this.ctx.currentTime >= this.startCtxTime) {
      const at = this.position
      const cut = nextCut(this.song, at - 0.001)
      const loop = this.holding(at)
      if (cut && cut.start - at < 0.25 && !(loop && loop.end <= cut.start)) {
        const when = Math.max(this.ctx.currentTime + 0.005, this.startCtxTime + (cut.start - this.startOffset))
        this.prevBase = { ctxTime: this.startCtxTime, offset: this.startOffset }
        this.stopSources(when)
        this.startSources(cut.end, when)
      }
    }
    // The hand-off point fires when playback runs across it, not when a seek or jump lands past it.
    const pos = this.position
    const last = this.lastTickPos
    this.lastTickPos = pos
    const h = this.handoffAt
    // Measured as heard: skipping a cut that ends at the hand-off point is still running across it.
    const heard = (t: number) => toHeard(this.song!, t)
    // Not out of a loop, nor when it's about to jump elsewhere or is being faded out to a stop.
    const leavingSong = !this.holding(pos) && !this.pendingJump && this.fading !== 'out'
    if (h !== null && leavingSong && last !== null && last < h && pos >= h && heard(pos) - heard(last) < 1.5) {
      this.handoffListeners.forEach((fn) => fn())
      return
    }
    this.scheduleFadeOut()
    if (!this.pendingJump && this.position >= this.endOfSong() && !this.holding()) {
      const end = this.endOfSong()
      const faded = this.fading === 'out'
      this.stopSources()
      this.resetStemFades()
      this.playing = false
      this.pausedPos = end
      this.atEnd = true
      this.cancelFade()
      this.sendMidi([0xfc])
      this.emit()
      this.endedListeners.forEach((fn) => fn(faded))
    }
  }

  // -------------------------------------------------------------------- MIDI

  private async initMidi() {
    if (!('requestMIDIAccess' in navigator)) return
    try {
      const access = await navigator.requestMIDIAccess()
      const refresh = () => {
        this.midi = [...access.outputs.values()]
        this.emit()
      }
      refresh()
      access.onstatechange = refresh
    } catch {
      /* MIDI not permitted */
    }
  }

  get midiAvailable() {
    return this.midiOut && this.midi.length > 0
  }

  sendMidi(bytes: number[]) {
    if (this.midiMuted || !this.midiOut) return
    for (const out of this.midi) {
      // An output that's going away (unplugged) can refuse: that never stops the transport.
      try {
        out.send(bytes)
      } catch {
        /* the device is gone */
      }
    }
  }

  setMidiMuted(m: boolean) {
    this.midiMuted = m
    this.emit()
  }

  // ------------------------------------------------------------ subscription

  private groupList(): EngineState['groups'] {
    const out: EngineState['groups'] = []
    for (const id of this.order) {
      const c = this.channels.get(id)!
      if (!c.busGroup || c.busGroup === 'click') continue
      let g = out.find((x) => x.id === c.busGroup)
      if (!g)
        out.push(
          (g = {
            id: c.busGroup,
            settings: this.groups.get(c.busGroup)!,
            members: [],
            output: this.groupRoute(c.busGroup),
            side: this.sideSetting(`bus:${c.busGroup}`),
          }),
        )
      g.members.push(c.id)
    }
    const rank = (id: BusId) => BUSES.findIndex((b) => b.id === id)
    return out.sort((a, b) => rank(a.id) - rank(b.id))
  }

  private buildState(): EngineState {
    return {
      playing: this.playing,
      loop: this.loop,
      pendingJump: this.pendingJump,
      fade: this.fading,
      masterVolume: this.masterVolume,
      outputCount: this.outputCount,
      outputDeviceId: this.device.id,
      outputAway: this.device.away,
      audioClick: this.audioClick,
      channels: this.order.map((id) => {
        const c = this.channels.get(id)!
        return {
          id: c.id,
          name: c.name,
          group: c.group,
          busGroup: c.busGroup,
          output: this.channelOutput(c),
          side: this.sideOf(c),
          reference: c.reference,
          settings: c.settings,
        }
      }),
      cues: !!this.channels.get('cues')?.buffer,
      cueGuided: this.cueGuided(),
      guideTrack: this.hasGuideTrack(),
      autoPan: this.autoPanning,
      midiOut: this.midiOut,
      groups: this.groupList(),
    }
  }

  private emit() {
    // The song is watched (for its end, its cuts, a loop...) only while it plays.
    if (!this.playing) {
      window.clearInterval(this.tickTimer)
      this.tickTimer = undefined
    } else this.tickTimer ??= window.setInterval(() => this.tick(), 30)
    this.state = this.buildState()
    this.listeners.forEach((fn) => fn())
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getState = () => this.state

  dispose() {
    window.clearInterval(this.tickTimer)
    void this.ctx.close()
  }
}

export type { Bus }
