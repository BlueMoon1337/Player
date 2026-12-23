const IS_MAC = /Mac/.test(navigator.platform)

/**
 * A press with the main button, not one that opens a menu: a right-click, or on a Mac a
 * Control-click. Moving the playhead or a fader is for the first only.
 */
export const isMainPress = (e: { button: number; ctrlKey: boolean }) => e.button === 0 && !(IS_MAC && e.ctrlKey)
