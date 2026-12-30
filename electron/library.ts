import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { LibraryData, LibraryState, PadRecord, SetlistRecord, SongEnd, SongRecord } from '../src/platform/types'
import { type Section, isSectionColor } from '../src/audio/types'
import { mapLimit } from '../src/mapLimit'
import { readPatiently } from './fileStream'

const SONG_ENDS: SongEnd[] = ['cue', 'stay', 'link', 'overlap', 'crossfade']

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** Song folders read at the same time. In iCloud, each may have to come down first. */
const AT_ONCE = 8

export function assertId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Invalid song id')
}

/** A bare file name: no separators, no traversal. */
export function assertFileName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || name !== path.basename(name) || name === '.' || name === '..') {
    throw new Error('Invalid file name')
  }
}

export function newSongId() {
  return `song-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

export function newPadId() {
  return `pad-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

/** A file name that's safe on every OS and not yet used in this song folder (case-insensitively). */
export function uniqueFileName(name: string, used: Set<string>): string {
  const ext = path.extname(name)
  let file = safeFileName(name)
  for (let n = 2; used.has(file.toLowerCase()); n++) file = `${safeFileName(path.basename(name, ext))} ${n}${ext}`
  used.add(file.toLowerCase())
  return file
}

export function safeFileName(name: string): string {
  const cleaned = path
    .basename(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
  // Cutting it to length can leave half an emoji at the start, which can't go in a URL.
  return cleaned.slice(-120).replace(/^\p{Cs}/u, '') || 'stem'
}

async function writeJsonAtomic(file: string, data: unknown) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2))
    await fs.rename(tmp, file)
  } catch (e) {
    // A disk that's full or gone: no half-written copy left beside the file.
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

/** A section's fade-out length, if it's a sensible one (seconds). */
function fadeSeconds(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 600 ? Math.round(v * 100) / 100 : null
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/**
 * A song.json as read, with what's missing or malformed put right (a hand-edited file, or one
 * written by something else), so one odd song can't stop the library opening. Null when it
 * isn't a song record at all, or has no length.
 */
function repairSong(raw: unknown, folder: string): SongRecord | null {
  const r = raw as Record<string, unknown> | null
  if (!r || r.version !== 1 || r.id !== folder || !Array.isArray(r.stems)) return null
  if (!finite(r.duration) || r.duration <= 0) return null
  const sig = Array.isArray(r.timeSig) && r.timeSig.length === 2 && r.timeSig.every((n) => finite(n) && n > 0 && n <= 64) ? (r.timeSig as [number, number]) : null
  const sections = Array.isArray(r.sections)
    ? (r.sections as Record<string, unknown>[]).filter(
        (x): x is Section & Record<string, unknown> => !!x && typeof x.id === 'string' && typeof x.name === 'string' && finite(x.start) && (x.start as number) >= 0,
      )
    : []
  return {
    ...(r as unknown as SongRecord),
    title: text(r.title)?.trim() || folder,
    key: text(r.key) || 'C',
    bpm: finite(r.bpm) && r.bpm > 0 && r.bpm < 1000 ? r.bpm : 120,
    timeSig: sig ?? [4, 4],
    clickOffset: finite(r.clickOffset) ? r.clickOffset : 0,
    artist: text(r.artist),
    album: text(r.album),
    added: finite(r.added) ? r.added : undefined,
    artwork: text(r.artwork),
    clickStem: text(r.clickStem) ?? null,
    pad: text(r.pad),
    sections: sections.length ? sections.sort((a, b) => a.start - b.start) : [{ id: `sec-${folder}`, name: 'Song', start: 0 }],
    stems: (r.stems as Record<string, unknown>[]).filter(
      (s): s is { id: string; name: string; file: string } => !!s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.file === 'string',
    ),
  }
}

/** A pad.json as read, put right the same way, so one odd pad can't hide the others. */
function repairPad(raw: unknown, folder: string): PadRecord | null {
  const r = raw as Record<string, unknown> | null
  if (!r || r.version !== 1 || r.id !== folder || !Array.isArray(r.files)) return null
  const files = (r.files as Record<string, unknown>[])
    .filter((f) => typeof f?.file === 'string')
    .map((f) => ({ key: text(f.key) ?? null, file: f.file as string }))
  return files.length ? { version: 1, id: folder, name: text(r.name)?.trim() || 'Pad', files } : null
}

/** Reads library.json (version 1 had a single setlist), keeping only well-formed entries. */
function parseLibraryFile(raw: unknown): LibraryState | null {
  const lib = raw as Record<string, unknown> | null
  if (!lib || typeof lib !== 'object') return null
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)) : [])
  if (lib.version === 1) {
    const songs = ids(lib.setlist)
    return { setlists: [{ id: 'setlist-1', name: 'Setlist', songs }], currentSetlist: 'setlist-1', hiddenDemos: [] }
  }
  if (lib.version !== 2 || !Array.isArray(lib.setlists)) return null
  const setlists: SetlistRecord[] = lib.setlists
    .filter((s: Record<string, unknown>) => s && typeof s.id === 'string' && ID_RE.test(s.id) && typeof s.name === 'string')
    .map((s: Record<string, unknown>) => {
      const ends: NonNullable<SetlistRecord['ends']> = {}
      for (const [k, v] of Object.entries((s.ends as Record<string, Record<string, unknown>>) ?? {})) {
        if (!ID_RE.test(k) || !v || typeof v !== 'object') continue
        const e: { end?: SongEnd; pad?: boolean } = {}
        if (SONG_ENDS.includes(v.end as SongEnd) && v.end !== 'cue') e.end = v.end as SongEnd
        if (v.pad === true) e.pad = true
        if (e.end || e.pad) ends[k] = e
      }
      // Section edits made in this setlist, per song: kept only if well formed.
      const sections: NonNullable<SetlistRecord['sections']> = {}
      for (const [k, v] of Object.entries((s.sections as Record<string, unknown>) ?? {})) {
        if (!ID_RE.test(k) || !Array.isArray(v) || !v.length) continue
        const list = v.filter(
          (x): x is Section =>
            !!x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.start === 'number' && Number.isFinite(x.start),
        )
        if (list.length === v.length) {
          sections[k] = list.map((x) => ({
            id: x.id.slice(0, 64),
            name: x.name.slice(0, 64),
            start: Math.max(0, x.start),
            // Cut from this setlist's arrangement: its music is left out.
            ...((x as { skip?: unknown }).skip === true ? { skip: true } : {}),
            // Fade Out: the song fades out over this many seconds, ending with this section.
            ...(fadeSeconds((x as { fadeOut?: unknown }).fadeOut) ? { fadeOut: fadeSeconds((x as { fadeOut?: unknown }).fadeOut)! } : {}),
            // A colour chosen for it in this setlist.
            ...(isSectionColor((x as { color?: unknown }).color) ? { color: (x as { color: string }).color.toLowerCase() } : {}),
          }))
        }
      }
      return { id: s.id as string, name: (s.name as string).slice(0, 80), songs: ids(s.songs), ends, sections }
    })
  const current = typeof lib.currentSetlist === 'string' && setlists.some((s) => s.id === lib.currentSetlist) ? lib.currentSetlist : null
  const editedDemos = (Array.isArray(lib.editedDemos) ? (lib.editedDemos as ({ id?: unknown } | null)[]) : [])
    .map((d) => (typeof d?.id === 'string' && ID_RE.test(d.id) ? repairSong(d, d.id) : null))
    .filter((d): d is SongRecord => !!d)
  return { setlists, currentSetlist: current, hiddenDemos: ids(lib.hiddenDemos), ...(editedDemos.length ? { editedDemos } : {}) }
}

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  )

