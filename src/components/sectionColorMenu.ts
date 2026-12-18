import { SECTION_PALETTE, nameColor, sectionColor, sectionNameKey } from '../audio/types'
import { record } from '../library/history'
import { getSettings, setSetting, withoutEntry } from '../settings'
import type { MenuItem } from './Ask'
import { CUSTOM_SWATCH, askHex, hexText, pickColor } from './colorPicker'

/**
 * Sets the colour of a section name (null: automatic, by its kind), for every section with that
 * name in every song and setlist. Undoable; a colour moved through in the picker is one step.
 */
export function setSectionColor(name: string, color: string | null) {
  const before = getSettings().sectionColors
  const rest = withoutEntry(before, name)
  const after = color && color.toLowerCase() !== sectionColor(name) ? { ...rest, [name.trim()]: color.toLowerCase() } : rest
  if (JSON.stringify(after) === JSON.stringify(before)) return
  setSetting('sectionColors', after)
  record({
    label: `Color of “${name.trim()}”`,
    undo: () => setSetting('sectionColors', before),
    redo: () => setSetting('sectionColors', after),
    mergeKey: `section-color:${sectionNameKey(name)}`,
  })
}

/**
 * Color ▸ for a section: Automatic (the colour of its kind: verses indigo, choruses orange…), one
 * of the palette's, or Custom…. The colour goes by the section's name: every "Verse 1" in every
 * song and setlist takes it, those already there and those added later. In the timeline's section
 * menu, on the Sections list's colour button, and in Settings ▸ Sections.
 */
export function sectionColorItems(name: string): MenuItem[] {
  const chosen = nameColor(name)
  const custom = !!chosen && !SECTION_PALETTE.some((p) => p.color === chosen)
  return [
    {
      label: `${chosen ? '' : '✓ '}Automatic`,
      hint: `by kind · ${hexText(sectionColor(name))}`,
      swatch: sectionColor(name),
      onClick: () => setSectionColor(name, null),
    },
    ...SECTION_PALETTE.map(
      (p): MenuItem => ({
        label: `${chosen === p.color ? '✓ ' : ''}${p.name}`,
        hint: hexText(p.color),
        swatch: p.color,
        onClick: () => setSectionColor(name, p.color),
      }),
    ),
    {
      label: `${custom ? '✓ ' : ''}Custom…`,
      hint: custom ? hexText(chosen!) : 'colour picker',
      swatch: custom ? chosen! : CUSTOM_SWATCH,
      onClick: () => pickColor(chosen ?? sectionColor(name), (c) => setSectionColor(name, c)),
    },
    {
      label: 'Hex Code…',
      hint: '#RRGGBB',
      onClick: async () => {
        const c = await askHex(`“${name.trim()}”`, chosen ?? sectionColor(name))
        if (c) setSectionColor(name, c)
      },
    },
  ]
}
