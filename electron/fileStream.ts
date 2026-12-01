// Serving the library's files (stems, covers, pads, cues) to the window, from disk.
//
// A file can be listed and sized but not readable yet: in iCloud Drive with Optimize Mac Storage
// (Documents ▸ Player Library, when Documents is in iCloud), one not opened for a while is kept
// in the cloud and only comes back when read. A read meanwhile can fail with a passing error
// (EDEADLK, EAGAIN…). Streamed straight away, that broke the transfer halfway: the window saw
// "Failed to fetch" for a stem and a broken picture for a cover. So the first part is read before
// answering, and a read that fails in passing is tried again for up to a minute (asking iCloud for
// the file meanwhile), and only then reported, with the reason.

import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'

/** Errors that can pass: a file on its way down from iCloud, a busy disk. */
const PASSING = new Set(['EDEADLK', 'EAGAIN', 'EINTR', 'ETIMEDOUT', 'EBUSY', 'EWOULDBLOCK'])
/** How long a read keeps trying through passing errors. */
const PATIENCE_MS = 60_000
/** Each read's size: big chunks keep the main process's per-chunk work (and UI stutter) low. */
const CHUNK = 4 << 20

const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? ''
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Asks iCloud to bring a file down (macOS; nothing elsewhere, or if it can't). */
function askICloud(file: string) {
  if (process.platform !== 'darwin') return
  try {
    spawn('/usr/bin/brctl', ['download', file], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  } catch {
    /* not there */
  }
}

/** Reads into `buf` at `position`, trying again through passing errors. Resolves to the bytes read. */
export async function readPatiently(fh: fsp.FileHandle, buf: Buffer, position: number, file: string, patience = PATIENCE_MS): Promise<number> {
  const until = Date.now() + patience
  let delay = 200
  let asked = false
  for (;;) {
    try {
      let got = 0
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, position + got)
        if (!bytesRead) break
        got += bytesRead
      }
      return got
    } catch (e) {
      if (!PASSING.has(code(e)) || Date.now() > until) throw e
      if (!asked) {
        asked = true
        askICloud(file)
      }
      await wait(delay)
      delay = Math.min(2000, delay * 2)
    }
  }
}

/** Why a file can't be read, in words for the window. */
export function unreadable(e: unknown): string {
  const c = code(e)
  if (c === 'ENOENT') return 'file is missing from the library folder'
  if (PASSING.has(c)) {
    return `couldn't read it (${c}): if the library is in iCloud Drive, the file may not be downloaded; in Finder, right-click the Player Library folder ▸ Keep Downloaded`
  }
  if (c === 'EACCES' || c === 'EPERM') return `Player isn't allowed to read it (${c})`
  return `couldn't read it (${c || (e as Error)?.message || 'unknown error'})`
}

/**
 * A response streaming `file`, its first part already read: 404 when it's missing, 503 with the
 * reason when it can't be read; a read failing later ends the transfer with that reason.
 */
export async function fileResponse(file: string, headers: Record<string, string>, patience = PATIENCE_MS): Promise<Response> {
  let fh: fsp.FileHandle
  try {
    fh = await fsp.open(file, 'r')
  } catch (e) {
    return new Response(unreadable(e), { status: code(e) === 'ENOENT' ? 404 : 503, headers: { 'Content-Type': 'text/plain' } })
  }
  let size: number
  let first: Buffer
  try {
    size = (await fh.stat()).size
    first = Buffer.alloc(Math.min(size, CHUNK))
    first = first.subarray(0, await readPatiently(fh, first, 0, file, patience))
  } catch (e) {
    await fh.close().catch(() => {})
    return new Response(unreadable(e), { status: 503, headers: { 'Content-Type': 'text/plain' } })
  }
  let position = first.length
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    void fh.close().catch(() => {})
  }
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (first.length) controller.enqueue(new Uint8Array(first.buffer, first.byteOffset, first.length))
        if (position >= size) {
          close()
          controller.close()
        }
      },
      async pull(controller) {
        try {
          const buf = Buffer.alloc(Math.min(CHUNK, size - position))
          const n = await readPatiently(fh, buf, position, file, patience)
          position += n
          if (n) controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, n))
          if (!n || position >= size) {
            close()
            controller.close()
          }
        } catch (e) {
          close()
          controller.error(new Error(unreadable(e)))
        }
      },
      cancel: close,
    },
    { highWaterMark: 1 },
  )
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(size) } })
}
