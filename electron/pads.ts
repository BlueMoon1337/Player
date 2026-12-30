/**
 * Imports pads into <library>/Pads/<id>/: each zip becomes one pad (its WAVs, wherever they sit in
 * it), as does each folder, and loose WAVs chosen together become one pad. The key each WAV plays
 * comes from its name.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { isJunk } from '../src/import/multitracks'
import { PAD_FILE, keyFromFileName, padNameFromFiles } from '../src/import/pads'
import type { PadRecord } from '../src/platform/types'
import { openZip } from './importer'
import { type Library, newPadId, uniqueFileName } from './library'

type Failed = { name: string; reason: string }

async function newPad(lib: Library, name: string) {
  const id = newPadId()
  await lib.reach()
  await fs.mkdir(lib.padDir(id), { recursive: true })
  return { version: 1, id, name: name.slice(0, 80), files: [] } as PadRecord
}

/** Saves a pad that got at least one WAV; otherwise removes its folder and says why. */
async function finish(lib: Library, pad: PadRecord, source: string, failed: Failed[]): Promise<PadRecord | null> {
  if (pad.files.length) {
    await lib.savePad(pad)
    return pad
  }
  await fs.rm(lib.padDir(pad.id), { recursive: true, force: true })
  if (!failed.some((f) => f.name === source)) failed.push({ name: source, reason: 'no WAV files in it' })
  return null
}

async function importPadZip(lib: Library, zipPath: string, failed: Failed[]): Promise<PadRecord | null> {
  const source = path.basename(zipPath)
  const zip = await openZip(zipPath)
  try {
    const wavs = zip.entries.filter((e) => PAD_FILE.test(e.name) && !isJunk(e.name)).sort((a, b) => a.name.localeCompare(b.name))
    const zipName = source.replace(/\.zip$/i, '').replace(/[\s_-]+/g, ' ').trim()
    const pad = await newPad(lib, zipName || padNameFromFiles(wavs.map((e) => e.name)))
    const got = await zip.extractAll(wavs, lib.padDir(pad.id))
    pad.files = got.files.map(({ name, file }) => ({ key: keyFromFileName(name), file }))
    failed.push(...got.failed.map(({ name, reason }) => ({ name: `${source}: ${name}`, reason })))
    return finish(lib, pad, source, failed)
  } finally {
    await zip.close()
  }
}

async function importPadFiles(lib: Library, files: string[], failed: Failed[], name = padNameFromFiles(files)): Promise<PadRecord | null> {
  const pad = await newPad(lib, name)
  const used = new Set<string>(['pad.json'])
  for (const src of files) {
    const wav = path.basename(src)
    const file = uniqueFileName(wav, used)
    try {
      await fs.copyFile(src, lib.padPath(pad.id, file))
      pad.files.push({ key: keyFromFileName(wav), file })
    } catch {
      failed.push({ name: wav, reason: 'could not copy file' })
    }
  }
  return finish(lib, pad, pad.name, failed)
}

/**
 * The pads in a folder (an unzipped pad, or a collection of them): its WAVs are one. If it has none
 * itself, those in each folder in it are, wherever they sit in that.
 */
async function padsIn(dir: string): Promise<{ name: string; files: string[] }[]> {
  const wavs = async (from: string, recursive: boolean) =>
    (await fs.readdir(from, { recursive }))
      .filter((n) => PAD_FILE.test(n) && !isJunk(n.split(path.sep).join('/')))
      .sort()
      .map((n) => path.join(from, n))
  const name = path.basename(dir)
  const own = await wavs(dir, false)
  if (own.length) return [{ name, files: own }]
  const pads: { name: string; files: string[] }[] = []
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    if (!d.isDirectory() || isJunk(d.name)) continue
    const files = await wavs(path.join(dir, d.name), true)
    if (files.length) pads.push({ name: d.name, files })
  }
  // One folder in it with WAVs ("WAV"): the pad is what the one chosen is called.
  return pads.length > 1 ? pads.sort((a, b) => a.name.localeCompare(b.name)) : [{ name, files: pads[0]?.files ?? [] }]
}

export async function importPads(lib: Library, paths: string[]) {
  const pads: PadRecord[] = []
  const failed: Failed[] = []
  const loose: string[] = []
  for (const p of paths) {
    const stat = await fs.stat(p).catch(() => null)
    if (!stat) {
      failed.push({ name: path.basename(p), reason: 'file not found' })
    } else if (stat.isDirectory()) {
      try {
        for (const { name, files } of await padsIn(p)) {
          const pad = await importPadFiles(lib, files, failed, name)
          if (pad) pads.push(pad)
        }
      } catch (e) {
        failed.push({ name: path.basename(p), reason: (e as Error).message })
      }
    } else if (/\.zip$/i.test(p)) {
      try {
        const pad = await importPadZip(lib, p, failed)
        if (pad) pads.push(pad)
      } catch (e) {
        failed.push({ name: path.basename(p), reason: (e as Error).message })
      }
    } else if (PAD_FILE.test(p)) {
      loose.push(p)
    } else {
      failed.push({ name: path.basename(p), reason: 'not a zip or WAV file' })
    }
  }
  if (loose.length) {
    const pad = await importPadFiles(lib, loose, failed)
    if (pad) pads.push(pad)
  }
  return { pads, failed }
}
