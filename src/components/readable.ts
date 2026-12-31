// A section or a bus can be given any colour at all: what's written on it, and what's drawn in it on
// the app's dark background, stays readable. The app's own colours all are, and come out unchanged.

const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))

/** Both colours mixed: `share` of the first, the rest of the second. */
const mix = (a: number[], b: number[], share: number) => a.map((v, i) => v * share + b[i] * (1 - share))

/** How light a colour looks, from 0 to 1 (WCAG's relative luminance). */
function lightness(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Seen on the dark background from here on: just under the darkest of the app's own (purple). */
const DARKEST = 0.13
/** White text is hard to read above this: just over the lightest of the app's own (yellow). */
const LIGHTEST = 0.32

const WHITE = [255, 255, 255]

/** The colour ("#rrggbb") with as much white in it as it takes to be seen on the dark background. */
export function onDark(color: string): string {
  const rgb = channels(color)
  let white = 0
  while (lightness(mix(WHITE, rgb, white)) < DARKEST) white += 0.02
  return white ? `#${mix(WHITE, rgb, white).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}` : color
}

/** The colour of text on `color`: white, or black on a light one. `share`: how much of it there is, over near black. */
export const textOn = (color: string, share = 1): string => (lightness(mix(channels(color), [17, 17, 17], share)) > LIGHTEST ? '#0b0d10' : '#fff')
