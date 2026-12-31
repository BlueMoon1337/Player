// The keys of the shortcuts (src/components/press.ts), on keyboards for any language, and times as
// they're typed (src/library/timeText.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shortcutKey } from '../src/components/press'
import { parseStart } from '../src/library/timeText'

test('shortcuts work on a keyboard for another language', () => {
  const press = (key: string, code: string, shiftKey = false) => shortcutKey({ key, code, shiftKey })
  // English, and its Shift.
  assert.equal(press('2', 'Digit2'), '2')
  assert.equal(press('2', 'Numpad2'), '2')
  assert.equal(press('L', 'KeyL', true), 'l')
  assert.equal(press('!', 'Digit1', true), '!')
  // French: numbers with Shift, and letters in other places go by what's on them.
  assert.equal(press('é', 'Digit2'), '2')
  assert.equal(press('2', 'Digit2', true), '2')
  assert.equal(press('z', 'KeyW'), 'z')
  // German: Z and Y are the other way round.
  assert.equal(press('z', 'KeyY'), 'z')
  // Russian, Greek, Korean: letters by their place.
  assert.equal(press('а', 'KeyF'), 'f')
  assert.equal(press('Λ', 'KeyL', true), 'l')
  assert.equal(press('ㄹ', 'KeyF'), 'f')
  // Everything else is what it is.
  for (const [key, code] of [['ArrowLeft', 'ArrowLeft'], [' ', 'Space'], ['Escape', 'Escape'], ['Dead', 'Digit6'], [',', 'Comma']]) assert.equal(press(key, code), key)
})

test("a section's start can be typed with a comma", () => {
  for (const [text, seconds] of [['4:18:462', 258.462], ['4:18.5', 258.5], ['4:18,5', 258.5], ['258,462', 258.462], ['9', 9], ['0:09', 9], ['0:75', null], ['1,2,3', null], [',5', null], ['4:18,', null], ['soon', null]] as const)
    assert.equal(parseStart(text), seconds, text)
})
