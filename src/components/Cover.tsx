import { coverFallback, songArtwork } from '../audio/synth'

/**
 * A song's cover in a list. It's read when it comes into view: a list of hundreds of songs would
 * otherwise read (and keep) every cover in the library as it opens.
 */
export function Cover({ src, title }: { src?: string; title: string }) {
  return <img loading="lazy" decoding="async" src={src || songArtwork(title)} alt="" draggable={false} onError={coverFallback(title)} />
}

/**
 * Keys for a list of songs, which can have the same song twice. A row keeps its key when others
 * come, go or move, so that it isn't made anew, cover and all.
 */
export function rowKeys(songs: { id: string }[]): string[] {
  const seen = new Map<string, number>()
  return songs.map(({ id }) => {
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    return `${id}-${n}`
  })
}
