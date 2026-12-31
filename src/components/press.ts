const IS_MAC = /Mac/.test(navigator.platform)

/**
 * A press with the main button, not one that opens a menu: a right-click, or on a Mac a
 * Control-click. Moving the playhead or a fader is for the first only.
 */
export const isMainPress = (e: { button: number; ctrlKey: boolean }) => e.button === 0 && !(IS_MAC && e.ctrlKey)

/**
 * The letter or number a key stands for in a shortcut ("f", "2"); any other key's own name. A
 * keyboard for another language can send something else there (é for the 2 on a French one, а for
 * the F on a Russian one): then it goes by the key's place.
 */
export function shortcutKey(e: { key: string; code: string; shiftKey: boolean }): string {
  if (/^[a-z\d]$/i.test(e.key)) return e.key.toLowerCase()
  const place = e.key.length === 1 && /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code)
  // (Shift and 1 is "!", not 1.)
  return place ? (place[1]?.toLowerCase() ?? (e.shiftKey ? e.key : place[2])) : e.key
}
