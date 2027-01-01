/**
 * Reads a song's tempo changes and time signature changes from its click stem (a MultiTracks
 * "Click Track", KeyFinder's click on the song's own beats): each click is a beat, the space
 * between clicks is the tempo, and the accented clicks are the downbeats, so the number of
 * clicks from one accent to the next is the bar's length. The first accent is bar 1.
 */
import type { MeterChange, TempoChange } from './grid'

export interface ClickMap {
  /** Seconds to the first downbeat (bar 1, beat 1); the first click when no accents are heard. */
  offset: number
  tempos: TempoChange[]
  /** Bars as counted from the accents; empty when the click has none. */
  meters: MeterChange[]
  clicks: number
}

interface Click {
  time: number
  freq: number
  amp: number
}

/** Each click: where it starts, how high it is and how loud. */
function findClicks(data: Float32Array, sr: number): Click[] {
  // The level every 5 ms: a click is a jump in it, so one that rings on (a beep, a cowbell) is still one.
  const hop = Math.round(sr * 0.005)
  const level = new Float32Array(Math.ceil(data.length / hop))
  let peak = 0
  for (let k = 0, i = 0; k < level.length; k++) {
    let top = 0
    for (const end = Math.min(data.length, i + hop); i < end; i++) if (Math.abs(data[i]) > top) top = Math.abs(data[i])
    level[k] = top
    if (top > peak) peak = top
  }
  if (peak < 1e-3) return []
  const threshold = peak * 0.2
  const quiet = 14 // no two clicks closer than 70 ms (an 850 BPM ceiling)
  const win = Math.round(sr * 0.03)
  const step = Math.max(1, Math.round(sr / 12000))
  const clicks: Click[] = []
  let last = -quiet
  for (let k = 0; k < level.length; k++) {
    // Compared with the 20 ms before it, whose level goes up and down where two tones beat. (Not
    // with the last 5 ms: the click may have started in them.)
    const before = Math.max(level[k - 2] ?? 0, level[k - 3] ?? 0, level[k - 4] ?? 0, level[k - 5] ?? 0)
    if (level[k] < threshold || level[k] < before * 1.5 || k - last < quiet) continue
    last = k
    const over = Math.max(threshold, before * 1.5)
    let from = k * hop
    while (Math.abs(data[from]) < over) from++
    const end = Math.min(data.length, from + win)
    // Both by its energy, and the pitch without the treble: peaks and zero crossings differ from one
    // noisy click to the next, and an MP3's treble from one click to another that was the same.
    let energy = 0
    let low = 0
    let change = 0
    let previous = 0
    for (let i = from; i < end; i += step) {
      let sum = 0
      for (let j = i; j < i + step && j < end; j++) {
        sum += data[j]
        energy += data[j] ** 2
      }
      low += sum ** 2
      change += (sum - previous) ** 2
      previous = sum
    }
    const freq = low ? (sr / step / Math.PI) * Math.asin(Math.min(1, Math.sqrt(change / low) / 2)) : 0
    clicks.push({ time: from / sr, freq, amp: Math.sqrt(energy / (end - from)) })
  }
  return clicks
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * The clicks of a song that keeps to one beat all through: without what sounds in between (a voice
 * counting in, eighths for a while), and with one for each beat that's missing (under the voice, or
 * where only 1 and 3 are clicked). Null where it doesn't, or where too many are missing. Without
 * `accents` to tell eighths from a tempo twice as fast, they're that tempo.
 */
