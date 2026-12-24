/**
 * The output limiter, as an AudioWorklet (plain JavaScript: it's loaded into the audio thread as is).
 *
 * It looks 1.5 ms ahead, so the gain is already down when a peak arrives: no overs, and the
 * gain eases down over those 1.5 ms instead of snapping, which is what a compressor's attack on a
 * click sounds like (crunch). Below the ceiling the sound passes untouched, only delayed.
 * Channels are linked, so a stereo image doesn't shift. Options: ceiling (dBFS), release (s).
 *
 * It runs for as long as Player is open, some 375 times a second, so it does no more than it has
 * to: nothing during silence, and only the delay while there's nothing to turn down.
 */
class Limiter extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const o = options.processorOptions ?? {}
    this.ceiling = 10 ** ((o.ceiling ?? -1) / 20)
    this.lookahead = Math.max(1, Math.round((o.lookahead ?? 0.0015) * sampleRate))
    this.recover = 1 - Math.exp(-1 / ((o.release ?? 0.08) * sampleRate))
    const n = this.lookahead + 1
    this.delay = [new Float32Array(n), new Float32Array(n)]
    this.pos = 0
    /** Silent samples in a row until now: once there are `n`, the delay holds only silence. */
    this.silent = n
    /**
     * The gains wanted by the samples still in the window that may yet be the lowest: each lower
     * than those that came after it, the lowest first. `first` and `count` say where they are (it
     * goes round), and `at` how many samples ago each was, counted from the start.
     */
    this.wanted = new Float64Array(n + 1)
    this.at = new Float64Array(n + 1)
    this.first = 0
    this.count = 0
    this.time = 0
    // The held gain over the last window, averaged into a smooth ramp. (In full precision: what's
    // added to the sum has to be exactly what's taken off it later, or the level drifts.)
    this.box = new Float64Array(n)
    this.rest()
  }

  /** The gain is all the way up, with nothing in the window to turn down. */
  rest() {
    this.held = 1
    this.box.fill(1)
    this.boxSum = this.box.length
    this.count = 0
    this.resting = true
  }

  process(inputs, outputs) {
    const input = inputs[0]
    const output = outputs[0]
    const channels = Math.min(output.length, 2)
    if (!channels) return true
    const frames = output[0].length
    const n = this.box.length

    let loudest = 0
    for (let c = 0; c < input.length && c < channels; c++) {
      const x = input[c]
      for (let i = 0; i < frames; i++) {
        const a = x[i] < 0 ? -x[i] : x[i]
        if (a > loudest) loudest = a
      }
    }
    if (this.resting && loudest <= this.ceiling) {
      // Silence in and silence still to come out, which is what the output holds already.
      if (loudest === 0 && this.silent >= n) return true
      this.silent = loudest === 0 ? this.silent + frames : 0
      for (let c = 0; c < channels; c++) this.pass(input[c] ?? input[0], output[c], this.delay[c], frames)
      this.pos = (this.pos + frames) % n
      return true
    }
    this.resting = false
    this.silent = 0
    this.limit(input, output, channels, frames)
    // Back up, but for less than anyone could hear, and nothing left in the window: at rest again.
    if (this.wanted[this.first] === 1 && this.held > 1 - 1e-7 && this.boxSum > n * (1 - 1e-7)) this.rest()
    return true
  }

  /** The sound as it is, only delayed. */
  pass(x, out, delay, frames) {
    const n = delay.length
    let p = this.pos
    for (let i = 0; i < frames; i++) {
      const next = p + 1 === n ? 0 : p + 1
      out[i] = delay[next]
      delay[p] = x ? x[i] : 0
      p = next
    }
  }

  limit(input, output, channels, frames) {
    const { wanted, at, box, delay, ceiling } = this
    const n = box.length
    const size = wanted.length
    const left = input[0]
    const right = input[1] ?? input[0]
    for (let i = 0; i < frames; i++) {
      const l = left ? left[i] : 0
      const r = right ? right[i] : 0
      let peak = l < 0 ? -l : l
      if (channels > 1) {
        const a = r < 0 ? -r : r
        if (a > peak) peak = a
      }
      const need = peak > ceiling ? ceiling / peak : 1
      // The lowest gain any sample still in the window needs: held until it has passed.
      const now = this.time++
      if (this.count && at[this.first] <= now - n) {
        this.first = (this.first + 1) % size
        this.count--
      }
      while (this.count && wanted[(this.first + this.count - 1) % size] >= need) this.count--
      const last = (this.first + this.count++) % size
      wanted[last] = need
      at[last] = now
      const low = wanted[this.first]
      // Down at once (the averaging below makes the ramp), back up gently.
      this.held = low < this.held ? low : this.held + (low - this.held) * this.recover
      const p = this.pos
      this.boxSum += this.held - box[p]
      box[p] = this.held
      const gain = Math.min(1, this.boxSum / n)
      // The sample leaving the window now.
      const out = (p + 1) % n
      output[0][i] = delay[0][out] * gain
      delay[0][p] = l
      if (channels > 1) {
        output[1][i] = delay[1][out] * gain
        delay[1][p] = r
      }
      this.pos = out
    }
  }
}

registerProcessor('player-limiter', Limiter)
