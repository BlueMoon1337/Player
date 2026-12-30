/**
 * Saving to the library folder a moment after something changes. The folder can go away while
 * Player runs (its drive is unplugged, or it's moved): what couldn't be saved is told once, kept,
 * and saved when the folder is back.
 */

/** How long after a save that failed it's tried again. */
const AGAIN_MS = 5000

let listener: ((news: { saved: boolean; text: string }) => void) | null = null

/** What's told when something can't be saved, and once all of it is. */
export function onSaving(fn: typeof listener) {
  listener = fn
}

/** The ones whose last save failed. */
const stuck = new Set<Saver>()

export class Saver {
  private timer: ReturnType<typeof setTimeout> | undefined
  /** There's something to save. */
  private wanted = false
  private busy: Promise<void> = Promise.resolve()

  /** `what`: what it saves, as a message has it ("the setlists"). `after`: how long it waits for more changes. */
  constructor(
    private readonly what: () => string,
    private readonly after: number,
    private readonly save: () => Promise<unknown>,
  ) {}

  /** It changed: saved in a moment. */
  soon(ms = this.after) {
    this.wanted = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.now(), ms)
  }

  /** Saves what's waiting now (Player is closing). Never fails: that's told, and tried again. */
  now(): Promise<void> {
    clearTimeout(this.timer)
    if (this.wanted) {
      this.wanted = false
      // One at a time, so an earlier save can't land after a later one.
      this.busy = this.busy.then(() => this.save()).then(
        () => this.worked(),
        (e: Error) => this.failed(e),
      )
    }
    return this.busy
  }

  private worked() {
    if (stuck.delete(this) && !stuck.size) listener?.({ saved: true, text: 'Everything is saved now.' })
  }

  private failed(e: Error) {
    // (Changed again meanwhile: that save is on its way already.)
    if (!this.wanted) this.soon(AGAIN_MS)
    if (stuck.has(this)) return
    stuck.add(this)
    listener?.({ saved: false, text: `Couldn’t save ${this.what()}: ${e.message}. Player keeps trying.` })
  }
}