function onTheBeat(clicks: Click[], beat: number, accents: boolean): Click[] | null {
  const near = beat * 0.025
  /** The click nearest to `t`, if it's within `far` of it. */
  const at = (t: number, far: number, from: number) => {
    let best = -1
    for (let i = from; i < clicks.length && clicks[i].time < t + far; i++) {
      if (Math.abs(clicks[i].time - t) < Math.abs((clicks[best]?.time ?? t - far) - t)) best = i
    }
    return best
  }
  const first = clicks.findIndex((c, k) => at(c.time + beat, near, k) > 0 && at(c.time + 2 * beat, near, k) > 0)
  if (first < 0) return null

  // A voice seldom has the pitch of the clicks that follow each other on the beat.
  const pitches = clicks.filter((c, k) => at(c.time + beat, near, k) > 0).map((c) => c.freq)
  const isClick = clicks.map(({ freq }) => pitches.filter((p) => Math.abs(p - freq) < freq * 0.05).length > pitches.length / 20)
  // Four clicks in a row with neither whole beats between them nor halves, thirds or quarters keep a
  // tempo of their own: a slower intro, a ritardando.
  const fits = (gap: number) => {
    const n = accents ? Math.max(gap / beat, beat / gap) : gap / beat
    return Math.abs(n - Math.round(n)) < 0.025
  }
  let apart = 0
  for (let k = 1; k < clicks.length; k++) {
    apart = isClick[k] && isClick[k - 1] && !fits(clicks[k].time - clicks[k - 1].time) ? apart + 1 : 0
    if (apart === 3) return null
  }

  // From the first beat on, also where a voice covered the one after it.
  let i = first
  for (let k = first - 1; k >= 0; k--) {
    const beats = (clicks[first].time - clicks[k].time) / beat
    if (isClick[k] && Math.abs(beats - Math.round(beats)) < 0.05) i = k
  }
  const [freq, amp] = [median(clicks.map((c) => c.freq)), median(clicks.map((c) => c.amp))]
  const out = [clicks[i]]
  let found = 1
  /** How many of `out` there are up to the last click found. */
  let heard = 1
  for (let t = clicks[i].time + beat; t < clicks[clicks.length - 1].time + near; t = out[out.length - 1].time + beat) {
    // A little further away after a voice: it may have been taken for a click beside it.
    const k = at(t, out.length > heard || !isClick[i] ? near * 2 : near, i + 1)
    out.push(k > 0 ? clicks[k] : { time: t, freq, amp })
    if (k < 0) continue
    i = k
    found++
    heard = out.length
  }
  return found > out.length * 0.6 ? out.slice(0, heard) : null
}

/**
 * The clicks that start a bar: the accented ones. A count-in can have every beat accented: that's
 * bars as long as the first one after it.
 */
function downbeatsOf(marks: boolean[]): number[] {
  const at = marks.flatMap((m, i) => (m ? [i] : []))
  const first = at.findIndex((n, i) => at[i + 1] - n > 1)
  if (first < 1) return at
  const bar = at[first + 1] - at[first]
  const countIn: number[] = []
  for (let n = at[first] - bar; n >= at[0]; n -= bar) countIn.unshift(n)
  return [...countIn, ...at.slice(first)]
}

/** Accents are one in two to one in sixteen clicks. */
const LONGEST_BAR = 16

/**
 * How many clicks are in bars of a length that's found again; 0 where a quarter of them aren't, as
 * with clicks that differ by chance.
 */
function clicksInBars(downbeats: number[]): number {
  const bars = downbeats.slice(1).map((n, i) => n - downbeats[i])
  const regular = bars.filter((n) => n > 1 && n <= LONGEST_BAR && (bars.length === 1 || bars.filter((x) => x === n).length > 1))
  const clicks = regular.reduce((sum, n) => sum + n, 0)
  return clicks < (downbeats[downbeats.length - 1] - downbeats[0]) * 0.75 ? 0 : clicks
}

/**
 * The clicks that start a bar, if the click has two kinds: the fewer of two pitches (or levels) that
 * stand apart, and come round regularly. Where it has more (the bar, the beat, the eighths between),
 * the rarest.
 */
function findDownbeats(clicks: Click[]): number[] | null {
  let best: { downbeats: number[]; inBars: number; count: number } | null = null
  for (const feature of ['freq', 'amp'] as const) {
    const values = clicks.map((c) => c[feature])
    const hi = Math.max(...values)
    if (hi <= 0) continue
    // Two groups split at each of the widest gaps between sorted values.
    const sorted = [...values].sort((a, b) => a - b)
    const gaps = sorted
      .slice(1)
      .map((v, i) => ({ gap: v - sorted[i], cut: (v + sorted[i]) / 2 }))
      .filter((g) => g.gap / hi >= 0.08)
      .sort((a, b) => b.gap - a.gap)
      .slice(0, 3)
    for (const { cut } of gaps) {
      const high = values.map((v) => v > cut)
      const highCount = high.filter(Boolean).length
      const marks = highCount <= clicks.length - highCount ? high : high.map((h) => !h)
      const count = marks.filter(Boolean).length
      if (count < 2 || count > clicks.length / 2) continue
      const downbeats = downbeatsOf(marks)
      const inBars = clicksInBars(downbeats)
      const more = inBars - (best?.inBars ?? 0)
      const close = clicks.length * 0.1
      if (more > close || (best && inBars && more > -close && count < best.count)) best = { downbeats, inBars, count }
    }
  }
  return best?.downbeats ?? null
}

