/**
 * Unzipping in a browser: read straight from the zip with Blob.slice and inflated by the browser,
 * so a 1 GB download is never held in memory whole. Stems are unzipped in the decoder's workers.
 */
import { type ZipEntry, type ZipSource, checkSupported, crc32, dataStart } from './zip'

/** A file that's still in its zip. */
export interface Zipped {
  zip: Blob
  entry: ZipEntry
}

export function blobSource(file: Blob): ZipSource {
  return { size: file.size, read: async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer()) }
}

/** One file out of a zip, checked against its CRC-32 (a damaged download is caught here). */
export async function unzip({ zip, entry }: Zipped): Promise<ArrayBuffer> {
  checkSupported(entry)
  const start = await dataStart(blobSource(zip), entry)
  const raw = zip.slice(start, start + entry.compressedSize).stream()
  const reader = (entry.method === 0 ? raw : raw.pipeThrough(new DecompressionStream('deflate-raw'))).getReader()
  const bytes = new Uint8Array(entry.size)
  let size = 0
  let crc = 0
  for (;;) {
    const { done, value } = await reader.read().catch((e: Error) => {
      throw new Error(`couldn't unzip it (${e.message})`)
    })
    if (done) break
    if (size + value.length <= bytes.length) bytes.set(value, size)
    size += value.length
    crc = crc32(value, crc)
  }
  if (size !== entry.size || crc !== entry.crc32 >>> 0) throw new Error('it is damaged in the zip (checksum mismatch)')
  return bytes.buffer
}
