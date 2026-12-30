/**
 * Spoken section cues, as Playback gives them: the section's name a bar before it starts, and with
 * Count Into Each Section, the rest of that bar counted ("Chorus, two, three, four"). The words are
 * spoken by the desktop app (electron/cues.ts); this lays them out in time for a song.
 */
import type { CueLanguage } from '../settings'
import { cuts, fadeOut } from './arrangement'
import { countInBeats, meterMap } from './grid'
import type { Song } from './types'

type Lang = Exclude<CueLanguage, 'off'>

/** Section words in each language, by the section's kind; the number (Verse 2) is kept. */
const SECTION_WORDS: Record<'es' | 'pt' | 'fr', [RegExp, string][]> = {
  es: [
    [/^pre[\s-]*chorus/i, 'Pre Coro'],
    [/^post[\s-]*chorus/i, 'Post Coro'],
    [/^(chorus|refrain)/i, 'Coro'],
    [/^verse/i, 'Verso'],
    [/^bridge/i, 'Puente'],
    [/^(outro|ending|end)\b/i, 'Final'],
    [/^turn/i, 'Vuelta'],
    [/^interlude/i, 'Interludio'],
    [/^inst/i, 'Instrumental'],
  ],
  pt: [
    [/^pre[\s-]*chorus/i, 'Pré-Refrão'],
    [/^post[\s-]*chorus/i, 'Pós-Refrão'],
    [/^(chorus|refrain)/i, 'Refrão'],
    [/^verse/i, 'Verso'],
    [/^bridge/i, 'Ponte'],
    [/^(outro|ending|end)\b/i, 'Final'],
    [/^turn/i, 'Virada'],
    [/^interlude/i, 'Interlúdio'],
    [/^inst/i, 'Instrumental'],
  ],
  fr: [
    [/^pre[\s-]*chorus/i, 'Pré-refrain'],
    [/^post[\s-]*chorus/i, 'Post-refrain'],
    [/^(chorus|refrain)/i, 'Refrain'],
    [/^verse/i, 'Couplet'],
    [/^bridge/i, 'Pont'],
    [/^(outro|ending|end)\b/i, 'Fin'],
    [/^turn/i, 'Transition'],
    [/^interlude/i, 'Interlude'],
    [/^inst/i, 'Instrumental'],
  ],
}

const NUMBERS: Record<'en' | 'es' | 'pt' | 'fr', string[]> = {
  en: ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'],
  es: ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce'],
  pt: ['um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze'],
  fr: ['un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze'],
}

const base = (lang: Lang) => (lang === 'en-female' || lang === 'en-male' ? 'en' : lang)

