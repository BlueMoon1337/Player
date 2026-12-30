/**
 * Player's own recorded guide cues: the usual section names ("Verse 2", "Pre Chorus") and the
 * count words, in English, Spanish and Portuguese (French has none), in a natural voice (Kokoro, an open neural voice;
 * made by scripts/guide-cues/render.py into public/guide-cues/). They play in place of the
 * computer's voice wherever there's a recording; other section names are still spoken by the
 * computer (electron/cues.ts). The web version, which has no computer voice, uses these alone.
 */
import type { CueLanguage } from '../settings'

interface Index {
  version: number
  /** By language: the phrase (see cueKey) → its file in guide-cues/<language>/. */
  phrases: Partial<Record<Exclude<CueLanguage, 'off'>, Record<string, string>>>
}

/** A phrase as the index keeps it: its words alone, in lower case ("Pre-Chorus #2" is "pre chorus 2"). */
export const cueKey = (phrase: string) => phrase.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

let index: Promise<Index | null> | null = null

/** The index of recorded cues (read once; null if it can't be). */
export function guideCues(): Promise<Index | null> {
  index ??= fetch(new URL('guide-cues/index.json', document.baseURI))
    .then((r) => (r.ok ? (r.json() as Promise<Index>) : null))
    .catch(() => null)
  return index
}

/** Where the recording of a phrase is, or null when there isn't one. */
export function guideCueUrl(idx: Index | null, lang: Exclude<CueLanguage, 'off'>, phrase: string): string | null {
  const file = idx?.phrases[lang]?.[cueKey(phrase)]
  return typeof file === 'string' ? new URL(`guide-cues/${lang}/${file}`, document.baseURI).toString() : null
}
