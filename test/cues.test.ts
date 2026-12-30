// What's said for a section (src/audio/cues.ts), which recording says it (src/audio/guideCues.ts),
// and the computer's voice for the rest (electron/cues.ts), with a stand-in for espeak-ng.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { cleanPhrase, renderCues } from '../electron/cues'
import { cuePhrase } from '../src/audio/cues'
import { cueKey } from '../src/audio/guideCues'

test("a section's name is said without what's around it", () => {
  for (const [name, said] of [
    ['Verse 1', 'Verse 1'],
    ['- Vamp', 'Vamp'],
    ['-Vamp', 'Vamp'],
    ['— Chorus —', 'Chorus'],
    ['*** Bridge ***', 'Bridge'],
    ['[Verse 2]', 'Verse 2'],
    ['(Tag)', 'Tag'],
    ['Verse 1:', 'Verse 1'],
    ['“Holy”', 'Holy'],
    ['Chorus x2', 'Chorus'],
    ['Chorus (2x)', 'Chorus'],
    ['Verse 1 × 4', 'Verse 1'],
    // What's part of the name stays.
    ['Pre-Chorus 2', 'Pre-Chorus 2'],
    ['Verse 1 / Chorus', 'Verse 1 / Chorus'],
    ['Max2', 'Max2'],
    ['2x', '2x'],
    ['#1', '#1'],
    ['후렴', '후렴'],
    ['ท่อนฮุก', 'ท่อนฮุก'],
    // Nothing to say.
    ['***', null],
    ['—', null],
    ['  ', null],
    ['Count In', null],
    ['- Count-In -', null],
  ] as const) assert.equal(cuePhrase(name, 'en-female'), said, name)
})

test('in another language, the word and its own number', () => {
  for (const [name, es, fr] of [
    ['Verse 1', 'Verso 1', 'Couplet 1'],
    ['- Verse 1', 'Verso 1', 'Couplet 1'],
    ['Verse2', 'Verso 2', 'Couplet 2'],
    ['Verse 1 x2', 'Verso 1', 'Couplet 1'],
    ['Verse 1 (x2)', 'Verso 1', 'Couplet 1'],
    ['Verse 3 (Acoustic)', 'Verso 3', 'Couplet 3'],
    ['Chorus (2x)', 'Coro', 'Refrain'],
    ['Pre-Chorus 2', 'Pre Coro 2', 'Pré-refrain 2'],
    ['Instrumental 2', 'Instrumental 2', 'Instrumental 2'],
    ['Turn Around 2', 'Vuelta 2', 'Transition 2'],
    ['Outro', 'Final', 'Fin'],
    ['Selah', 'Selah', 'Selah'],
  ]) {
    assert.equal(cuePhrase(name, 'es'), es, name)
    assert.equal(cuePhrase(name, 'fr'), fr, name)
  }
})

test('every recording is found by its name, however that is written', () => {
  const { phrases } = JSON.parse(fs.readFileSync('public/guide-cues/index.json', 'utf8')) as { phrases: Record<string, Record<string, string>> }
  for (const [lang, table] of Object.entries(phrases)) for (const k of Object.keys(table)) assert.equal(cueKey(k), k, `${lang}: ${k}`)
  assert.equal(cueKey('Pre-Chorus #2'), 'pre chorus 2')
  // (As a Mac's file names have it: the letter and its accent apart.)
  assert.equal(cueKey('Refrão 1'.normalize('NFD')), cueKey('Refrão 1'))
})

test('a phrase for the voice is never an option to it', () => {
  assert.equal(cleanPhrase('--version'), 'version')
  assert.equal(cleanPhrase(' - Vamp\n2 '), 'Vamp 2')
  assert.equal(cleanPhrase('-'), null)
  assert.equal(cleanPhrase(7), null)
})

test('one name the voice fails on leaves the others spoken', { skip: process.platform !== 'linux' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-cues-'))
  const PATH = process.env.PATH
  try {
    // espeak-ng -v <voice> -w <file> <text>: writes the text down, slowly, and can't say "Bad".
    const log = path.join(dir, 'log')
    fs.writeFileSync(
      path.join(dir, 'espeak-ng'),
      `#!/bin/sh\necho "$5" >> '${log}'\nsleep 0.05\ncase "$5" in Bad*) echo "no such word" >&2; exit 1;; esac\nprintf '%060d' 0 > "$4"\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${dir}:${PATH}`
    const said = () => fs.readFileSync(log, 'utf8').trim().split('\n')
    const root = path.join(dir, 'cues')
    const long = `Selah ${'and again '.repeat(9)}`
    // Asked for twice at once (the song is edited while they're made): each is made once.
    const [a, b] = await Promise.all([renderCues(root, 'fr', ['Vamp', 'Bad', 'Selah', long]), renderCues(root, 'fr', ['Vamp', 'Selah'])])
    assert.deepEqual(Object.keys(a.files), ['Vamp', 'Selah', long])
    assert.equal(a.problem, 'no such word')
    assert.deepEqual(b, { files: { Vamp: a.files.Vamp, Selah: a.files.Selah }, problem: null })
    assert.deepEqual(fs.readdirSync(path.join(root, 'fr')).sort(), Object.values(a.files).sort())
    assert.deepEqual(said().sort(), ['Bad', 'Selah', long.slice(0, 60).trim(), 'Vamp'].sort())
    // No voice at all: it isn't asked for every name.
    const none = await renderCues(root, 'es', ['Bad 1', 'Bad 2', 'Bad 3', 'Bad 4'])
    assert.deepEqual(none, { files: {}, problem: 'no such word' })
    assert.equal(said().filter((x) => /^Bad \d/.test(x)).length, 2)
  } finally {
    process.env.PATH = PATH
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
