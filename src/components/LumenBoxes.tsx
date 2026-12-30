import { useEffect, useState, useSyncExternalStore } from 'react'
import { desktop } from '../platform'
import type { LumenState, LumenWhat } from '../platform/types'
import { useSettings } from '../settings'
import { alertDialog, promptDialog } from './Ask'

/*
 * The Random Countdown and Fade Out Music boxes (before the first song) and the Outro box (after
 * the last one): they play a random countdown video or the outro in Lumen, the presentation app,
 * or fade its music out, on this computer or another one on the local network (electron/lumen.ts).
 * Desktop only; Settings ▸ Connections ▸ Show Lumen Features hides them, and then Player doesn't
 * look for Lumen.
 */

let state: LumenState | null = null
let started = false
const listeners = new Set<() => void>()
const setState = (s: LumenState) => {
  state = s
  listeners.forEach((fn) => fn())
}

function start() {
  if (started || !desktop) return
  started = true
  desktop.lumen.onState(setState)
  void desktop.lumen.state().then((s) => {
    if (!state) setState(s)
  })
}

/** What Player knows of Lumen on the network (desktop; null until asked, and in the web version). */
function useLumenState(): LumenState | null {
  start()
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

/**
 * Pairs Player with Lumen on another computer: Lumen shows a six-digit code, typed in here. True
 * once paired.
 */
export async function pairWithLumen(): Promise<boolean> {
  // One pairing at a time (a box clicked twice, or Settings' Pair… meanwhile).
  if (!desktop || pairing) return false
  pairing = true
  try {
    let r = await desktop.lumen.pair()
    const on = r.lumen ? ` on “${r.lumen}”` : ''
    let note: string | null = null
    while (r.askCode) {
      const typed = await promptDialog({
        title: `Pair with Lumen${on}`,
        message: note ?? r.message ?? 'Type the code Lumen shows.',
        placeholder: '123 456',
        confirmLabel: 'Pair',
      })
      if (typed === null) {
        // Closed: Lumen takes its code down.
        void desktop.lumen.pair(undefined, true)
        return false
      }
      // Typed as Lumen shows it ("123 456") or run together: its six digits.
      const code = typed.replace(/[\s-]/g, '')
      if (!/^\d{6}$/.test(code)) {
        note = 'The code is the six digits Lumen shows, like 123 456.'
        continue
      }
      note = null
      r = await desktop.lumen.pair(code)
    }
    if (r.ok) return true
    await alertDialog({ title: `Couldn’t pair with Lumen${on}`, message: r.message ?? 'Lumen didn’t pair.' })
    return false
  } finally {
    pairing = false
  }
}
let pairing = false

/** How many places show what's known of Lumen: it's looked for while any does. */
let showing = 0

/** What Player knows of Lumen, looked for on the network while this shows (unless `on` is false). */
export function useLumen(on: boolean): LumenState | null {
  useEffect(() => {
    if (!on || !desktop) return
    if (showing++ === 0) desktop.lumen.setLooking(true)
    return () => {
      if (--showing === 0) desktop?.lumen.setLooking(false)
    }
  }, [on])
  return useLumenState()
}

const TITLES: Record<LumenWhat, string> = { 'random-countdown': 'Random Countdown', 'fade-music': 'Fade Out Music', outro: 'Outro' }

/** What a box says under its title, and whether it can be clicked. */
function status(s: LumenState | null, what: LumenWhat, seconds: number): { text: string; tip: string; ready: boolean } {
  const l = s?.lumen
  if (!l) {
    return s?.blocked
      ? { text: 'Network blocked', tip: 'macOS is blocking Player from the local network. Allow Player in System Settings ▸ Privacy & Security ▸ Local Network.', ready: false }
      : { text: 'Lumen not found', tip: 'Lumen isn’t answering on this computer or the network. Open Lumen (1.0.17 or later); click to try anyway.', ready: true }
  }
  const on = l.name
  if (!l.ready) return { text: 'Lumen is starting', tip: `Lumen on “${on}” is still starting.`, ready: false }
  if (!l.allowed) {
    return { text: 'Off in Lumen', tip: `Lumen on “${on}” is set not to let Player play anything: turn it on in Lumen’s Settings ▸ Player.`, ready: false }
  }
  if (!l.paired) {
    return { text: 'Pair with Lumen', tip: `Lumen on “${on}” plays only for Players paired with it. Click to pair: Lumen shows a code to type in here.`, ready: true }
  }
  if (what === 'fade-music') {
    // Lumen 1.0.17 can't fade its music for Player: it has no list of what it can do.
    if (!l.can || !('fade-music' in l.can)) {
      return { text: 'Update Lumen', tip: `Lumen on “${on}” can’t fade its music for Player yet: update it to 1.0.18 or later.`, ready: false }
    }
    const why = l.can['fade-music']
    if (why) return { text: 'Not now in Lumen', tip: why, ready: false }
    // Lumen fades the music, clears everything else, and shows its logo (or a clear screen).
    const then = l.logo ? `clears the screen to the logo “${l.logo}”` : 'clears the screen (Lumen has no logo)'
    return l.music
      ? { text: `Lumen · ${l.music}`, tip: `Fades out “${l.music}” in Lumen on “${on}” over ${seconds} seconds (Settings ▸ General ▸ Fade Length), and ${then}.`, ready: true }
      : { text: l.logo ? 'Lumen · Show the logo' : 'Lumen · Clear the screen', tip: `No music is playing in Lumen on “${on}”: this ${then}.`, ready: true }
  }
  if (what === 'random-countdown') {
    return l.countdowns
      ? { text: `Lumen · ${l.countdowns} video${l.countdowns === 1 ? '' : 's'}`, tip: `Plays one of the ${l.countdowns} countdown videos in Lumen on “${on}”, at random.`, ready: true }
      : { text: 'No countdowns in Lumen', tip: `Lumen on “${on}” has no countdown videos yet (Media ▸ Countdowns).`, ready: false }
  }
  return l.outro
    ? { text: `Lumen · ${l.outro}`, tip: `Plays the outro “${l.outro}” in Lumen on “${on}”.`, ready: true }
    : { text: 'No outro in Lumen', tip: `Lumen on “${on}” has no outro yet (Media ▸ Outro).`, ready: false }
}

export function LumenBox({ what, seconds = 4 }: { what: LumenWhat; seconds?: number }) {
  const settings = useSettings()
  const on = !!desktop && settings.lumenBoxes
  const s = useLumen(on)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!result) return
    const t = setTimeout(() => setResult(null), result.ok ? 2500 : 6000)
    return () => clearTimeout(t)
  }, [result])

  if (!on) return null
  const st = status(s, what, seconds)
  const play = async () => {
    if (busy || !st.ready) return
    if (s?.lumen && !s.lumen.paired) {
      if (await pairWithLumen()) setResult({ ok: true, text: 'Paired with Lumen' })
      return
    }
    setBusy(true)
    try {
      const r = await desktop!.lumen.play(what, what === 'fade-music' ? seconds : undefined)
      setResult(r.ok ? { ok: true, text: what === 'fade-music' ? 'Fading out in Lumen' : 'Playing in Lumen' } : { ok: false, text: r.message ?? 'Lumen didn’t play it.' })
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const text = busy ? 'Asking Lumen…' : result ? result.text : st.text
  return (
    <div className={`song-card lumen-box ${what} ${st.ready ? '' : 'unavailable'} ${result ? (result.ok ? 'played' : 'failed') : ''}`}>
      <button
        className="song-card-main"
        onClick={play}
        aria-disabled={!st.ready}
        title={result && !result.ok ? result.text : st.tip}
      >
        <span className="lumen-icon" aria-hidden="true">
          {what === 'random-countdown' ? <ShuffleIcon /> : what === 'fade-music' ? <FadeIcon /> : <OutroIcon />}
        </span>
        <div className="song-card-text">
          <div className="song-card-title">{TITLES[what]}</div>
          <div className="song-card-meta lumen-status">{text}</div>
        </div>
      </button>
    </div>
  )
}

function ShuffleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
    </svg>
  )
}

function FadeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 5 6 9H2v6h4l5 4z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M19 5a10 10 0 0 1 0 14" opacity="0.45" />
    </svg>
  )
}

function OutroIcon() {
  return (
    <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M10 9l5 3-5 3z" fill="currentColor" />
    </svg>
  )
}
