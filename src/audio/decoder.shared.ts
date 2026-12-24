// What the decoder's two halves (decoder.ts in the window, decoder.worker.ts) say to each other.
import type { Zipped } from '../import/unzip'
import type { WavMeta } from './wav'

/** Raw file bytes, or for the worker to read itself: a File/Blob, one in a zip, or a URL (e.g. a library stem). */
export type AudioInput = ArrayBuffer | Blob | Zipped | string

export interface DecodeRequest {
  id: number
  input: AudioInput
  /** The rate to deliver the samples at (the audio context's): converted in the worker if the file's differs. */
  sampleRate: number
}

/** A WAV comes as 'start', its samples in pieces, then 'done'; or anything else as 'fallback'. */
export type DecodeResponse =
  | { id: number; kind: 'start'; sampleRate: number; channels: number; frames: number; folded: boolean }
  | { id: number; kind: 'piece'; at: number; channels: Float32Array[]; peaks: Float32Array }
  | { id: number; kind: 'done'; meta: WavMeta }
  | { id: number; kind: 'fallback'; data: ArrayBuffer; meta: WavMeta | null; encoding: string | null }
  | { id: number; kind: 'error'; message: string }

/** Frames to each peak that comes with a stem's samples: its waveform, without going through them again. */
export const PEAK_FRAMES = 256

/** A port with nobody at its other end. */
const nowhere = (() => {
  const { port1, port2 } = new MessageChannel()
  port2.close()
  return port1
})()

/**
 * Frees an array's memory now, rather than when it's next collected: audio is big, and what's
 * been copied or decoded shouldn't stay beside the copy. It's handed over to nobody. (Its own
 * `transfer` leaves the memory of one that came from a file or a worker taken until then.)
 */
export const letGo = (data: ArrayBufferLike) => nowhere.postMessage(0, [data as ArrayBuffer])
