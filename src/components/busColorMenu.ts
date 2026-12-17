import { BUS_PALETTE, DEFAULT_BUS_COLORS, type BusId, busColor } from '../audio/routing'
import { getSettings, setSetting } from '../settings'
import type { MenuItem } from './Ask'

/**
 * A bus's colour: its own (Automatic) or one of the palette's. The tracks on that bus share it,
 * in every song: the band over them in the mixer and the line on their fader caps.
 */
export function busColorItems(id: BusId): MenuItem[] {
  const colors = getSettings().busColors
  const chosen = colors[id] ? busColor(id, colors) : null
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
  ]
}

/** "Bus Color ▸" (or `label`) for a track's or bus's menu, with the bus's colour beside it. */
export const busColorEntry = (id: BusId, label = 'Bus Color'): MenuItem => ({
  label,
  swatch: busColor(id, getSettings().busColors),
  submenu: busColorItems(id),
})
