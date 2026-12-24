/**
 * The rate conversion's inner loop as WebAssembly (compiled from resample.wat), which works on
 * several samples at a time: about ten times as fast as the same loop in JavaScript.
 */
const CODE =
  'AGFzbQEAAAABDQFgCX9/f39/f39/fwADAgEABQMBAAEHEAIGbWVtb3J5AgADcnVuAAAK7wEB7AECBH8CeyABIAJBAnRqIQwDQCABIAxJBEAgACEJIAMgCCAEbGohCiAKIARqIQv9DAAAAAAAAAAAAAAAAAAAAAAhDf0MAAAAAAAAAAAAAAAAAAAAACEOA0AgDSAJ/QACACAK/QACAP3mAf3kASENIA4gCf0AAhAgCv0AAhD95gH95AEhDiAJQSBqIQkgCkEgaiIKIAtJDQALIA0gDv3kASENIAEgDf0fACAN/R8BkiAN/R8CIA39HwOSkjgCACABQQRqIQEgACAGaiEAIAggB2ohCCAIIAVPBEAgCCAFayEIIABBBGohAAsMAQsLCw=='

/** All positions are bytes in `memory`; see resample.wat. */
type Run = (
  input: number,
  output: number,
  count: number,
  table: number,
  filterSize: number,
  phases: number,
  stepIn: number,
  stepPhase: number,
  phase: number,
) => void

export interface Kernel {
  memory: ArrayBuffer
  run: Run
}

/** A filter's length has to be a multiple of this many samples. */
export const KERNEL_TAPS = 8

let code: WebAssembly.Module | null | undefined

/** The loop, with at least `bytes` of memory, or null where it can't run (the caller then does it in JavaScript). */
export function resampleKernel(bytes: number): Kernel | null {
  try {
    if (code === undefined) {
      code = null
      code = new WebAssembly.Module(Uint8Array.from(atob(CODE), (c) => c.charCodeAt(0)))
    }
    if (!code) return null
    const { memory, run } = new WebAssembly.Instance(code).exports as { memory: WebAssembly.Memory; run: Run }
    const short = bytes - memory.buffer.byteLength
    if (short > 0) memory.grow(Math.ceil(short / 65536))
    return { memory: memory.buffer as ArrayBuffer, run }
  } catch {
    return null
  }
}
