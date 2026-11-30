import { SECTION_PALETTE, type Section, isSectionColor, sectionColor } from '../audio/types'
import type { MenuItem } from './Ask'

/**
 * Section ▸ Color: Automatic (the colour of its kind: verses indigo, choruses orange…) or one of
 * the palette's. In the timeline's section menu and on the Sections list's colour button. A
 * colour belongs to the arrangement it's chosen in, as the section's other edits do.
 */
export function sectionColorItems(s: Section, edit: (label: string, change: () => void) => void): MenuItem[] {
  const chosen = isSectionColor(s.color) ? s.color.toLowerCase() : null
  return [
    {
      label: `${chosen ? '' : '✓ '}Automatic`,
      hint: 'by name',
      swatch: sectionColor(s.name),
      onClick: () => chosen && edit(`Color of “${s.name}”`, () => delete s.color),
    },
    ...SECTION_PALETTE.map(
      (p): MenuItem => ({
        label: `${chosen === p.color ? '✓ ' : ''}${p.name}`,
        swatch: p.color,
        onClick: () => chosen !== p.color && edit(`Color of “${s.name}”`, () => (s.color = p.color)),
      }),
    ),
  ]
}
