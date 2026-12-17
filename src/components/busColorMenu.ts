import { BUS_PALETTE, DEFAULT_BUS_COLORS, type BusId, busColor } from '../audio/routing'
import { getSettings, setSetting } from '../settings'
import type { MenuItem } from './Ask'

/**
 * A bus's colour: its own (Automatic) or one of the palette's. The tracks on that bus share it,
 * in every song: the band over them in the mixer and the line on their fader caps.
 */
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

/**
 * The system's colour picker (a colour wheel or grid, with an eyedropper and hex), for any colour:
 * `onPick` follows it as it changes, so the mixer shows the colour while it's being chosen.
 */
export function pickColor(initial: string, onPick: (color: string) => void) {
  const input = document.createElement('input')
  input.type = 'color'
  input.value = initial
  input.tabIndex = -1
  input.setAttribute('aria-hidden', 'true')
  Object.assign(input.style, {
    position: 'fixed',
    left: `${Math.max(0, Math.min(lastX, innerWidth - 20))}px`,
    top: `${Math.max(0, Math.min(lastY, innerHeight - 20))}px`,
    width: '1px',
    height: '1px',
    opacity: '0',
    pointerEvents: 'none',
  })
  let done = false
  const finish = () => {
    if (done) return
    done = true
    // After the picker has closed (removing it while it's open would close it at once).
    setTimeout(() => input.remove(), 0)
  }
  input.addEventListener('input', () => onPick(input.value.toLowerCase()))
  input.addEventListener('change', () => {
    onPick(input.value.toLowerCase())
    finish()
  })
  input.addEventListener('blur', finish)
  document.body.append(input)
  input.focus()
  if ('showPicker' in input) {
    try {
      input.showPicker()
      return
    } catch {
      /* falls through to click() */
    }
  }
  input.click()
}

export function busColorItems(id: BusId): MenuItem[] {
  const colors = getSettings().busColors
  const chosen = colors[id] ? busColor(id, colors) : null
  const custom = !!chosen && !BUS_PALETTE.some((p) => p.color === chosen)
  const set = (color: string | null) => {
    const { [id]: _, ...rest } = getSettings().busColors
    setSetting('busColors', color && color !== DEFAULT_BUS_COLORS[id] ? { ...rest, [id]: color } : rest)
  }
  return [
    {
      label: `${chosen ? '' : '✓ '}Automatic`,
      hint: BUS_PALETTE.find((p) => p.color === DEFAULT_BUS_COLORS[id])?.name,
      swatch: DEFAULT_BUS_COLORS[id],
      onClick: () => set(null),
    },
    ...BUS_PALETTE.map(
      (p): MenuItem => ({
        label: `${chosen === p.color ? '✓ ' : ''}${p.name}`,
        swatch: p.color,
        onClick: () => set(p.color),
      }),
    ),
    {
      label: `${custom ? '✓ ' : ''}Custom…`,
      hint: custom ? chosen!.toUpperCase() : 'any colour',
      swatch: custom ? chosen! : 'conic-gradient(#dc2626, #ca8a04, #16a34a, #0891b2, #2563eb, #7c3aed, #db2777, #dc2626)',
      onClick: () => pickColor(busColor(id, getSettings().busColors), (c) => set(c)),
    },
  ]
}

/** "Bus Color ▸" (or `label`) for a track's or bus's menu, with the bus's colour beside it. */
export const busColorEntry = (id: BusId, label = 'Bus Color'): MenuItem => ({
  label,
  swatch: busColor(id, getSettings().busColors),
  submenu: busColorItems(id),
})
