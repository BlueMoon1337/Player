// Section times copied and pasted as text (src/library/sectionTimes.ts): between songs, and from lists people write.

import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.window = new EventTarget() as unknown as typeof window
const load = () => import('../src/library/sectionTimes')

const read = async (text: string) => (await load()).parseSectionsText(text).map((s) => `${s.start} ${s.name}`)

test('sections pasted in another song are called what they were', async () => {
  const { parseSectionsText, sectionsToText } = await load()
  const names = [
    'Intro',
    'Verse 1',
    '4 Bar Intro',
    '8 Bars',
    '2nd Verse',
    '16',
    'John 3:16 Reading',
    'Psalm 23:4',
    '3:4 Feel',
    'Ends in colon:',
    'Wait ... what',
    'Pre-Chorus',
    '🎸 Solo',
    '주님',
    'Chorus (Acoustic)',
  ]
  const sections = names.map((name, i) => ({ name, start: 61.5 * i }))
  assert.deepEqual(parseSectionsText(sectionsToText(sections)), sections)
  // A name on two lines (a marker's, from an audio file) is still one section's.
  assert.deepEqual(parseSectionsText(sectionsToText([{ name: 'Verse\n1', start: 2 }])), [{ name: 'Verse 1', start: 2 }])
})

test('lists written by hand, or copied from elsewhere, are read too', async () => {
  const lists: [string, string[]][] = [
    ['1 Intro 0:00\n2 Verse 1 0:12\n3 Chorus 0:45.5', ['0 Intro', '12 Verse 1', '45.5 Chorus']],
    ['0:45 - 1:10 Chorus\r\n1:10 - 1:30 Tag', ['45 Chorus', '70 Tag']],
    ['• [0:20] Verse 1\n• Verse 2 (0:40)', ['20 Verse 1', '40 Verse 2']],
    ['"Verse 1",0:12\n"Verse 2","00:42:500"', ['12 Verse 1', '42.5 Verse 2']],
    ['Intro\t00:00:000\t00:12:250\nVerse 1\t00:12:250\t00:42:500', ['0 Intro', '12.25 Verse 1']],
    ['00:12:250 - Verse 1\n00:42:500 00:50:000 Tag\n00:50:000 Outro 01:02:000', ['12.25 Verse 1', '42.5 Tag', '50 Outro']],
    ['12.5 Verse 1\nChorus 2 45s\nMy notes\n\n', ['12.5 Verse 1', '45 Chorus 2']],
  ]
  for (const [text, want] of lists) assert.deepEqual(await read(text), want, JSON.stringify(text))
})
