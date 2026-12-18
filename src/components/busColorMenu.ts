import { BUS_PALETTE, DEFAULT_BUS_COLORS, type BusId, busColor, busName } from '../audio/routing'
import { getSettings, setSetting } from '../settings'
import type { MenuItem } from './Ask'
import { CUSTOM_SWATCH, askHex, hexText, pickColor } from './colorPicker'

/**
 * A bus's colour: its own (Automatic) or one of the palette's. The tracks on that bus share it,
 * in every song: the band over them in the mixer and the line on their fader caps.
 */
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
      hint: `${BUS_PALETTE.find((p) => p.color === DEFAULT_BUS_COLORS[id])?.name ?? ''} · ${hexText(DEFAULT_BUS_COLORS[id])}`,
      swatch: DEFAULT_BUS_COLORS[id],
      onClick: () => set(null),
    },
    ...BUS_PALETTE.map(
      (p): MenuItem => ({
        label: `${chosen === p.color ? '✓ ' : ''}${p.name}`,
        hint: hexText(p.color),
        swatch: p.color,
        onClick: () => set(p.color),
      }),
    ),
    {
      label: `${custom ? '✓ ' : ''}Custom…`,
      hint: custom ? hexText(chosen!) : 'colour picker',
      swatch: custom ? chosen! : CUSTOM_SWATCH,
      onClick: () => pickColor(busColor(id, getSettings().busColors), (c) => set(c)),
    },
    {
      label: 'Hex Code…',
      hint: '#RRGGBB',
      onClick: async () => {
        const c = await askHex(`the ${busName(id, getSettings().busNames)} Bus`, busColor(id, getSettings().busColors))
        if (c) set(c)
      },
    },
  ]
}

/** "Bus Color ▸" (or `label`) for a track's or bus's menu, with the bus's colour beside it. */
export const busColorEntry = (id: BusId, label = 'Bus Color'): MenuItem => ({
  label,
  swatch: busColor(id, getSettings().busColors),
  submenu: busColorItems(id),
})