/**
 * The on-disk song library:
 *   <root>/library.json          setlists, the current one, hidden and edited demo songs
 *   <root>/Songs/<id>/song.json  song settings, sections and stem list
 *   <root>/Songs/<id>/*.wav      the stems (copied in on import)
 *   <root>/.Trash/<id>/          songs deleted this session, so Undo can bring them back;
 *                                they go to the system trash the next time Player starts
 */
export class Library {
  constructor(readonly root: string) {}

  private get songsDir() {
    return path.join(this.root, 'Songs')
  }

  get trashDir() {
    return path.join(this.root, '.Trash')
  }

  songDir(id: string) {
    assertId(id)
    return path.join(this.songsDir, id)
  }

  private get padsDir() {
    return path.join(this.root, 'Pads')
  }

  /**
   * Before anything is written: the folder is still there. If it's gone (its drive unplugged, or
   * moved), making it again would start a second, empty library where the real one was.
   */
  async reach() {
    if (!(await exists(this.songsDir))) throw new Error('the library folder can’t be reached')
  }

  /** <root>/Pads/<id>/: an imported pad's WAVs and its pad.json. */
  padDir(id: string) {
    assertId(id)
    return path.join(this.padsDir, id)
  }

  /** Absolute path of a pad's WAV, guaranteed to be inside the pad's folder. */
  padPath(id: string, file: string) {
    assertFileName(file)
    return path.join(this.padDir(id), file)
  }

