/**
 * High-quality sample-rate conversion: a Kaiser-windowed sinc, applied polyphase.
 *
 * Stems are converted once, when they load, to the audio device's rate, so the browser plays
 * them sample for sample. Left to itself it converts while playing by straight-line
 * interpolation, which adds grit (images and aliases about 25 dB down) to anything bright:
 * cymbals, sibilance, the edge of a click. This keeps those artifacts out of the audible band.
 */

import { KERNEL_TAPS, type Kernel, resampleKernel } from './resampleKernel'
import type { ReadSamples } from './wav'

/** Zero crossings of the sinc on each side: 12 keeps images and aliases below about -75 dB. */
const ZEROS = 12
const BETA = 7.8
/** A passband edge of 94 % of the narrower Nyquist: flat to 20.7 kHz at 44.1 kHz. */
const CUTOFF = 0.94
/** Phases of the filter kept in the table; a ratio needing more is quantized to these. */
const MAX_PHASES = 4096
/** Output samples made in one go, from the input around them. */
const RUN = 4096

function besselI0(x: number): number {
  let sum = 1
  let term = 1
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
    if (term < sum * 1e-12) break
  }
  return sum
}

function isSilent(samples: Float32Array): boolean {
  for (let i = 0; i < samples.length; i++) if (samples[i] !== 0) return false
  return true
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** Converts sound from one rate to another, a piece at a time: a long stem is never held whole twice. */
export class RateConverter {
  /** `L` output samples for every `M` input samples. */
  private readonly L: number
  private readonly M: number
  /** The filter reaches from `H` - 1 input samples before the output's place to `H` after it. */
  private readonly H: number
  /** That, rounded up for the fast loop: each filter's length in the table. */
  private readonly taps: number
  private readonly phases: number
  /** The fast loop, where it can be used. */
  private readonly kernel: Kernel | null
  /** The filters, then the input for one run, then its output. */
  private readonly memory: Float32Array
  private readonly inputAt: number
  private readonly outputAt: number

  constructor(
    readonly from: number,
    readonly to: number,
  ) {
    const g = gcd(Math.round(from), Math.round(to))
    const L = (this.L = Math.round(to) / g)
    const M = (this.M = Math.round(from) / g)
    const phases = (this.phases = Math.min(L, MAX_PHASES))
    // Cutoff in cycles per input sample: below the output's Nyquist when going down.
    const fc = 0.5 * CUTOFF * Math.min(1, to / from)
    const half = ZEROS / (2 * fc) // the filter's half-width, in input samples
    const H = (this.H = Math.ceil(half))
    const taps = (this.taps = Math.ceil((2 * H) / KERNEL_TAPS) * KERNEL_TAPS)
    this.inputAt = phases * taps
    this.outputAt = this.inputAt + Math.ceil((RUN * M) / L) + taps + 2
    const size = this.outputAt + RUN
    // The fast loop steps from filter to filter exactly: it can't round to the nearest one.
    this.kernel = phases === L ? resampleKernel(size * 4) : null
    this.memory = this.kernel ? new Float32Array(this.kernel.memory, 0, size) : new Float32Array(size)

    const filter = new Float64Array(taps)
    const i0b = besselI0(BETA)
    for (let p = 0; p < phases; p++) {
      const frac = p / phases
      let sum = 0
      for (let j = 0; j < taps; j++) {
        const x = frac - (j - H + 1) // distance from the output position to input sample i + j - H + 1
        const r = x / half
        filter[j] = 0
        if (Math.abs(r) >= 1) continue
        const s = x === 0 ? 1 : Math.sin(2 * Math.PI * fc * x) / (2 * Math.PI * fc * x)
        filter[j] = 2 * fc * s * (besselI0(BETA * Math.sqrt(1 - r * r)) / i0b)
        sum += filter[j]
      }
      // Unity gain at DC for every phase.
      for (let j = 0; j < taps; j++) this.memory[p * taps + j] = filter[j] / sum
    }
  }

  /** How many samples `frames` of the input make. */
  length(frames: number): number {
    return Math.round((frames * this.L) / this.M)
  }

  /** Fills `out` with a channel's converted samples from `start` on; `read` gives its `frames` input samples. */
  convert(read: ReadSamples, frames: number, channel: number, out: Float32Array, start: number) {
    const { L, M, H, taps, memory, inputAt, outputAt, kernel } = this
    for (let done = 0; done < out.length; done += RUN) {
      const n = start + done
      const count = Math.min(RUN, out.length - done)
      // The input under the first output's filter, to the end of the last one's.
      const first = Math.floor((n * M) / L) - H + 1
      // One more, for a place rounded to the next filter (see slow).
      const end = Math.floor(((n + count - 1) * M) / L) - H + 1 + taps + 1
      const a = Math.min(frames, Math.max(0, first))
      const b = Math.max(a, Math.min(frames, end))
      const input = memory.subarray(inputAt, inputAt + end - first)
      // Silence before the stem starts and after it ends.
      input.fill(0, 0, a - first)
      input.fill(0, b - first)
      if (b > a) read(input.subarray(a - first, b - first), channel, a)
      // Stems are mostly silence between their parts: it stays silence.
      if (isSilent(input)) {
        out.fill(0, done, done + count)
        continue
      }
      if (kernel) kernel.run(inputAt * 4, outputAt * 4, count, 0, taps * 4, L, Math.floor(M / L) * 4, M % L, (n * M) % L)
      else this.slow(count, (n * M) % L)
      out.set(memory.subarray(outputAt, outputAt + count), done)
    }
  }

  /** What the fast loop does, for a ratio with more phases than there are filters, or without WebAssembly. */
  private slow(count: number, rest: number) {
    const { L, M, H, taps, phases, memory, inputAt, outputAt } = this
    const stepWhole = Math.floor(M / L)
    const stepRest = M - stepWhole * L
    // Each output's place, stepped: input sample `i` plus `rest` / L of the next.
    let i = inputAt
    for (let n = 0; n < count; n++) {
      let k = i
      let p = rest
      if (phases !== L) {
        p = Math.round((rest / L) * phases)
        if (p === phases) {
          p = 0
          k++
        }
      }
      let sum = 0
      for (let j = 0, t = p * taps; j < 2 * H; j++) sum += memory[t + j] * memory[k + j]
      memory[outputAt + n] = sum
      i += stepWhole
      rest += stepRest
      if (rest >= L) {
        rest -= L
        i++
      }
    }
  }
}
