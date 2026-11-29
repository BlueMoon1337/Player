// The phrases Player records for its guide cues, in each Guide Cue Language: the usual section
// names (through cuePhrase, as Player will ask for them) and the count words. Prints JSON for
// render.py:  npx esbuild scripts/guide-cues/phrases.ts --bundle --platform=node | node > phrases.json
import { countWords, cuePhrase } from '../../src/audio/cues'
const n = (name: string, k: number) => [name, ...Array.from({ length: k }, (_, i) => `${name} ${i + 1}`)]
// Section names as MultiTracks, Playback and worship teams write them.
export const NAMES = [
  'Intro', ...n('Verse', 6), ...n('Pre Chorus', 4), ...n('Chorus', 6), ...n('Post Chorus', 2), ...n('Bridge', 4),
  ...n('Interlude', 3), ...n('Instrumental', 3), ...n('Turnaround', 3), ...n('Tag', 3), ...n('Vamp', 3), ...n('Refrain', 3),
  ...n('Solo', 2), ...n('Breakdown', 2), ...n('Build', 2), 'Outro', 'Ending', 'End', 'Hook', 'Rap', 'Exhortation', 'Spontaneous',
  'Reprise', 'Acapella', 'Drum Break', 'Drums', 'Down Chorus', 'Big Chorus', 'Last Chorus', 'Final Chorus', 'Key Change',
  'Free Worship', 'Prayer', 'Coda', 'Channel', 'Riff', 'Groove', 'Swell', 'Hold', 'Response', 'Worship', 'Altar Call', 'Ad Lib',
]
// French isn't recorded: Kokoro's French voice wasn't clear enough (its count words weren't
// understood when checked), so French cues stay with the computer's voice.
const LANGS = ['en-female', 'en-male', 'es', 'pt'] as const
// Names said as they are in every language (the others, in Spanish and Portuguese, are recorded
// only when Player translates them: an English name read by a Spanish voice comes out garbled).
const SHARED = new Set(['Intro', 'Instrumental', 'Solo', 'Coda'])
// Section names, and the count words ("one" too, for a count's first beat), which are said briskly.
const out: Record<string, { names: string[]; counts: string[] }> = {}
for (const lang of LANGS) {
  const names = new Set<string>()
  for (const name of NAMES) {
    const p = cuePhrase(name, lang)
    const own = lang.startsWith('en') || p !== name || SHARED.has(name.replace(/ \d+$/, ''))
    if (p && own) names.add(p)
  }
  const counts = [{ 'en-female': 'one', 'en-male': 'one', es: 'uno', pt: 'um', fr: 'un' }[lang], ...countWords(lang, 13)]
  out[lang] = { names: [...names], counts }
}
console.log(JSON.stringify(out))
