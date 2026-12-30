/** Tracks' names, from the files they came in: "Way Maker_Bass.wav", with "Way Maker_Drums.wav" beside it, is "Bass". */

/** A track's name is no longer than this (one file on its own can have a sentence for a name). */
const LONGEST = 60

/** Until 1.4.35, a track was given only this many letters of its name: "Background V", "Electric Gui". */
const CUT = 12

const withoutExtension = (fileName: string) => fileName.replace(/\.[^.]+$/, '')

/**
 * What every file name starts with (the song's name, "Way Maker_"), up to the last separator in it:
 * "Bass", "Bells" and "Brass" share no word, so nothing is taken off ("ass", "ells").
 */
export function commonPrefix(names: string[]): string {
  if (names.length < 2) return ''
  let p = names[0]
  for (const n of names) while (!n.startsWith(p)) p = p.slice(0, -1)
  const cut = Math.max(...[' ', '_', '-', '.'].map((c) => p.lastIndexOf(c)))
  return cut < 0 ? '' : p.slice(0, cut + 1)
}

function nameFrom(base: string, prefix: string): string {
  const trimmed = base.slice(prefix.length).replace(/^[\s_\-.]+/, '')
  // "Keys 1" and "Keys 2" stay as they are, not "1" and "2".
  return trimmed && !/^\d+$/.test(trimmed) ? trimmed : base
}

/** A song's tracks' names, from the names of all its files. `prefix`: what those start with. */
export function trackNames(fileNames: string[]): { names: string[]; prefix: string } {
  const bases = fileNames.map(withoutExtension)
  const prefix = commonPrefix(bases)
  // (By whole characters, so an emoji isn't cut in half.)
  return { names: bases.map((b) => [...nameFrom(b, prefix)].slice(0, LONGEST).join('')), prefix }
}

/** What a file's name can't have is an underscore in the library's copy of it (electron/library.ts). */
const asFile = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')

/**
 * A library song's tracks, with the names that were cut to their first letters put right from the
 * files, which kept them: "Background V" is "Background Vocals 2", and goes to the vocals' bus.
 */
export function wholeNames<T extends { name: string; file: string }>(tracks: T[]): T[] {
  if (!tracks.some((t) => t.name.length === CUT)) return tracks
  const { names } = trackNames(tracks.map((t) => t.file))
  return tracks.map((t, i) => {
    const whole = names[i]
    return t.name.length === CUT && whole.length > CUT && whole.startsWith(asFile(t.name)) ? { ...t, name: t.name + whole.slice(CUT) } : t
  })
}
