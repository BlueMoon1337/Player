import { type AudioInput, type DecodeRequest, type DecodeResponse, PEAK_FRAMES, letGo } from './decoder.shared'
import type { WavMeta } from './wav'

export type { AudioInput }

export interface DecodedAudio {
  buffer: AudioBuffer
  meta: WavMeta | null
}

/** Stereo files whose channels were the same, kept as one channel; they're played on both sides. */
const foldedStereo = new WeakSet<AudioBuffer>()
export const isFoldedStereo = (buffer: AudioBuffer) => foldedStereo.has(buffer)

/** Each decoded stem's peaks, one for every PEAK_FRAMES frames; none for audio that came another way. */
const stemPeaks = new WeakMap<AudioBuffer, Float32Array>()
export const peaksOfStem = (buffer: AudioBuffer) => stemPeaks.get(buffer)

/**
 * Frees audio that's been let go, now (the desktop app allows it): a song's stems take gigabytes,
 * and the next song shouldn't be read while the last one's are still waiting to be collected.
 */
export function freeMemory() {
  ;(globalThis as { gc?: () => void }).gc?.()
}

/** Running out of memory, as opposed to a file that can't be read. */
export const isOutOfMemory = (e: unknown) => /allocation failed|out of memory|createBuffer\(/i.test((e as Error)?.message ?? '')

/** Frames copied per slice: ~2 MB per channel, a few tens of ms even on slow memory. */
const COPY_SLICE = 1 << 19

/** Lets the window draw and answer before going on. (setTimeout would wait for 4 ms each time.) */
const breathe = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(0)
  })

/**
 * AudioBuffers can only be filled on the main thread, and writing a long stem into fresh
 * memory takes most of a second, so copy in slices and let frames render in between.
 */
async function fillBuffer(buffer: AudioBuffer, channels: Float32Array[]) {
  const length = channels[0].length
  for (let off = 0; off < length; off += COPY_SLICE) {
    channels.forEach((c, i) => buffer.copyToChannel(c.subarray(off, off + COPY_SLICE), i, off))
    if (off + COPY_SLICE < length) await breathe()
  }
}

/** How many samples a buffer at `rate` needs to last `seconds` (a rounding error isn't another sample). */
const framesFor = (seconds: number, rate: number) => (Number.isFinite(seconds) ? Math.ceil(seconds * rate - 1e-3) : 0)

/**
 * The buffer with silence added so it lasts `seconds` (itself, when it does already). A looping
 * source goes round at the end of its own audio if that comes before the loop's end, so a stem
 * that stops short of the others would slip out of time with them in a repeated section.
 */
export async function padTo(ctx: BaseAudioContext, buffer: AudioBuffer, seconds: number): Promise<AudioBuffer> {
  const frames = framesFor(seconds, buffer.sampleRate)
  if (buffer.length >= frames) return buffer
  const padded = ctx.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate)
  await fillBuffer(
    padded,
    Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)),
  )
  if (foldedStereo.has(buffer)) foldedStereo.add(padded)
  const peaks = stemPeaks.get(buffer)
  if (peaks) stemPeaks.set(padded, peaks)
  return padded
}

/**
 * Several decoders, one per spare CPU core (up to four), so a song's stems decode side by side:
 * a MultiTracks song can have twenty stems of a minute's decoding work between them.
 */
export const DECODERS = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))

interface PooledWorker {
  worker: Worker
  /** The decodes it has been given and not finished, by their ids. */
  jobs: Set<number>
}
const pool: PooledWorker[] = []
let nextId = 1
/** What hears each decode's messages, until its last. */
const pending = new Map<number, (r: DecodeResponse) => void>()

function startWorker(): PooledWorker {
  const worker = new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module' })
  const entry: PooledWorker = { worker, jobs: new Set() }
  const finish = (r: DecodeResponse) => {
    const hear = pending.get(r.id)
    if (r.kind !== 'start' && r.kind !== 'piece') {
      entry.jobs.delete(r.id)
      pending.delete(r.id)
    }
    hear?.(r)
  }
  worker.onmessage = ({ data }: MessageEvent<DecodeResponse>) => finish(data)
  // It couldn't start, or broke down: what it was given fails, rather than being waited for for
  // ever, and the next file gets a new decoder.
  worker.onerror = () => {
    worker.terminate()
    if (pool.includes(entry)) pool.splice(pool.indexOf(entry), 1)
    for (const id of [...entry.jobs]) finish({ id, kind: 'error', message: 'Player’s audio reader stopped (restart Player if it happens again)' })
  }
  pool.push(entry)
  return entry
}

/** Gives a decode to the least busy decoder (starting new ones until the pool is full). */
function getWorker(id: number): Worker {
  let pick = pool.find((w) => w.jobs.size === 0)
  if (!pick && pool.length < DECODERS) pick = startWorker()
  pick ??= pool.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a))
  pick.jobs.add(id)
  return pick.worker
}

/**
 * Decodes an audio file at the context's sample rate. The worker reads and decodes WAVs (with
 * markers/tempo metadata) and converts them to that rate with a high-quality filter, so large
 * stems never block the UI; anything else falls back to the browser decoder, which converts
 * them itself. Takes ownership of an ArrayBuffer input. `seconds`: how long the song is, for a
 * stem that ends before it (see padTo).
 */
export async function decodeAudio(ctx: BaseAudioContext, input: AudioInput, seconds = 0): Promise<DecodedAudio> {
  const id = nextId++
  const res = await new Promise<DecodedAudio | Extract<DecodeResponse, { kind: 'fallback' }>>((resolve, reject) => {
    let buffer: AudioBuffer | null = null
    let peaks = new Float32Array(0)
    pending.set(id, (r) => {
      if (r.kind === 'start') {
        try {
          buffer = ctx.createBuffer(r.channels, Math.max(r.frames, framesFor(seconds, r.sampleRate)), r.sampleRate)
          peaks = new Float32Array(Math.ceil(r.frames / PEAK_FRAMES))
          if (r.folded) foldedStereo.add(buffer)
          stemPeaks.set(buffer, peaks)
        } catch (e) {
          // Not enough memory for it: the pieces on their way are let go as they come.
          reject(e)
        }
      } else if (r.kind === 'piece') {
        r.channels.forEach((c, i) => {
          buffer?.copyToChannel(c, i, r.at)
          letGo(c.buffer)
        })
        if (buffer) peaks.set(r.peaks, r.at / PEAK_FRAMES)
      } else if (r.kind === 'done') resolve({ buffer: buffer!, meta: r.meta })
      else if (r.kind === 'error') reject(new Error(r.message))
      else resolve(r)
    })
    getWorker(id).postMessage({ id, input, sampleRate: ctx.sampleRate } satisfies DecodeRequest, input instanceof ArrayBuffer ? [input] : [])
  })
  if ('buffer' in res) return res
  let buffer: AudioBuffer
  try {
    buffer = await ctx.decodeAudioData(res.data)
  } catch {
    throw new Error(res.encoding ? `unsupported WAV encoding (${res.encoding})` : 'not a format this app can decode')
  }
  return { buffer: await padTo(ctx, buffer, seconds), meta: res.meta }
}