  async listPads(): Promise<PadRecord[]> {
    const pads: PadRecord[] = []
    let entries: import('node:fs').Dirent[] = []
    try {
      entries = await fs.readdir(this.padsDir, { withFileTypes: true })
    } catch {
      return pads
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_RE.test(entry.name)) continue
      try {
        const pad = repairPad(JSON.parse(await fs.readFile(path.join(this.padsDir, entry.name, 'pad.json'), 'utf8')), entry.name)
        if (pad) pads.push(pad)
      } catch {
        // An unfinished import: skip it.
      }
    }
    return pads.sort((a, b) => a.name.localeCompare(b.name))
  }

  async savePad(rec: PadRecord) {
    for (const f of rec.files) assertFileName(f.file)
    await writeJsonAtomic(path.join(this.padDir(rec.id), 'pad.json'), rec)
  }

  /** Absolute path of a stem, guaranteed to be inside the song's folder. */
  stemPath(id: string, file: string) {
    assertFileName(file)
    return path.join(this.songDir(id), file)
  }

  /** The ids of the songs there are folders for. */
  private async songFolders(): Promise<string[]> {
    const entries = await fs.readdir(this.songsDir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory() && ID_RE.test(e.name)).map((e) => e.name)
  }

  async load(): Promise<LibraryData> {
    let folders: string[]
    try {
      await fs.mkdir(this.songsDir, { recursive: true })
      folders = await this.songFolders()
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException
      throw new Error(
        process.platform === 'darwin' && (code === 'EPERM' || code === 'EACCES')
          ? 'macOS isn’t letting Player use its folder. Allow Player in System Settings ▸ Privacy & Security ▸ Files and Folders'
          : `its folder (${this.root}) can’t be reached`,
      )
    }
    /** Songs whose song.json is there (in some form) but couldn't be read: in iCloud, say. */
    const unreadable: string[] = []
    const read = await mapLimit(folders, AT_ONCE, async (id) => {
      try {
        const rec = repairSong(JSON.parse(await fs.readFile(path.join(this.songsDir, id, 'song.json'), 'utf8')), id)
        if (!rec) unreadable.push(id)
        return rec
      } catch {
        // Unfinished import or hand-edited file: skip rather than refuse to start.
        if (await this.hasSongJson(id)) unreadable.push(id)
        else await this.setAsideUnfinished(id)
        return null
      }
    })
    const songs = read.filter((rec): rec is SongRecord => !!rec)
    // The setlists. None on the first run; a file that can't be read (in iCloud and not coming
    // down, or saved by a newer Player) is reported, and the setlists aren't saved over it.
    let state: LibraryState | null = null
    let stateError: string | undefined
    let setAside = false
    const file = path.join(this.root, 'library.json')
    try {
      const text = await this.readText(file)
      if (text !== null) {
        let raw: { version?: unknown } | null = null
        try {
          raw = JSON.parse(text)
        } catch {
          /* not JSON: below */
        }
        if (typeof raw?.version === 'number' && raw.version > 2) stateError = 'It was saved by a newer version of Player'
        else if (!(state = parseLibraryFile(raw)) && text.trim()) {
          // Not setlists (edited by hand?): kept aside, as the next save replaces it.
          await fs.copyFile(file, `${file}.unreadable`).catch(() => {})
          setAside = true
        }
      }
    } catch (e) {
      stateError = (e as Error).message
    }
    return {
      root: this.root,
      songs,
      state,
      ...(stateError ? { stateError } : {}),
      ...(setAside ? { stateSetAside: true } : {}),
      ...(unreadable.length ? { unreadable } : {}),
    }
  }

  /** A file's text, read patiently (iCloud may still be bringing it down); null if there's none. */
  private async readText(file: string): Promise<string | null> {
    let fh: Awaited<ReturnType<typeof fs.open>>
    try {
      fh = await fs.open(file, 'r')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
    try {
      const buf = Buffer.alloc((await fh.stat()).size)
      return buf.subarray(0, await readPatiently(fh, buf, 0, file)).toString('utf8')
    } finally {
      await fh.close()
    }
  }

  async saveSong(rec: SongRecord) {
    assertId(rec?.id)
    if (rec.version !== 1 || !Array.isArray(rec.stems)) throw new Error('Invalid song record')
    for (const s of rec.stems) assertFileName(s.file)
    if (rec.artwork !== undefined) assertFileName(rec.artwork)
    await this.reach()
    if (!(await exists(this.songDir(rec.id)))) throw new Error('its folder is gone')
    await writeJsonAtomic(path.join(this.songDir(rec.id), 'song.json'), rec)
  }

  async removeFiles(id: string, files: string[]) {
    for (const f of files) await fs.rm(this.stemPath(id, f), { force: true })
  }

  async saveState(state: LibraryState) {
    const clean = parseLibraryFile({ version: 2, ...state })
    if (!clean) throw new Error('Invalid library state')
    await this.reach()
    await writeJsonAtomic(path.join(this.root, 'library.json'), { version: 2, ...clean })
  }

  private get sectionTimesFile() {
    return path.join(this.root, 'Section Times.json')
  }

  /**
   * Section Times.json (the renderer checks each entry); null if there's none yet. A file that
   * can't be read (in iCloud and not coming down) is an error, not an empty list, so that the
   * next save doesn't replace it.
   */
  async loadSectionTimes(): Promise<unknown> {
    const file = this.sectionTimesFile
    const text = await this.readText(file)
    if (text === null) return null
    let data: { version?: unknown; entries?: unknown } | null = null
    try {
      data = JSON.parse(text)
    } catch {
      /* not JSON: below */
    }
    // Saved by a newer Player: left as it is rather than replaced with what this one understands.
    if (typeof data?.version === 'number' && data.version > 1) throw new Error('It was saved by a newer version of Player')
    if (data?.version !== 1 || !Array.isArray(data.entries)) {
      // Not section times (edited by hand?): kept aside, as the next save replaces it.
      if (text.trim()) await fs.copyFile(file, `${file}.unreadable`).catch(() => {})
      return null
    }
    return data
  }

  async saveSectionTimes(data: unknown) {
    const d = data as { version?: unknown; entries?: unknown } | null
    if (!d || d.version !== 1 || !Array.isArray(d.entries)) throw new Error('Invalid section times')
    const json = JSON.stringify({ version: 1, entries: d.entries })
    if (json.length > 20_000_000) throw new Error('Too many section times to save')
    await this.reach()
    await writeJsonAtomic(this.sectionTimesFile, { version: 1, entries: d.entries })
  }

  /**
   * A song folder an import never finished (Player quit or crashed part-way through): stems copied
   * in, but no song.json. It's invisible in the library, so it's moved to the library's trash, to
   * go to the system trash next launch, like a deleted song. Only when there's no song.json in any
   * form (an iCloud placeholder, ".song.json.icloud", is one) and nothing in it changed for a day.
   */
  private async hasSongJson(id: string) {
    const names = await fs.readdir(this.songDir(id)).catch(() => [] as string[])
    return names.some((n) => n.toLowerCase().includes('song.json'))
  }

  private async setAsideUnfinished(id: string) {
    try {
      const dir = this.songDir(id)
      if (await this.hasSongJson(id)) return
      if (Date.now() - (await fs.stat(dir)).mtimeMs < 24 * 3600 * 1000) return
      await this.deleteSong(id)
    } catch {
      /* left as it is */
    }
  }

  /** Deletes a song so that it can still be restored until the next launch. */
  async deleteSong(id: string) {
    const dir = this.songDir(id)
    if (!(await exists(dir))) {
      // Its folder is gone already (removed in the Finder, say): there's nothing to move. Unless
      // it's the whole library that is.
      return this.reach()
    }
    const dest = path.join(this.trashDir, id)
    await fs.mkdir(this.trashDir, { recursive: true })
    await fs.rm(dest, { recursive: true, force: true })
    await fs.rename(dir, dest)
  }

  /** Each song folder's size: everything in it, stems and cover. */
  async sizes(): Promise<Record<string, number>> {
    const out: Record<string, number> = {}
    await mapLimit(await this.songFolders().catch(() => []), AT_ONCE, async (id) => {
      let total = 0
      for (const f of await fs.readdir(this.songDir(id), { withFileTypes: true, recursive: true }).catch(() => [])) {
        if (f.isFile()) total += (await fs.stat(path.join(f.parentPath, f.name)).catch(() => null))?.size ?? 0
      }
      out[id] = total
    })
    return out
  }

  /** Brings back a song deleted this session (Undo). */
  async restoreSong(id: string): Promise<SongRecord> {
    const dir = this.songDir(id)
    // One that's back already stays as it is (several restored at once, and one of them failed).
    if (!(await exists(dir))) {
      const from = path.join(this.trashDir, id)
      await this.reach()
      if (!(await exists(from))) throw new Error('its files are gone')
      await fs.rename(from, dir)
    }
    return JSON.parse(await fs.readFile(path.join(this.songDir(id), 'song.json'), 'utf8'))
  }

  /** Song folders deleted in an earlier session, ready to be emptied out. */
  async trashedSongs(): Promise<string[]> {
    try {
      return (await fs.readdir(this.trashDir)).map((n) => path.join(this.trashDir, n))
    } catch {
      return []
    }
  }
}
