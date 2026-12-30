// The library folder (electron/library.ts) as someone may have left it: an odd file never hides the rest.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { Library } from '../electron/library'

let root: string
beforeEach(() => void (root = fs.mkdtempSync(path.join(os.tmpdir(), 'player-library-'))))
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
}

test('an imported pad with something missing is still there, and so are the others', async () => {
  const c = [{ key: 'C', file: 'Warm - C.wav' }]
  write('Pads/pad-warm/pad.json', { version: 1, id: 'pad-warm', name: 'Warm', files: c })
  write('Pads/pad-odd/pad.json', { version: 1, id: 'pad-odd', files: [null, { key: 5, file: 'Odd.wav' }, { key: 'D' }] })
  // Not pads: another folder's record, one without files, and one half written.
  write('Pads/pad-copy/pad.json', { version: 1, id: 'pad-warm', name: 'Warm', files: c })
  write('Pads/pad-empty/pad.json', { version: 1, id: 'pad-empty', name: 'Empty', files: [] })
  write('Pads/pad-half/pad.json', '{"version": 1, "id": "pad-ha')
  assert.deepEqual(await new Library(root).listPads(), [
    { version: 1, id: 'pad-odd', name: 'Pad', files: [{ key: null, file: 'Odd.wav' }] },
    { version: 1, id: 'pad-warm', name: 'Warm', files: c },
  ])
})
