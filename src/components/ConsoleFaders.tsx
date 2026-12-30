import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { desktop } from '../platform'
import { type ConsoleState, type ConsoleStrip, type ConsoleTarget, MAX_CONSOLE_FADERS } from '../platform/types'
import { type MenuEntry, alertDialog, confirmDialog, isAsking } from './Ask'

/*
 * The console faders, right of the Master: up to three channels, buses or DCA groups on a
 * Behringer / Midas X32 found on the local network, each with its fader and mute (the main process
 * does the talking; see electron/console.ts; the strips are drawn in Mixer.tsx). With nothing
 * linked, or the console not on the network, there are none and the Master strip looks as it
 * always has; Player doesn't look for consoles at all until the faders are set up from the Master
 * strip's right-click menu. Desktop only.
 */

// ------------------------------------------------------------------------- state

let state: ConsoleState | null = null
let started = false
const listeners = new Set<() => void>()
const setState = (s: ConsoleState) => {
  state = s
  listeners.forEach((fn) => fn())
}

function start() {
  if (started || !desktop) return
  started = true
  desktop.console.onState(setState)
  // A push may beat the first answer; it's newer, so keep it.
  void desktop.console.state().then((s) => {
    if (!state) setState(s)
  })
}

/** What the main process says about consoles; null in the web version. */
export function useConsoleState(): ConsoleState | null {
  start()
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

const two = (n: number) => String(n).padStart(2, '0')

/** "Ch 04", "Bus 09", "DCA 1": what the console shows for a strip without a name. */
export const targetLabel = (t: ConsoleTarget) =>
  t.kind === 'channel' ? `Ch ${two(t.number)}` : t.kind === 'bus' ? `Bus ${two(t.number)}` : `DCA ${t.number}`

const stripLabel = (s: ConsoleStrip) => (s.label ? `${targetLabel(s.target)} · ${s.label}` : targetLabel(s.target))

export const modelName = (model: string) => (model === 'X32C' ? 'X32 Compact' : model || 'X32')

export const keyOf = (t: ConsoleTarget) => `${t.kind}:${t.number}`

/** "CH 4", "BUS 9", "DCA 1": the tag above a console fader's name. */
export const targetTag = (t: ConsoleTarget) => `${t.kind === 'channel' ? 'CH' : t.kind === 'bus' ? 'BUS' : 'DCA'} ${t.number}`

/** An X32 fader position (0–1) in dB, as the console shows it: 0.75 is 0 dB. */
export function x32Db(f: number): string {
  if (f <= 0) return '-∞'
  const db = f >= 0.5 ? f * 40 - 30 : f >= 0.25 ? f * 80 - 50 : f >= 0.0625 ? f * 160 - 70 : f * 480 - 90
  return (db > 0.05 ? '+' : '') + db.toFixed(1)
}

// ------------------------------------------------------------------------- menu

/** The console faders' right-click menu; the Master strip shows it too, to set them up. */
export function consoleMenu(s: ConsoleState | null): MenuEntry[] {
  if (!desktop || !s) return []
  const f = s.faders
  // The console to link: the faders' own, else one on the network now, else (none set up yet)
  // the picker looks for one.
  const name = f?.console ?? s.online[0] ?? null
  const known = s.consoles.find((c) => c.name === name)
  // Changing the faders means reaching their console; setting them up can start by looking for it.
  const offline = !!f && !s.online.includes(f.console)
  const items: MenuEntry[] = [
    {
      label: f ? 'Change Console Faders…' : 'Console Faders…',
      disabled: offline,
      hint: offline ? 'not on the network' : undefined,
      onClick: async () => {
        const picked = await pickConsoleStrips(name, f?.strips.map((x) => x.target) ?? [])
        if (!picked) return
        try {
          await desktop!.console.link(picked.name, picked.targets)
        } catch (e) {
          void alertDialog({ title: 'Couldn’t Link the Console', message: (e as Error).message })
        }
      },
    },
  ]
  if (f) items.push({ label: 'Remove Console Faders', onClick: () => void desktop!.console.link(f.console, []) })
  if (known) {
    items.push('separator', {
      label: `Forget “${known.name}”…`,
      danger: true,
      onClick: async () => {
        const ok = await confirmDialog({
          title: `Forget “${known.name}”?`,
          message: 'Player stops remembering this console and the faders linked to it. If it’s found again, Player asks about it as a new console.',
          confirmLabel: 'Forget',
          danger: true,
        })
        if (ok) await desktop!.console.forget(known.name)
      },
    })
  }
  return items
}

// ------------------------------------------------------------------ new consoles

/**
 * Asks about a console Player hasn't seen before, once: link up to three of its strips as faders
 * beside the Master, or not.
 * Never while audio plays (a song or the pad) or another question is open; it waits for those.
 */
export function ConsoleWatcher({ playing }: { playing: boolean }) {
  const s = useConsoleState()
  const found = s?.newConsole ?? null
  const busy = useRef(false)
  useEffect(() => {
    if (!found || !desktop) return
    const tryAsk = async () => {
      if (busy.current || playing || isAsking() || pending) return
      busy.current = true
      try {
        const yes = await confirmDialog({
          title: 'New console found',
          message: `${modelName(found.model)} “${found.name}” is on the network. Do you want faders for up to ${MAX_CONSOLE_FADERS} of its channels, buses or DCA groups beside the Master?`,
          confirmLabel: 'Choose…',
          cancelLabel: 'Not Now',
        })
        const picked = yes ? await pickConsoleStrips(found.name, []) : undefined
        // Remembered either way, so Player doesn't ask again.
        await desktop!.console.link(found.name, picked?.name === found.name ? picked.targets : [])
      } catch {
        // It went off the network; it'll be asked about next time it's seen.
      } finally {
        busy.current = false
      }
    }
    void tryAsk()
    const id = setInterval(() => void tryAsk(), 1500)
    return () => clearInterval(id)
  }, [found?.name, playing])
  return null
}

// ------------------------------------------------------------------------ picker

/** The console and the strips chosen for its faders (none for "no faders"). */
type Picked = { name: string; targets: ConsoleTarget[] }

interface Pending {
  /** The console to choose strips on; null to look for one first. */
  consoleName: string | null
  current: ConsoleTarget[]
  seq: number
  /** What was chosen, undefined if cancelled. */
  resolve: (p: Picked | undefined) => void
}

let pending: Pending | null = null
let seq = 0
const pickerListeners = new Set<() => void>()
const setPending = (p: Pending | null) => {
  pending = p
  pickerListeners.forEach((fn) => fn())
}

/**
 * Asks which strips on a console get faders beside the Master, up to three (with `consoleName`
 * null, on the first console found by looking for one): the console and strips, or undefined if
 * cancelled.
 */
export function pickConsoleStrips(consoleName: string | null, current: ConsoleTarget[]) {
  return new Promise<Picked | undefined>((resolve) => {
    pending?.resolve(undefined)
    setPending({ consoleName, current, seq: ++seq, resolve })
  })
}

/** How long the picker looks for a console before saying none was found. */
const LOOK_MS = 15_000

export function ConsoleLinkHost() {
  const p = useSyncExternalStore(
    (fn) => {
      pickerListeners.add(fn)
      return () => pickerListeners.delete(fn)
    },
    () => pending,
  )
  return p ? <PickerBox key={p.seq} p={p} /> : null
}

const GROUPS: { kind: ConsoleTarget['kind']; title: string }[] = [
  { kind: 'channel', title: 'Channels' },
  { kind: 'bus', title: 'Mix Buses' },
  { kind: 'dca', title: 'DCA Groups' },
]

function PickerBox({ p }: { p: Pending }) {
  const s = useConsoleState()
  const [strips, setStrips] = useState<ConsoleStrip[] | null>(null)
  const [error, setError] = useState('')
  // One choice per fader slot: a strip's key, or '' for none.
  const [choices, setChoices] = useState<string[]>(() =>
    Array.from({ length: MAX_CONSOLE_FADERS }, (_, i) => (p.current[i] ? keyOf(p.current[i]) : '')),
  )
  const chosen = choices.filter(Boolean)
  // The console: the one asked for, else the first one found once looking.
  const [found, setFound] = useState<string | null>(p.consoleName)
  const name = found ?? s?.online[0] ?? null
  const model = (name && (s?.models[name] ?? s?.consoles.find((c) => c.name === name)?.model)) || ''

  const answer = (picked: Picked | undefined) => {
    if (pending === p) setPending(null)
    p.resolve(picked)
  }
  const ok = () => {
    if (!name || !strips) return
    const targets = chosen.flatMap((k) => strips.filter((x) => keyOf(x.target) === k).map((x) => x.target))
    answer({ name, targets })
  }

  // Look for consoles while the picker is open (Player doesn't otherwise, until faders are set up).
  useEffect(() => {
    void desktop!.console.search()
    const renew = setInterval(() => void desktop!.console.search(), 30_000)
    return () => clearInterval(renew)
  }, [])

  // No console found in a while: say so (it keeps looking, and shows one that turns up).
  useEffect(() => {
    if (name) return
    const t = setTimeout(
      () =>
        setError(
          s?.blocked
            ? 'macOS is blocking Player from the local network. Allow Player in System Settings ▸ Privacy & Security ▸ Local Network, then try again.'
            : 'No console found yet. Check the X32 is on and on the same network as this computer. Player keeps looking while this is open.',
        ),
      LOOK_MS,
    )
    return () => clearTimeout(t)
  }, [name, s?.blocked])

  useEffect(() => {
    if (!name) return
    setFound(name) // stay with this console, even if another one answers too
    setError('')
    let closed = false
    const ask = async () => {
      while (!closed) {
        try {
          const all = await desktop!.console.strips(name)
          setStrips(all)
          return setError('')
        } catch {
          setError(`Couldn’t reach “${name}”. Check it’s on and on the same network. Player keeps trying while this is open.`)
          await new Promise((done) => setTimeout(done, 2000))
        }
      }
    }
    void ask()
    return () => {
      closed = true
    }
  }, [name])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') answer(undefined)
      else if (e.key === 'Enter' && strips) ok()
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div className="menu-backdrop center ask-backdrop" onKeyDown={(e) => e.stopPropagation()}>
      <div className="dialog ask console-link" role="dialog" aria-modal="true" aria-label="Console Faders">
        <h3 className="ask-title">Console Faders</h3>
        <p className="ask-message">
          {name
            ? <>Choose up to {MAX_CONSOLE_FADERS} strips on {modelName(model)} “{name}” to get faders beside the Master. Each fader moves and mutes its strip on the console.</>
            : `Up to ${MAX_CONSOLE_FADERS} faders beside the Master can move and mute channels, buses or DCA groups on a Behringer or Midas X32 on this network.`}
        </p>
        {error ? (
          <p className="ask-message console-error">{error}</p>
        ) : !name ? (
          <p className="ask-message">Looking for consoles on the network…</p>
        ) : !strips ? (
          <p className="ask-message">Reading names from the console…</p>
        ) : (
          <div className="console-slots">
            {choices.map((choice, i) => (
              <label key={i} className="console-slot">
                <span>Fader {i + 1}</span>
                <select
                  autoFocus={i === 0}
                  value={choice}
                  onChange={(e) => setChoices((c) => c.map((x, j) => (j === i ? e.target.value : x)))}
                  aria-label={`Console fader ${i + 1}`}
                >
                  <option value="">Nothing</option>
                  {GROUPS.map((g) => (
                    <optgroup key={g.kind} label={g.title}>
                      {strips
                        .filter((s) => s.target.kind === g.kind)
                        .map((s) => {
                          const k = keyOf(s.target)
                          // Each strip once: taken by another fader, it can't be chosen here.
                          const taken = k !== choice && choices.includes(k)
                          return (
                            <option key={k} value={k} disabled={taken}>
                              {stripLabel(s)}
                            </option>
                          )
                        })}
                    </optgroup>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
        <div className="dialog-actions">
          <span className="dialog-actions-spacer" />
          <button onClick={() => answer(undefined)}>Cancel</button>
          <button className="primary" disabled={!strips} onClick={ok}>
            {chosen.length ? 'Link' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
