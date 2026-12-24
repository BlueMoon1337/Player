/// <reference lib="webworker" />
import { unzip } from '../import/unzip'
import { type DecodeRequest, type DecodeResponse, PEAK_FRAMES, letGo } from './decoder.shared'
import { RateConverter } from './resample'
import { type WavFile, WavError, readWav } from './wav'

// Reading and decoding happen here so even very large stems never stall the UI (assembling a
// 100 MB file into one buffer alone takes ~0.4 s). Formats other than WAV need the browser's
// decoder, which only exists on the main thread, so those bytes are handed back.

const post = (res: DecodeResponse, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(res, transfer)

async function bytesOf(input: DecodeRequest['input']): Promise<ArrayBuffer> {
  if (input instanceof ArrayBuffer) return input
  if (input instanceof Blob) return input.arrayBuffer()
  if (typeof input !== 'string') return unzip(input)
  const res = await fetch(input)
  // The desktop app says why it couldn't read a file (fileStream.ts); a 404 is a missing file.
  if (!res.ok) throw new Error((await res.text().catch(() => '')).slice(0, 300) || (res.status === 404 ? 'file is missing from the library folder' : `HTTP ${res.status}`))
  return res.arrayBuffer()
}

/** The converter for the last rate met: a song's stems nearly always share one. */
let converter: RateConverter | null = null

/**
 * Samples handed over at a time, for each channel (1 MB). A long stem goes over in pieces, each
 * let go once it's in place, so it's never in memory twice; and the window draws in between.
 */
const PIECE = 1 << 18

/** The loudest of every PEAK_FRAMES frames (going by every fourth), averaged over the channels. */
function peaksOf(channels: Float32Array[]): Float32Array {
  const peaks = new Float32Array(Math.ceil(channels[0].length / PEAK_FRAMES))
  for (const samples of channels) {
    for (let p = 0; p < peaks.length; p++) {
      let max = 0
      for (let i = p * PEAK_FRAMES, end = Math.min(samples.length, i + PEAK_FRAMES); i < end; i += 4) max = Math.max(max, Math.abs(samples[i]))
      peaks[p] += max / channels.length
    }
  }
  return peaks
}

/** Hands over a WAV's samples at the device's rate, so playback never converts them on the fly (which sounds gritty). */
function send(id: number, wav: WavFile, read: NonNullable<WavFile['read']>, sampleRate: number) {
  if (!wav.frames) throw new WavError('no audio frames')
  // A mono part in a stereo file is kept once: half the memory, played at the same level.
  const folded = wav.dualMono()
  const channels = folded ? 1 : wav.channels
  if (sampleRate !== wav.sampleRate && (converter?.from !== wav.sampleRate || converter.to !== sampleRate)) converter = new RateConverter(wav.sampleRate, sampleRate)
  const convert = sampleRate === wav.sampleRate ? null : converter
  const frames = convert ? Math.max(1, convert.length(wav.frames)) : wav.frames
  post({ id, kind: 'start', sampleRate, channels, frames, folded })
  for (let at = 0; at < frames; at += PIECE) {
    const piece = Array.from({ length: channels }, (_, channel) => {
      const samples = new Float32Array(Math.min(PIECE, frames - at))
      if (convert) convert.convert(read, wav.frames, channel, samples, at)
      else read(samples, channel, at)
      return samples
    })
    post(
      { id, kind: 'piece', at, channels: piece, peaks: peaksOf(piece) },
      piece.map((c) => c.buffer),
    )
  }
  post({ id, kind: 'done', meta: wav.meta })
}

self.onmessage = async (e: MessageEvent<DecodeRequest>) => {
  const { id, input, sampleRate } = e.data
  try {
    const data = await bytesOf(input)
    const wav = readWav(data)
    if (wav?.read) {
      send(id, wav, wav.read, sampleRate || wav.sampleRate)
      letGo(data)
    } else {
      post({ id, kind: 'fallback', data, meta: wav?.meta ?? null, encoding: wav?.encoding ?? null }, [data])
    }
  } catch (err) {
    post({ id, kind: 'error', message: (err as Error).message })
  }
}