/** What a name may have around it that isn't said: "- Vamp", "* Chorus *", "Verse 1:". */
const TRIMMINGS = /^[\s\p{Pd}\p{Pi}\p{Pf}_.,:;!?¡¿*•·…~=|/\\"']+|[\s\p{Pd}\p{Pi}\p{Pf}_.,:;!?¡¿*•·…~=|/\\"']+$/gu
/** All of it in brackets: "[Chorus]". */
const IN_BRACKETS = /^[([{<](.*)[)\]}>]$/s
/** How many times it's played: "Chorus x2", "Bridge (3x)". */
const TIMES = /[\s([]+(?:[x×]\s*\d+|\d+\s*[x×])[)\]]*$/i

/** The words of a section's name: a dash before one would be taken for an option by the computer's voice. */
function words(name: string): string {
  let n = name.normalize('NFC')
  for (;;) {
    const before = n
    n = n.replace(TRIMMINGS, '')
    n = (IN_BRACKETS.exec(n)?.[1] ?? n).replace(TIMES, '')
    if (n === before) return n
  }
}

/** What's said for a section; null for a count-in, which needs no cue, and for a name without words. */
export function cuePhrase(name: string, lang: Lang): string | null {
  const n = words(name)
  if (!n || /^count/i.test(n)) return null
  const b = base(lang)
  if (b === 'en') return n
  const found = SECTION_WORDS[b].find(([re]) => re.test(n))
  if (!found) return n
  const [re, word] = found
  // The number that goes with the word ("Verse 1 (Acoustic)"), else the one at the end.
  const num = (/^\p{L}*[^\p{L}\d]*(\d+)/u.exec(n.replace(re, '')) ?? /(\d+)$/.exec(n))?.[1]
  return num ? `${word} ${num}` : word
}

/** The words counting the rest of a bar after the cue: "two", "three", "four" in 4/4. */
export function countWords(lang: Lang, beatsPerBar: number): string[] {
  return NUMBERS[base(lang)].slice(1, Math.min(beatsPerBar, 12))
}

/** Every phrase a song's cues need. */
export function songCuePhrases(song: Song, lang: Lang, countIn: boolean): string[] {
  const out = new Set<string>()
  for (const s of song.sections) {
    if (s.skip) continue
    const p = cuePhrase(s.name, lang)
    if (p) out.add(p)
  }
  if (countIn) countWords(lang, Math.max(...meterMap(song).map((m) => m.timeSig[0]))).forEach((w) => out.add(w))
  return [...out]
}

/**
 * A recording made ready to place on a beat: the silence a voice leaves before and after the word
 * cut away (so the word starts on the beat, not a little after it), a few milliseconds of fade at
 * each end, and the level evened out, so every word, recorded or spoken by the computer, is as
 * loud as the next.
 */
export function prepareCue(ctx: BaseAudioContext, sample: AudioBuffer): AudioBuffer {
  const sr = sample.sampleRate
  const src = sample.getChannelData(0)
  let peak = 0
  for (const v of src) peak = Math.max(peak, Math.abs(v))
  if (!peak) return sample
  const floor = peak * 0.01 // 40 dB under the peak
  let a = 0
  while (a < src.length && Math.abs(src[a]) < floor) a++
  let b = src.length - 1
  while (b > a && Math.abs(src[b]) < floor) b--
  a = Math.max(0, a - Math.round(0.004 * sr))
  b = Math.min(src.length, b + Math.round(0.06 * sr))
  const y = src.slice(a, b)
  const fadeIn = Math.min(y.length, Math.round(0.003 * sr))
  const fadeOut = Math.min(y.length, Math.round(0.03 * sr))
  for (let i = 0; i < fadeIn; i++) y[i] *= i / fadeIn
  for (let i = 0; i < fadeOut; i++) y[y.length - 1 - i] *= i / fadeOut
  // The voiced part's level to -20 dBFS, never peaking above -1 dBFS.
  let sum = 0
  let n = 0
  for (const v of y) {
    if (Math.abs(v) > peak * 0.1) {
      sum += v * v
      n++
    }
  }
  const rms = n ? Math.sqrt(sum / n) : peak
  const gain = Math.min(0.1 / rms, 0.891 / peak)
  for (let i = 0; i < y.length; i++) y[i] *= gain
  const out = ctx.createBuffer(1, Math.max(1, y.length), sr)
  out.copyToChannel(y, 0)
  return out
}

/** Mixes a (possibly differently sampled) recording into `data` at `at` seconds. */
function place(data: Float32Array, sr: number, at: number, sample: AudioBuffer) {
  const src = sample.getChannelData(0)
  const ratio = sample.sampleRate / sr
  const start = Math.round(at * sr)
  const len = Math.floor(src.length / ratio)
  for (let i = Math.max(0, -start); i < len && start + i < data.length; i++) {
    const x = i * ratio
    const j = Math.floor(x)
    const f = x - j
    data[start + i] += src[j] * (1 - f) + (src[j + 1] ?? 0) * f
  }
}

/**
 * The cue track for a song: each section's cue a bar before it (a section within the first bar
 * gets none), and with `countIn` the rest of that bar counted on the beats (a beat the section's
 * name is still being said on is skipped).
 */
export function renderCues(
  ctx: BaseAudioContext,
  song: Song,
  lang: Lang,
  countIn: boolean,
  samples: Map<string, AudioBuffer>,
): AudioBuffer | null {
  const first = samples.values().next().value as AudioBuffer | undefined
  if (!first) return null
  const sr = first.sampleRate
  const buf = ctx.createBuffer(1, Math.max(1, Math.ceil(song.duration * sr)), sr)
  const data = buf.getChannelData(0)
  // A section's Fade Out ends the song there: the section after it isn't announced, as its cue would
  // be said over the fade for a section that never comes. (Later ones keep theirs, for playing on
  // from past the fade, which then doesn't apply.)
  const faded = fadeOut(song)
  const afterFade = faded ? song.sections.findIndex((x, i) => i > faded.index && !x.skip) : -1
  for (const [i, s] of song.sections.entries()) {
    // A cut section isn't heard, so it isn't announced.
    if (s.skip || i === afterFade) continue
    const phrase = cuePhrase(s.name, lang)
    const sample = phrase ? samples.get(phrase) : undefined
    // No voice for its name (no recording, and no computer voice): no cue, and no count without it.
    if (!phrase || !sample) continue
    // Heard before it is the music before it, or after a cut, the music before the cut: the count
    // goes in that music's last bar, on its own beats (placed in the song's own time, which plays).
    const cut = i > 0 && song.sections[i - 1].skip ? cuts(song).find((c) => Math.abs(c.end - s.start) < 1e-3) : undefined
    const beats = countInBeats(song, cut ? cut.start : s.start)
    // Within the first bar there's no bar before to count in.
    if (!beats.length || beats[0].time < -0.01) continue
    const at = Math.max(0, beats[0].time)
    place(data, sr, at, sample)
    // When what's said ends: a count word whose beat comes before then isn't said, as a person
    // calling it would let "Verse one" run into the bar and count on from "three".
    // (The last tenth of a second of a recording is the word dying away: a count may start over it.)
    let busyUntil = at + sample.duration - 0.1
    if (!countIn) continue
    const words = countWords(lang, beats.length)
    beats.slice(1).forEach((b, k) => {
      const c = words[k] && samples.get(words[k])
      if (!c || b.time < busyUntil) return
      place(data, sr, b.time, c)
      busyUntil = b.time + c.duration - 0.1
    })
  }
  return buf
}
