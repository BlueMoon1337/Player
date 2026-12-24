/** What the meters read: the same few samples' worth of memory at every look, some 1,000 times a second. */
let samples = new Float32Array(512)

/** The loudest sample (0..1+) of the last moment's sound. */
export function peakOf(a: AnalyserNode): number {
  if (samples.length !== a.fftSize) samples = new Float32Array(a.fftSize)
  a.getFloatTimeDomainData(samples)
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const s = Math.abs(samples[i])
    if (s > peak) peak = s
  }
  return peak
}