/**
 * Each bar's first click and length. Where a voice covered an accent, or sounded like one, a bar or
 * two come out wrong, and in step again after that (or the song is over): those are like the rest.
 * So is a stop, a whole number of bars without a click. Three bars or more of another length, all
 * the same, are what they are.
 */
function barsFrom(downbeats: number[]): { at: number; beats: number }[] {
  const bars = downbeats.slice(1).map((n, i) => ({ at: downbeats[i], beats: n - downbeats[i] }))
  const count = (n: number) => bars.filter((b) => b.beats === n).length
  const usual = median(bars.map((b) => b.beats))
  const out: typeof bars = []
  for (let i = 0; i < bars.length; ) {
    let end = i
    while (end < bars.length && bars[end].beats !== usual && count(bars[end].beats) * 4 < bars.length) end++
    const total = (bars[end]?.at ?? downbeats[downbeats.length - 1]) - bars[i].at
    const alike = end > i + 2 && bars.slice(i, end).every((b) => b.beats === bars[i].beats)
    if (end > i && !alike && (total <= usual * 2 || end === i + 1) && (total % usual === 0 || end === bars.length)) {
      for (let done = 0; done < total; done += usual) out.push({ at: bars[i].at + done, beats: usual })
      i = end
    } else out.push(bars[i++])
  }
  return out
}

/** A tempo to two decimals, or the whole number it's next to, unless that's 15 ms off by the end of the stretch it was measured on. */
const roundBpm = (beats: number, seconds: number) => {
  const bpm = (60 * beats) / seconds
  const whole = Math.round(bpm)
  const same = Math.abs(bpm - whole) < 0.06 && Math.abs((60 * beats) / whole - seconds) < 0.015
  return same ? whole : Math.round(bpm * 100) / 100
}

/**
 * Steady stretches of the click, as tempo changes: a new tempo where two clicks in a row leave the
 * old one, both sooner or both later than they should come. (One sooner and the next later is a
 * single click out of place.) The last click alone doesn't make one.
 */
function tempoChanges(times: number[]): TempoChange[] | null {
  const gaps = times.slice(1).map((t, i) => t - times[i])
  const sortedGaps = [...gaps].sort((a, b) => a - b)
  const typical = sortedGaps[Math.floor(sortedGaps.length / 2)]
  if (!(typical > 0.12 && typical < 2.5)) return null
  const segments: { from: number; to: number }[] = [] // click indexes
  let from = 0
  let ref = gaps[0]
  for (let i = 1; i < gaps.length; i++) {
    const off = (g: number) => (Math.abs(g - ref) / ref > 0.025 ? Math.sign(g - ref) : 0)
    // A stop in the click (a gap of two beats or more) carries on at the same tempo after it. With
    // another as long after it, it's the beat of a slower tempo.
    if (gaps[i] > ref * 1.8 && !(Math.abs(gaps[i + 1] / gaps[i] - 1) < 0.025)) {
      segments.push({ from, to: i })
      from = i + 1
      ref = gaps[i + 1] ?? ref
      i++
      continue
    }
    if (off(gaps[i]) && (i + 1 >= gaps.length || off(gaps[i + 1]) === off(gaps[i]))) {
      segments.push({ from, to: i })
      from = i + 1 < gaps.length ? i : gaps.length
      ref = gaps[i]
      continue
    }
    // Follow slow drift: the reference is the average of the stretch so far.
    ref = (times[i + 1] - times[from]) / (i + 1 - from)
  }
  segments.push({ from, to: gaps.length })
  const out: TempoChange[] = []
  for (const s of segments) {
    const beats = s.to - s.from
    if (beats < 1) continue
    const bpm = roundBpm(beats, times[s.to] - times[s.from])
    const last = out[out.length - 1]
    if (last && Math.abs(last.bpm - bpm) / bpm < 0.005) continue
    out.push({ start: Math.round(times[s.from] * 1000) / 1000, bpm })
  }
  if (!out.length || out.length > gaps.length / 2 + 1) return null
  out[0] = { ...out[0], start: 0 }
  return out
}

