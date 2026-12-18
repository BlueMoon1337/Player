/**
 * The system colour picker, for a colour of one's own (a bus's or a section name's Custom…).
 */

import { alertDialog, promptDialog } from './Ask'

/** "#2563EB", as a colour's hex code is shown in the colour menus. */
export const hexText = (c: string) => c.toUpperCase()

/** A typed hex code as a colour: "#2563eb", "2563EB", "#26e" → "#2563eb"; null if it isn't one. */
export function parseHex(text: string): string | null {
  const t = text.trim().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/i.test(t)) return `#${t.toLowerCase()}`
  if (/^[0-9a-f]{3}$/i.test(t)) return `#${[...t.toLowerCase()].map((x) => x + x).join('')}`
  return null
}

/**
 * Asks for a colour as a hex code ("#2563EB"), starting from `initial`: the colour, or null if
 * cancelled. One that isn't a hex code is said so, and asked again.
 */
export async function askHex(what: string, initial: string): Promise<string | null> {
  let text = hexText(initial)
  for (;;) {
    const typed = await promptDialog({
      title: `Hex Code for ${what}`,
      message: 'Six hex digits, as in #2563EB (the # can be left out).',
      defaultValue: text,
      placeholder: '#2563EB',
      confirmLabel: 'Set Color',
    })
    if (typed === null) return null
    const c = parseHex(typed)
    if (c) return c
    await alertDialog({ title: 'Not a Hex Code', message: `“${typed.trim()}” isn’t a colour’s hex code. Type six digits from 0–9 and A–F, as in #2563EB.` })
    text = typed
  }
}

/** The swatch beside "Custom…": every colour. */
export const CUSTOM_SWATCH = 'conic-gradient(#dc2626, #ca8a04, #16a34a, #0891b2, #2563eb, #7c3aed, #db2777, #dc2626)'

// Where the pointer last went down: the colour picker opens there (by the menu it was chosen from).
let lastX = 0
let lastY = 0
if (typeof window !== 'undefined')
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastX = e.clientX
      lastY = e.clientY
    },
    true,
  )

/** The hidden colour input the picker belongs to: one, kept, so none pile up. */
let input: HTMLInputElement | null = null
/** Who the picker is choosing for now. */
let onPicked: ((color: string) => void) | null = null

/**
 * The system's colour picker (a colour square and hue bar, with an eyedropper and RGB / hex), for
 * any colour: `onPick` follows it as it changes, so the mixer shows the colour while it's chosen.
 * The page keeps the keyboard: the hidden input gives up focus once the picker is open, so a
 * picker closed with Escape doesn't leave Space and the other shortcuts going to it.
 */
export function pickColor(initial: string, onPick: (color: string) => void) {
  if (!input) {
    input = document.createElement('input')
    input.type = 'color'
    input.tabIndex = -1
    input.setAttribute('aria-hidden', 'true')
    Object.assign(input.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' })
    input.addEventListener('input', () => onPicked?.(input!.value.toLowerCase()))
    input.addEventListener('change', () => onPicked?.(input!.value.toLowerCase()))
    document.body.append(input)
  }
  onPicked = onPick
  input.value = initial
  // By the menu it was chosen from.
  input.style.left = `${Math.max(0, Math.min(lastX, innerWidth - 20))}px`
  input.style.top = `${Math.max(0, Math.min(lastY, innerHeight - 20))}px`
  // Focused for the picker to open by it; then the page has the keyboard back (the picker stays).
  input.focus()
  try {
    input.showPicker()
  } catch {
    input.click()
  }
  input.blur()
}

