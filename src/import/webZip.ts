/** Zips in the web version: what's in a dropped one. Its audio is unzipped when it's to be decoded (unzip.ts). */
import type { StemSource } from '../audio/importer'
import { type AbletonSong, parseAbleton } from './ableton'
import { type SongName, isJunk, parseSongName, pickFiles } from './multitracks'
import { PAD_FILE, keyFromFileName, padNameFromFiles } from './pads'
import { type Zipped, blobSource, unzip } from './unzip'
import { baseName, listZip } from './zip'

export interface WebZipSong {
  name: SongName
  sources: StemSource[]
  artwork?: string
  ableton: AbletonSong | null
  failed: { name: string; reason: string }[]
}

export async function readZipSong(file: File): Promise<WebZipSong> {
  const entries = await listZip(blobSource(file))
  const byName = new Map(entries.map((e) => [e.name, e]))
  const zipped = (name: string): Zipped => ({ zip: file, entry: byName.get(name)! })
  const picked = pickFiles(entries.map((e) => e.name))
  if (!picked.stems.length) throw new Error('there are no audio files in the zip')
  const failed: WebZipSong['failed'] = []
  const sources: StemSource[] = picked.stems.map((n) => ({ name: baseName(n), input: zipped(n) }))
  let artwork: string | undefined
  if (picked.artwork) {
    try {
      artwork = URL.createObjectURL(new Blob([await unzip(zipped(picked.artwork))]))
    } catch {
      /* no cover, then */
    }
  }
  let ableton: AbletonSong | null = null
  if (picked.ableton) {
    try {
      const raw = new Blob([await unzip(zipped(picked.ableton))])
      const head = new Uint8Array(await raw.slice(0, 2).arrayBuffer())
      const xmlBlob = head[0] === 0x1f && head[1] === 0x8b ? await new Response(raw.stream().pipeThrough(new DecompressionStream('gzip'))).blob() : raw
      const xml = await xmlBlob.text()
      ableton = xml.includes('<Ableton') ? parseAbleton(xml, parseSongName(file.name).bpm) : null
    } catch {
      ableton = null
    }
  }
  return { name: parseSongName(file.name), sources, artwork, ableton, failed }
}

export interface WebPadFile {
  key: string | null
  name: string
  /** Unzipped when the pad first plays it. */
  input: Zipped
}

/** A pad zip in the web version: its WAVs, each with the key its name gives. */
export async function readZipPad(file: File): Promise<{ name: string; files: WebPadFile[] }> {
  const entries = (await listZip(blobSource(file))).filter((e) => PAD_FILE.test(e.name) && !isJunk(e.name))
  if (!entries.length) throw new Error('there are no WAV files in the zip')
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const name = file.name.replace(/\.zip$/i, '').replace(/[\s_-]+/g, ' ').trim() || padNameFromFiles(entries.map((e) => e.name))
  return {
    name,
    files: entries.map((e) => ({ key: keyFromFileName(e.name), name: baseName(e.name), input: { zip: file, entry: e } })),
  }
}