/** The tempos and bars of clicks that are a beat each, or null when they keep no tempo. */
function mapOf(clicks: Click[], beatUnit: number): ClickMap | null {
  const times = clicks.map((c) => c.time)
  const tempos = tempoChanges(times)
  if (!tempos) return null
  const downbeats = findDownbeats(clicks)
  const meters: MeterChange[] = []
  let offset = times[0]
  if (downbeats) {
    offset = times[downbeats[0]]
    for (const { at, beats } of barsFrom(downbeats)) {
      if (beats > LONGEST_BAR * 2 || beats === meters[meters.length - 1]?.timeSig[0]) continue
      meters.push({ start: Math.round(times[at] * 1000) / 1000, timeSig: [beats, beatUnit] })
    }
    if (meters.length) meters[0] = { ...meters[0], start: 0 }
  }
  return { offset: Math.round(offset * 1000) / 1000, tempos, meters, clicks: clicks.length }
}

/** The tempo map a click stem plays, or null when it doesn't sound like a click. */
export function detectClickMap(data: Float32Array, sampleRate: number, beatUnit = 4): ClickMap | null {
  const clicks = findClicks(data, sampleRate)
  if (clicks.length < 8) return null
  const map = mapOf(clicks, beatUnit)
  if (map?.tempos.length === 1) return map
  // Where the tempo seems to change, it may be one beat with something in between: if that's simpler.
  const changes = (m: ClickMap | null) => (m ? m.tempos.length + m.meters.length : Infinity)
  const beat = median(clicks.slice(1).map((c, i) => c.time - clicks[i].time))
  const on = onTheBeat(clicks, beat, !map || map.meters.length > 0)
  const one = on && mapOf(on, beatUnit)
  if (!one || changes(one) >= changes(map)) return map
  // Bars of 6 or 8 where the click goes half as fast for a while: it counts eighths in the rest.
  const slower = clicks.some((_, i) => i > 2 && [0, 1, 2].every((k) => Math.abs((clicks[i - k].time - clicks[i - k - 1].time) / beat - 2) < 0.05))
  if (!slower || !one.meters.length || one.meters.some((m) => m.timeSig[0] < 6 || m.timeSig[0] % 2)) return one
  return {
    ...one,
    tempos: one.tempos.map((t) => ({ ...t, bpm: Math.round(t.bpm * 50) / 100 })),
    meters: one.meters.map((m) => ({ ...m, timeSig: [m.timeSig[0] / 2, beatUnit] })),
  }
}

/** A click stem's samples, mixed to one channel. */
export function clickSamples(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0)
  const a = buffer.getChannelData(0)
  const b = buffer.getChannelData(1)
  const out = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2
  return out
}

/**
 * What the song takes from a click map. With a tempo known from elsewhere (a MultiTracks name),
 * a click that counts in eighths (twice that) or halves is counted in the song's beats; a click
 * at some other speed keeps only its bar 1.
 */
export function songTiming(
  map: ClickMap,
  knownBpm: number | null,
): { clickOffset: number; bpm?: number; timeSig?: [number, number]; tempos?: TempoChange[]; meters?: MeterChange[] } {
  let tempos = map.tempos
  let meters = map.meters
  if (knownBpm) {
    const main = [...tempos].sort((a, b) => a.bpm - b.bpm)[Math.floor(tempos.length / 2)].bpm
    const ratio = main / knownBpm
    const scale = [1, 2, 0.5].find((r) => Math.abs(ratio / r - 1) < 0.03)
    if (!scale) return { clickOffset: map.offset }
    if (scale !== 1) {
      tempos = tempos.map((t) => ({ start: t.start, bpm: Math.round((t.bpm / scale) * 100) / 100 }))
      meters = meters
        .map((m) => ({ start: m.start, timeSig: [m.timeSig[0] / scale, m.timeSig[1]] as [number, number] }))
        .filter((m) => Number.isInteger(m.timeSig[0]) && m.timeSig[0] >= 1)
    }
    // A steady click at the known tempo: the known (exact) BPM, no changes.
    if (tempos.length === 1) tempos = [{ start: 0, bpm: knownBpm }]
  }
  return {
    clickOffset: map.offset,
    bpm: tempos[0].bpm,
    timeSig: meters[0]?.timeSig,
    tempos: tempos.length > 1 ? tempos : undefined,
    meters: meters.length > 1 ? meters : undefined,
  }
}
