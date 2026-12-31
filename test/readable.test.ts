// A section or a bus in any colour, black and white too: its name can be read, and what's drawn in
// it can be seen (src/components/readable.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUSES, busColor } from '../src/audio/routing'
import { SECTION_PALETTE, SECTION_TYPES, sectionColor } from '../src/audio/types'
import { onDark, textOn } from '../src/components/readable'

const rgb = (color: string) => [1, 3, 5].map((i) => parseInt(color.length === 4 ? color[(i + 1) / 2].repeat(2) : color.slice(i, i + 2), 16))
const lightness = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** How well one colour reads on the other: 1 not at all, 21 black on white. */
const contrast = (a: number[], b: number[]) => {
  const [dark, light] = [lightness(a), lightness(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}
/** The song map's badge: 72 % of the colour over near black. */
const badge = (color: string) => rgb(color).map((v) => v * 0.72 + 17 * 0.28)

const ours = [...SECTION_PALETTE.map((p) => p.color), ...SECTION_TYPES.map((t) => sectionColor(t.name)), ...BUSES.map((b) => busColor(b.id, {}))]
const chosen = ['#000000', '#ffffff', '#ffff00', '#0000ff', '#00ff00', '#ff0000', '#00ffff', '#ffc0cb', '#101010', '#1a0033', '#222244', '#808080', '#c0c0c0', '#003300', '#fffbe6']

test("the app's own colors stay just as they are", () => {
  for (const c of ours) {
    assert.equal(onDark(c), c)
    assert.equal(textOn(c), '#fff', c)
    assert.equal(textOn(c, 0.72), '#fff', c)
  }
})

test('any other color can be read and seen', () => {
  for (const c of [...ours, ...chosen]) {
    const shown = onDark(c)
    // The timeline's background, the mixer's bus names, and the black name of the section that's playing.
    for (const [dark, least] of [['#0b0d11', 3.2], ['#1c1c1e', 2.8], ['#0b0d10', 3.2]] as const) {
      assert.ok(contrast(rgb(shown), rgb(dark)) >= least, `${c} is shown as ${shown}: ${contrast(rgb(shown), rgb(dark)).toFixed(1)} on ${dark}`)
    }
    assert.ok(contrast(rgb(textOn(c)), rgb(c)) >= 2.8, `text on ${c}`)
    assert.ok(contrast(rgb(textOn(shown, 0.72)), badge(shown)) >= 2.8, `the badge of ${c}`)
  }
  // It stays the color it is, only lighter.
  assert.match(onDark('#0000ff'), /^#(..)\1ff$/)
  assert.equal(onDark('#ffff00'), '#ffff00')
})
