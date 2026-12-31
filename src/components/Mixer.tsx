import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type Engine, type EngineState, type GroupSettings, type LoopMode, type Side, busSideKey, faderToDb, sideKey } from '../audio/engine'
import { beatAt } from '../audio/grid'
import { PAD_SOUNDS, type ImportedPad, type PadPlayer } from '../audio/pad'
import { BUSES, type BusId, TRACK_BUSES, autoPanOutput, busColor, busName, defaultTrackBus } from '../audio/routing'
import { busColorEntry } from './busColorMenu'
import { type Bus, type ChannelSettings, type Song, busLabel, busOptions, parseBus, sectionIndexAt } from '../audio/types'
import { type MenuEntry, confirmDialog, promptDialog, showContextMenu } from './Ask'
import { busSettingsLocked } from './RoutingTabs'
import { entryOf, getSettings, setSetting, useSettings, withoutEntry } from '../settings'
import { Fader } from './Fader'
import { useFrames } from './frames'
import { LoopForeverIcon, LoopOnceIcon } from './LoopIcons'
import { onDark } from './readable'
import { consoleMenu, targetLabel, targetTag, useConsoleState, x32Db } from './ConsoleFaders'
import { desktop } from '../platform'
import type { ConsoleState } from '../platform/types'

export type LowerView = 'mixer' | 'buses' | 'pad'

interface Props {
  engine: Engine
  state: EngineState
  song: Song | null
  view: LowerView
  setView: (v: LowerView) => void
  pad: PadPlayer
  padOn: boolean
  setPadOn: (on: boolean) => void
  padKey: string
  /** Picks a key by hand and starts the pad; the next song chosen brings its own key (Follow Song Key). */
  playPadKey: (k: string) => void
  /** Pad On When a Song Starts (in the sound menu): on, in the song's key, as each song starts. */
  autoPad: boolean
  setAutoPad: (v: boolean) => void
  /** The pad follows the loaded song's key (in the sound menu). */
  padFollow: boolean
  setPadFollow: (v: boolean) => void
  /** The Default Ambient Pad: a built-in sound's id, or an imported pad's. */
  padSound: string
  /** The loaded song's own pad (Song Settings), which plays instead of the default. */
  songPad?: string
  setPadSound: (id: string) => void
  importedPads: ImportedPad[]
  /** IMPORT: pads from zips of WAV files. */
  onImportPads: () => void
  /** Desktop: deletes an imported pad (asking first). */
  onDeletePad?: (pad: ImportedPad) => void
  /** Opens Settings at Tracks (a track's bus) or Buses (a bus's output). */
  onRouting: (tab: 'tracks' | 'buses') => void
}

/** Playback's key layout: the flats above, the naturals below. */
const PAD_ROWS = [
  ['Db', 'Eb', 'Gb', 'Ab', 'Bb', 'B'],
  ['C', 'D', 'E', 'F', 'G', 'A'],
]

type Meter = () => number

/** Drives every meter on screen from one animation loop: fast attack, slow release. */
/**
 * A click channel's meter: its level, or with Metronome Style VU, a flash on its beats (the
 * accent on the downbeat, 1/4 on the other beats, 1/8 and 1/16 on theirs, the click on every beat).
 */
function clickMeter(engine: Engine, id: string): number {
  if (!getSettings().metronomeVU) return engine.meter(id)
  const song = engine.currentSong
  if (!song || !engine.isPlaying) return 0
  // The beat playing now, through tempo and time signature changes, and where in it.
  const b = beatAt(song, engine.position)
  if (!b) return 0
  const per = id === 'e' ? 2 : id === 's' ? 4 : 1
  const rel = ((engine.position - b.time) / b.length) * per
  const n = Math.floor(rel + 1e-6)
  const since = ((rel - n) * b.length) / per
  const onBeat = n === 0
  if (id === 'accent' && !(onBeat && b.index === 0)) return 0
  if (id === 'q' && !(onBeat && b.index !== 0)) return 0
  if ((id === 'e' || id === 's') && onBeat) return 0
  return Math.exp(-since * 14)
}

/** A meter's height is drawn in this many steps: a level that hasn't moved it a step isn't drawn again. */
const METER_STEPS = 500
/** Meters are drawn 60 times a second at the most, also on a screen that draws twice that. */
const METER_MS = 12
/** How much of a level is left after 1/60 s, when nothing louder has come. */
const METER_FALL = 0.9

function useMeters() {
  const els = useRef(new Map<HTMLDivElement, Meter>())
  const levels = useRef(new WeakMap<HTMLDivElement, { level: number; shown: number }>())
  const drawn = useRef({ at: 0, moving: false })
  useFrames((now) => {
    const since = now - drawn.current.at
    if (since < METER_MS) return drawn.current.moving
    const fall = METER_FALL ** ((since * 60) / 1000)
    // Power Saver: no meters.
    const off = getSettings().powerSaver
    let moving = false
    for (const [el, read] of els.current) {
      let m = levels.current.get(el)
      if (!m) levels.current.set(el, (m = { level: 0, shown: 0 }))
      const peak = off ? 0 : Math.min(1, read())
      m.level = peak > m.level * fall ? peak : m.level * fall
      const height = Math.round(Math.sqrt(m.level) * METER_STEPS)
      if (height) moving = true
      if (height === m.shown) continue
      m.shown = height
      // Scaled rather than resized, which the graphics chip does by itself.
      el.style.transform = `scaleY(${height / METER_STEPS})`
      el.classList.toggle('hot', m.level > 0.95)
    }
    drawn.current = { at: now, moving }
    return moving
  })
  return (read: Meter) => (el: HTMLDivElement | null) => {
    // Each render hands over a fresh callback; drop entries whose element is gone.
    for (const k of els.current.keys()) if (!k.isConnected) els.current.delete(k)
    if (el) els.current.set(el, read)
  }
}

interface StripProps {
  id: string
  name: string
  /** The channel's own name, when it's been renamed (shown in its tooltip). */
  ownName?: string
  className?: string
  volume: number
  mute: boolean
  solo?: boolean
  onVolume: (v: number) => void
  onMute: () => void
  onSolo?: () => void
  meter?: (el: HTMLDivElement | null) => void
  /** A small route tag under the name when it doesn't go to Main. */
  route?: string
  /** Buses and the master have a cyan line on the fader cap, as in Playback. */
  cyan?: boolean
  /** The ‹ › beside the strip: shows or hides the channels behind it. */
  expand?: { open: boolean; toggle: () => void; label: string }
  menu?: () => MenuEntry[]
  nameExtra?: JSX.Element
  /** In place of the S button (a strip that can't be soloed). */
  top?: JSX.Element
  /** In place of the usual "name: level dB" tooltip. */
  title?: string
}

/** One channel strip: S at the top, a meter beside the fader, and the name (tap it to mute). */
function Strip(p: StripProps) {
  return (
    <div
      className={`strip ${p.className ?? ''} ${p.mute ? 'muted' : ''} ${p.cyan ? 'cyan' : ''}`}
      onContextMenu={p.menu ? (e) => showContextMenu(e, p.menu!()) : undefined}
      title={p.title ?? `${p.name}${p.ownName && p.ownName !== p.name ? ` (${p.ownName})` : ''}: ${faderToDb(p.volume)} dB`}
    >
      {p.top ?? (p.onSolo ? (
        <button className={`btn-solo ${p.solo ? 'on' : ''}`} onClick={p.onSolo} title="Solo" aria-pressed={p.solo}>
          S
        </button>
      ) : (
        <span className="btn-solo placeholder" />
      ))}
      <Fader label={`${p.name} volume`} value={p.volume} onChange={p.onVolume} meterRef={p.meter} />
      <button className="strip-name" onClick={p.onMute} title={p.mute ? `Unmute ${p.name}` : `Mute ${p.name}`} aria-pressed={p.mute}>
        {/* The output (L, R…) above the name; a space kept for it on a strip without one, so the names line up. */}
        <span className={`strip-bus ${p.route ? '' : 'none'}`} aria-hidden={!p.route}>
          {p.route ?? 'L'}
        </span>
        <span className="strip-label">
          <FadeName text={p.name} />
          {p.nameExtra}
        </span>
      </button>
      {p.expand && (
        <button
          className={`strip-expand ${p.expand.open ? 'open' : ''}`}
          onClick={p.expand.toggle}
          title={p.expand.open ? `Hide ${p.expand.label}` : `Show ${p.expand.label}`}
          aria-expanded={p.expand.open}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={p.expand.open ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} />
          </svg>
        </button>
      )}
    </div>
  )
}

/**
 * A strip's name: one too long for the strip fades out at its right edge, rather than running into
 * the next. Its number stays, so "Electric Guitar 1" and "Electric Guitar 2" can be told apart.
 */
function FadeName({ text }: { text: string }) {
  const numbered = /^(.*\S)\s+(\d{1,3})$/.exec(text)
  const ref = useRef<HTMLSpanElement>(null)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setLong(el.scrollWidth > el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    // Measured again once the font has loaded (it's wider or narrower than the fallback).
    void document.fonts?.ready.then(check)
    return () => ro.disconnect()
  }, [text])
  return (
    <>
      <span ref={ref} className={`strip-text ${long ? 'long' : ''}`}>
        {numbered ? numbered[1] : text}
      </span>
      {numbered && <span className="strip-number"> {numbered[2]}</span>}
    </>
  )
}

/**
 * The console faders, right of the Master: up to three strips on the linked X32, each moving and
 * muting its strip there. Only while that console is on the network; otherwise nothing, and the
 * Master sits where it always has, at the right edge.
 */
function ConsoleFaders({ s }: { s: ConsoleState }) {
  const f = s.faders
  if (!desktop || !f?.online || !f.strips.length) return null
  return (
    <div className="console-faders" aria-label={`Faders on ${f.console}`}>
      {f.strips.map((strip, i) => (
        <ConsoleFaderStrip key={`${strip.target.kind}:${strip.target.number}`} s={s} index={i} />
      ))}
    </div>
  )
}

/** How long a fader moved here keeps its own position over what the console reports. */
const CONSOLE_HOLD_MS = 600

function ConsoleFaderStrip({ s, index }: { s: ConsoleState; index: number }) {
  const f = s.faders!
  const strip = f.strips[index]
  // While it's being moved here: where it was moved to, until the console catches up.
  const [held, setHeld] = useState<{ v: number; until: number } | null>(null)
  useEffect(() => {
    if (!held) return
    const t = setTimeout(() => setHeld(null), Math.max(0, held.until - Date.now()))
    return () => clearTimeout(t)
  }, [held])
  const name = strip.label || targetLabel(strip.target)
  const waiting = strip.level === null || strip.muted === null
  const { newMuted, newLevel } = strip
  // The strip shows what the console says it has. Only a fader moved here is where it was moved to
  // until then; if that fails, it goes back.
  const level = held?.v ?? (newLevel && !newLevel.failed ? newLevel.to : strip.level) ?? 0
  const muted = !!strip.muted
  const muting = newMuted && !newMuted.failed
  const moving = newLevel && (held || !newLevel.failed)
  return (
    <Strip
      id={`console-${index}`}
      name={name}
      className={`console ${waiting ? 'waiting' : ''} ${muting ? 'muting' : ''} ${newMuted?.failed ? 'mute-failed' : ''} ${moving ? 'moving' : ''}`}
      volume={level}
      mute={muted}
      route={newMuted?.failed ? 'TRY AGAIN' : targetTag(strip.target)}
      top={
        // Not by the name: tapping that would mute it.
        newLevel?.failed ? <span className="console-tag failed">TRY AGAIN</span> : <span className="console-tag" aria-hidden="true">X32</span>
      }
      title={
        waiting
          ? `Asking ${f.console} about ${name}…`
          : newMuted?.failed
            ? `${f.console} hasn’t confirmed that ${name} is ${newMuted.to ? 'muted' : 'unmuted'}. Tap the name to try again.`
            : newLevel?.failed
              ? `${f.console} hasn’t confirmed ${name} at ${x32Db(newLevel.to)} dB; it last had it at ${x32Db(strip.level!)} dB. Move the fader to try again.`
              : `${name} on ${f.console}: ${x32Db(level)} dB${muted ? ', muted' : ''}`
      }
      onVolume={(v) => {
        if (strip.level === null) return
        setHeld({ v, until: Date.now() + CONSOLE_HOLD_MS })
        void desktop!.console.setLevel(index, v).catch(() => setHeld(null))
      }}
      onMute={() => {
        if (strip.muted !== null) void desktop!.console.setMuted(index, !strip.muted).catch(() => {})
      }}
      menu={() => consoleMenu(s)}
    />
  )
}

const shortRoute = (bus: Bus) => (bus === 'main' ? undefined : busLabel(bus).replace(/^Out | \(mono\)$/g, ''))

export function Mixer(p: Props) {
  const { engine, state, song, view, setView, pad } = p
  const settings = useSettings()
  const consoleState = useConsoleState()
  const meter = useMeters()
  const [clickOpen, setClickOpen] = useState(false)
  const [openBuses, setOpenBuses] = useState<Set<string>>(new Set())
  const [padVolume, setPadVolume] = useState(pad.volume)

  // Under Auto Pan the click and guide go out the left, everything else the right (unless put on
  // a side). Without it, the output, and the side it's panned to.
  const routeTag = (output: Bus | null, side: Side | null = null) =>
    !output
      ? undefined
      : state.autoPan
        ? side === 'B'
          ? 'L R'
          : output === 'mono:0'
            ? 'L'
            : 'R'
        : // Panning to a side means something on a pair of outputs, not on one; both is the middle.
          [shortRoute(output), parseBus(output).kind === 'mono' || side === 'B' ? null : side].filter(Boolean).join(' ') || undefined

  /** Left / Right ▸ for a fader: its side, or as usual (`usual` says what that is). */
  const sideMenu = (key: string, usual: string): MenuEntry => {
    const own = entryOf(settings.faderSides, key)
    const set = (side: Side | null) => {
      const rest = withoutEntry(getSettings().faderSides, key)
      setSetting('faderSides', side ? { ...rest, [key]: side } : rest)
    }
    return {
      label: 'Left / Right',
      submenu: [
        { label: `${!own ? '✓ ' : ''}${usual}`, onClick: () => set(null) },
        { label: `${own === 'L' ? '✓ ' : ''}Left`, onClick: () => set('L') },
        { label: `${own === 'R' ? '✓ ' : ''}Right`, onClick: () => set('R') },
        { label: `${own === 'B' ? '✓ ' : ''}Left and Right`, onClick: () => set('B') },
      ],
    }
  }
  const sideName = (s: Side) => (s === 'L' ? 'Left' : s === 'R' ? 'Right' : 'Left and Right')
  /** What a bus does when not put on a side. */
  const usualForBus = (id: BusId) => (state.autoPan ? `As Usual (${autoPanOutput(id) === 'mono:0' ? 'Left' : 'Right'})` : 'Both Sides')
  /** What a channel does when not put on a side itself: as its bus is put, else as usual. */
  const usualFor = (c: EngineState['channels'][number]) => {
    const busId: BusId = c.id === 'click' ? 'click' : c.id === 'cues' ? 'guide' : (c.busGroup ?? 'aux')
    const busSide = c.group === 'stem' || c.id === 'cues' ? (entryOf(settings.faderSides, busSideKey(busId)) as Side | undefined) : undefined
    return busSide ? `${c.id === 'cues' ? 'As the Guide Bus' : 'As Its Bus'} (${sideName(busSide)})` : usualForBus(busId)
  }

  /** A bus's name, as in Settings ▸ Buses (every song). */
  const renameBus = async (id: BusId) => {
    const own = busName(id, {})
    const name = await promptDialog({
      title: `Rename “${busName(id, getSettings().busNames)}”`,
      message: `The bus's name in every song. Leave it empty for its usual name, “${own}”.`,
      defaultValue: busName(id, getSettings().busNames),
      placeholder: own,
      confirmLabel: 'Rename',
      allowEmpty: true,
    })
    if (name === null) return
    const { [id]: _, ...rest } = getSettings().busNames
    const clean = name.trim().slice(0, 40)
    setSetting('busNames', !clean || clean === own ? rest : { ...rest, [id]: clean })
  }

  /** A bus's output (Settings ▸ Buses). */
  const outputMenu = (id: BusId, current: Bus | null): MenuEntry[] => [
    state.autoPan
      ? { label: 'Output', onClick: () => void busSettingsLocked() }
      : {
          label: 'Output',
          submenu: busOptions(state.outputCount).map((b) => ({
            label: `${b === current ? '✓ ' : ''}${busLabel(b)}`,
            onClick: () => setSetting('busOutputs', { ...getSettings().busOutputs, [id]: b }),
          })),
        },
    { label: 'Buses…', onClick: () => p.onRouting('buses') },
  ]

  /** The bus a track goes to (Settings ▸ Tracks): for this track name in every song. */
  const trackMenu = (name: string, current: BusId | null): MenuEntry[] => [
    {
      label: 'Bus',
      submenu: TRACK_BUSES.map((b) => ({
        label: `${b.id === current ? '✓ ' : ''}${busName(b.id, settings.busNames)}`,
        onClick: () => {
          const rest = withoutEntry(getSettings().trackBuses, name)
          setSetting('trackBuses', b.id === defaultTrackBus(name) ? rest : { ...rest, [name]: b.id })
        },
      })),
    },
    { label: 'Tracks…', onClick: () => p.onRouting('tracks') },
  ]

  /** A fader's name: as renamed, else its own. Tracks are renamed by name (every song), other channels by id. */
  const nameKey = sideKey
  const labelOf = (c: EngineState['channels'][number]) => entryOf(settings.trackNames, nameKey(c))?.trim() || c.name
  const renameChannel = async (c: EngineState['channels'][number]) => {
    const name = await promptDialog({
      title: `Rename “${labelOf(c)}”`,
      message:
        c.group === 'stem'
          ? `Shown for the “${c.name}” track in every song. Its bus stays the same. Leave it empty for its own name.`
          : `Leave it empty for its own name, “${c.name}”.`,
      defaultValue: labelOf(c),
      placeholder: c.name,
      confirmLabel: 'Rename',
      allowEmpty: true,
    })
    if (name === null) return
    const key = nameKey(c)
    const rest = withoutEntry(getSettings().trackNames, key)
    const clean = name.trim().slice(0, 40)
    setSetting('trackNames', !clean || clean === c.name ? rest : { ...rest, [key]: clean })
  }
  const renameItems = (c: EngineState['channels'][number]): MenuEntry[] => [
    'separator',
    { label: 'Rename…', onClick: () => void renameChannel(c) },
    ...(labelOf(c) !== c.name
      ? [
          {
            label: `Use Its Own Name (“${c.name}”)`,
            onClick: () => {
              const rest = withoutEntry(getSettings().trackNames, nameKey(c))
              setSetting('trackNames', rest)
            },
          },
        ]
      : []),
  ]

  const channelStrip = (c: EngineState['channels'][number], className = '', extra: Partial<StripProps> = {}) => {
    const set = (patch: Partial<ChannelSettings>) => engine.setChannel(c.id, patch)
    const s = c.settings
    // A muted bus shows its tracks muted too.
    const busMuted =
      c.busGroup === 'click'
        ? !!state.channels.find((x) => x.id === 'click')?.settings.mute
        : !!c.busGroup && !!state.groups.find((g) => g.id === c.busGroup)?.settings.mute
    return (
      <Strip
        key={c.id}
        id={c.id}
        name={labelOf(c)}
        ownName={c.name}
        className={`${c.group} ${className} ${busMuted ? 'bus-muted' : ''}`}
        volume={s.volume}
        mute={s.mute}
        solo={s.solo}
        onVolume={(v) => set({ volume: v })}
        onMute={() => set({ mute: !s.mute })}
        onSolo={() => set({ solo: !s.solo })}
        meter={meter(c.group === 'click' && c.id !== 'cues' ? () => clickMeter(engine, c.id) : () => engine.meter(c.id))}
        route={routeTag(c.output, c.side)}
        menu={() => [
          // The Cue, muted for a song with its own Guide track: as its name does.
          c.id === 'cues' && state.guideTrack
            ? state.cueGuided
              ? {
                  label: 'Play Over the Guide Track',
                  onClick: () => {
                    engine.setCuesOverGuide(true)
                    if (s.mute) set({ mute: false })
                  },
                }
              : { label: 'Mute for the Guide Track', onClick: () => engine.setCuesOverGuide(false) }
            : { label: s.mute ? 'Unmute' : 'Mute', onClick: () => set({ mute: !s.mute }) },
          { label: s.solo ? 'Unsolo' : 'Solo', onClick: () => set({ solo: !s.solo }) },
          { label: 'Reset Volume', onClick: () => engine.resetVolume(c.id) },
          ...(c.group === 'stem' ? (['separator', ...trackMenu(c.name, c.busGroup), busColorEntry(c.busGroup ?? 'aux')] as MenuEntry[]) : []),
          ...(c.id === 'click' ? (['separator', ...outputMenu('click', c.output)] as MenuEntry[]) : []),
          ...(c.group === 'stem' || c.id === 'click' || c.id === 'cues' ? (['separator', sideMenu(sideKey(c), usualFor(c))] as MenuEntry[]) : []),
          ...renameItems(c),
        ]}
        {...extra}
      />
    )
  }

  // A song playing its own click stem shows that instead of the generated click's parts.
  const generated = new Set(['accent', 'q', 'e', 's'])
  const clickBus = state.channels.find((c) => c.id === 'click')
  const clickParts = state.channels.filter((c) => c.group === 'click' && c.id !== 'click' && c.id !== 'cues' && !(state.audioClick && generated.has(c.id)))
  // The spoken cues have a strip of their own beside the Click, while Guide Cue Language is on.
  const cueChannel = state.channels.find((c) => c.id === 'cues')
  // A song with its own Guide track mutes the Cue (it would talk over the guide): tapping the name
  // lets the cues play over it, for this song.
  const cueExtra = (c: EngineState['channels'][number]): Partial<StripProps> => {
    if (!state.guideTrack) return {}
    const over = !state.cueGuided
    return {
      mute: c.settings.mute || state.cueGuided,
      className: `click cue ${state.cueGuided ? 'guided' : ''}`,
      title: state.cueGuided
        ? 'Cue: muted, because this song has its own Guide track. Click the name to hear the cues over it.'
        : `Cue: playing over this song's Guide track${c.settings.mute ? ' (muted)' : ''}. Click the name to mute it again.`,
      onMute: () => {
        if (state.cueGuided) {
          engine.setCuesOverGuide(true)
          if (c.settings.mute) engine.setChannel(c.id, { mute: false })
        } else if (over) engine.setCuesOverGuide(false)
      },
    }
  }
  const cueStrip =
    cueChannel && settings.cueLanguage !== 'off' ? (
      <div className="strip-group cue-group">{channelStrip(cueChannel, 'cue', cueExtra(cueChannel))}</div>
    ) : null
  // With Auto Pan on, the tracks that go to the in-ears (the guide) sit next to the click.
  const inEar = (c: EngineState['channels'][number]) => state.autoPan && c.output === 'mono:0'
  const stems = state.channels
    .filter((c) => c.group === 'stem' && (settings.referenceTrack || !c.reference))
    .sort((a, b) => Number(inEar(b)) - Number(inEar(a)))
  const empty = <div className="empty">{engine.currentSong ? 'Loading stems…' : 'No song loaded'}</div>

  const clickStrip = clickBus && (
    <div className={`strip-group click-group ${clickOpen ? 'open' : ''}`}>
      {channelStrip(clickBus, '', {
        expand: { open: clickOpen, toggle: () => setClickOpen(!clickOpen), label: 'the click parts' },
      })}
      {clickOpen && <div className="strip-sub">{clickParts.map((c) => channelStrip(c, 'sub'))}</div>}
    </div>
  )
  const clickAndCue = (
    <>
      {clickStrip}
      {cueStrip}
    </>
  )

  let main: JSX.Element
  if (view === 'pad') {
    // The card shows what plays: the song's own pad if it has one, else the default.
    const playing = p.songPad ?? p.padSound
    const builtIn = PAD_SOUNDS.find((s) => s.id === playing)
    const imported = p.importedPads.find((x) => x.id === playing)
    const sound = imported
      ? {
          name: imported.name,
          by: `Imported · ${new Set(imported.files.map((f) => f.key ?? 'C')).size} of 12 keys`,
          hue: [...imported.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7),
        }
      : { name: (builtIn ?? PAD_SOUNDS[0]).name, by: 'Player', hue: (builtIn ?? PAD_SOUNDS[0]).hue }
    if (p.songPad) sound.by = `This song’s pad (Song Settings) · ${sound.by}`
    const soundMenu = (): MenuEntry[] => {
      const item = (id: string, name: string): MenuEntry => ({
        label: `${id === p.padSound ? '✓ ' : ''}${name}`,
        onClick: () => p.setPadSound(id),
      })
      const entries: MenuEntry[] = PAD_SOUNDS.map((s) => item(s.id, s.name))
      if (p.importedPads.length) entries.push('separator', ...p.importedPads.map((x) => item(x.id, x.name)))
      entries.push(
        'separator',
        { label: `${p.autoPad ? '✓ ' : ''}Pad On When a Song Starts`, onClick: () => p.setAutoPad(!p.autoPad) },
        { label: `${p.padFollow ? '✓ ' : ''}Follow Song Key`, onClick: () => p.setPadFollow(!p.padFollow) },
        { label: 'Import Pads…', onClick: p.onImportPads },
      )
      if (imported && p.onDeletePad) entries.push({ label: `Delete “${imported.name}”…`, danger: true, onClick: () => p.onDeletePad!(imported) })
      return entries
    }
    main = (
      <div className="mixer-strips pad-view">
        <div className="strip-group">
          <Strip
            id="pad"
            name="Pad"
            className="pad"
            volume={padVolume}
            mute={false}
            onVolume={(v) => {
              setPadVolume(v)
              pad.setVolume(v)
            }}
            onMute={() => p.setPadOn(!p.padOn)}
            meter={meter(() => pad.meter())}
            nameExtra={
              <svg className={`pad-play ${p.padOn ? 'on' : ''}`} viewBox="0 0 24 24" aria-label={p.padOn ? 'Pad on' : 'Pad off'}>
                <path d="M8 5v14l11-7z" />
              </svg>
            }
          />
        </div>
        <div className="pad-main">
          <div className="pad-top">
            <button
              className="pad-sound"
              title="Choose the pad sound"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                showContextMenu({ clientX: r.right - 240, clientY: r.bottom + 4, preventDefault() {} }, soundMenu())
              }}
            >
              <span className="pad-art" style={{ ['--h' as string]: sound.hue }} />
              <span className="pad-sound-text">
                <b>{sound.name}</b>
                <span>
                  {sound.by}
                  {p.autoPad ? ' · on with each song' : p.padFollow ? ' · follows the song’s key' : ''}
                </span>
              </span>
              <svg className="pad-chevron" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
            <button className="pad-import" onClick={p.onImportPads} title="Import pads: zips of WAV files, one per key">
              IMPORT
            </button>
          </div>
          <div className="pad-keys">
            {PAD_ROWS.flat().map((k) => {
              const active = p.padOn && k === p.padKey
              return (
                <button
                  key={k}
                  className={`pad-key ${active ? 'active' : ''} ${k === p.padKey ? 'current' : ''}`}
                  onClick={() => (active ? p.setPadOn(false) : p.playPadKey(k))}
                  title={active ? `Stop the pad` : `Play the pad in ${k}`}
                >
                  {k}
                </button>
              )
            })}
          </div>
        </div>
      </div>
    )
  } else if (view === 'buses') {
    const setGroup = (id: BusId, patch: Partial<GroupSettings>) => engine.setGroup(id, patch)
    const onClickBus = stems.filter((c) => c.busGroup === 'click')
    main = (
      <div className="mixer-strips buses-view">
        {clickBus && (
          // The Click bus: the click, and any track routed to it (a reference, say), behind its ›.
          <div
            className={`strip-group click-group ${onClickBus.length && openBuses.has('click') ? 'open' : ''}`}
            style={{ ['--bus-color' as string]: onDark(busColor('click', settings.busColors)) }}
          >
            {channelStrip(
              clickBus,
              'bus',
              onClickBus.length
                ? {
                    expand: {
                      open: openBuses.has('click'),
                      label: onClickBus.length === 1 ? 'its track' : `its ${onClickBus.length} tracks`,
                      toggle: () => {
                        const next = new Set(openBuses)
                        if (!next.delete('click')) next.add('click')
                        setOpenBuses(next)
                      },
                    },
                  }
                : {},
            )}
            {onClickBus.length > 0 && openBuses.has('click') && (
              <div className="strip-sub">{onClickBus.map((c) => channelStrip(c, 'sub'))}</div>
            )}
          </div>
        )}
        {cueStrip}
        {state.groups.length ? (
          <div className="strip-group stem-group">
            {state.groups.map((g) => {
              const open = openBuses.has(g.id)
              const name = busName(g.id, settings.busNames, true)
              const members = g.members
                .map((id) => state.channels.find((c) => c.id === id)!)
                .filter((c) => c && (settings.referenceTrack || !c.reference))
              return (
                <div
                  key={g.id}
                  className={`bus-wrap ${open ? 'open' : ''}`}
                  style={{ ['--bus-color' as string]: onDark(busColor(g.id, settings.busColors)) }}
                >
                  <Strip
                    id={`bus:${g.id}`}
                    name={name}
                    className="stem bus"
                    cyan
                    volume={g.settings.volume}
                    mute={g.settings.mute}
                    solo={g.settings.solo}
                    onVolume={(v) => setGroup(g.id, { volume: v })}
                    onMute={() => setGroup(g.id, { mute: !g.settings.mute })}
                    onSolo={() => setGroup(g.id, { solo: !g.settings.solo })}
                    meter={meter(() => engine.groupMeter(g.id))}
                    route={routeTag(g.output, g.side)}
                    expand={{
                      open,
                      label: members.length === 1 ? 'its track' : `its ${members.length} tracks`,
                      toggle: () => {
                        const next = new Set(openBuses)
                        if (open) next.delete(g.id)
                        else next.add(g.id)
                        setOpenBuses(next)
                      },
                    }}
                    menu={() => [
                      { label: g.settings.mute ? 'Unmute' : 'Mute', onClick: () => setGroup(g.id, { mute: !g.settings.mute }) },
                      { label: g.settings.solo ? 'Unsolo' : 'Solo', onClick: () => setGroup(g.id, { solo: !g.settings.solo }) },
                      { label: 'Reset Volume', onClick: () => setGroup(g.id, { volume: 0.75 }) },
                      'separator',
                      ...outputMenu(g.id, g.output),
                      sideMenu(`bus:${g.id}`, usualForBus(g.id)),
                      'separator',
                      busColorEntry(g.id, 'Color'),
                      { label: 'Rename…', onClick: () => void renameBus(g.id) },
                    ]}
                  />
                  {open && <div className="strip-sub">{members.map((c) => channelStrip(c, 'sub'))}</div>}
                </div>
              )
            })}
          </div>
        ) : (
          empty
        )}
      </div>
    )
  } else {
    // The tracks side by side by bus, in the buses' order (Drums, Percussion, Loops, Bass…), each
    // bus under a band in its colour; within a bus, in the song's own order.
    const blocks: { id: BusId; tracks: typeof stems }[] = []
    for (const c of stems) {
      const id = c.busGroup ?? 'aux'
      const block = blocks.find((b) => b.id === id)
      if (block) block.tracks.push(c)
      else blocks.push({ id, tracks: [c] })
    }
    const order = (id: BusId) => BUSES.findIndex((b) => b.id === id)
    blocks.sort((a, b) => order(a.id) - order(b.id))
    const blockMenu = (id: BusId): MenuEntry[] => [
      busColorEntry(id, 'Color'),
      'separator',
      { label: 'Rename Bus…', onClick: () => void renameBus(id) },
      { label: 'Buses…', onClick: () => p.onRouting('buses') },
    ]
    main = (
      <div className="mixer-strips">
        {clickAndCue}
        {stems.length ? (
          <div className="strip-group stem-group by-bus">
            {blocks.map((b) => {
              const name = busName(b.id, settings.busNames)
              return (
                <div key={b.id} className="bus-block" style={{ ['--bus-color' as string]: onDark(busColor(b.id, settings.busColors)) }}>
                  <button
                    className="bus-block-head"
                    title={`${name} bus: ${b.tracks.length} track${b.tracks.length === 1 ? '' : 's'}. Click for its color and name.`}
                    onClick={(e) => showContextMenu(e, blockMenu(b.id))}
                    onContextMenu={(e) => {
                      e.stopPropagation()
                      showContextMenu(e, blockMenu(b.id))
                    }}
                  >
                    <span className="bus-block-name">{busName(b.id, settings.busNames, b.tracks.length === 1)}</span>
                  </button>
                  <div className="bus-block-strips">{b.tracks.map((c) => channelStrip(c))}</div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="strip-group stem-group">{empty}</div>
        )}
      </div>
    )
  }

  // The loop buttons light while that kind of loop is on, and act on the section under the playhead.
  const loopButton = (mode: LoopMode, label: string, icon: JSX.Element) => {
    const on = state.loop?.mode === mode
    return (
      <button
        className={`side-icon ${on ? 'on' : ''}`}
        disabled={!song?.sections.length}
        onClick={() => {
          if (!song?.sections.length) return
          if (on) engine.setLoop(null)
          else engine.setLoop(song.sections[sectionIndexAt(song, engine.position)].id, mode)
        }}
        title={`${label} (${mode === 'forever' ? 'L' : '⇧L'})`}
        aria-pressed={on}
      >
        {icon}
      </button>
    )
  }

  return (
    <div className={`mixer view-${view}`}>
      {main}
      <div className="mixer-side">
        <button className={`side-icon ${view === 'mixer' ? 'on' : ''}`} onClick={() => setView('mixer')} title="Mixer" aria-pressed={view === 'mixer'}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 4v16M12 4v16M18 4v16" />
            <path className="knob" d="M3.5 14h5M9.5 8h5M15.5 12h5" />
          </svg>
        </button>
        <button className={view === 'buses' ? 'on' : ''} onClick={() => setView(view === 'buses' ? 'mixer' : 'buses')} aria-pressed={view === 'buses'}>
          Buses
        </button>
        <button
          className={`${view === 'pad' ? 'on' : ''} ${p.padOn ? 'lit' : ''}`}
          onClick={() => setView(view === 'pad' ? 'mixer' : 'pad')}
          aria-pressed={view === 'pad'}
        >
          Pad Player
        </button>
        <button
          className={engine.midiMuted ? 'warn' : ''}
          onClick={() => engine.setMidiMuted(!engine.midiMuted)}
          disabled={!state.midiOut}
          title={
            !state.midiOut
              ? 'MIDI Out is off in Settings'
              : engine.midiAvailable
                ? 'Stop sending MIDI start/stop/program changes'
                : 'No MIDI outputs detected'
          }
          aria-pressed={engine.midiMuted}
        >
          Mute MIDI
        </button>
        {loopButton('once', 'Repeat this section once', <LoopOnceIcon />)}
        {loopButton('forever', 'Repeat this section until turned off', <LoopForeverIcon />)}
      </div>
      <div
        className="strip master"
        // Right-click the Master strip to set up the console faders (desktop only).
        onContextMenu={consoleState ? (e) => showContextMenu(e, consoleMenu(consoleState)) : undefined}
      >
        {view === 'pad' ? (
          <span className="btn-solo placeholder" />
        ) : (
          <button
            className="btn-solo btn-reset"
            title={view === 'buses' ? 'Reset the buses to their default level, for this song' : 'Reset the tracks to their default level, for this song'}
            aria-label={view === 'buses' ? 'Reset bus volumes' : 'Reset track volumes'}
            onClick={async () => {
              const which = view === 'buses' ? 'buses' : 'tracks'
              const ok = await confirmDialog({
                title: which === 'buses' ? 'Reset the bus volumes?' : 'Reset the track volumes?',
                message: `Every ${which === 'buses' ? 'bus' : 'track'} fader${song ? ` in “${song.title}”` : ''} goes back to its default level. Mutes stay as they are.`,
                confirmLabel: 'Reset',
              })
              if (ok) engine.resetVolumes(which)
            }}
          >
            ↺
          </button>
        )}
        <div className="master-fader">
          <div className="master-meters">
            <div className="master-meter">
              <div className="fader-meter" ref={meter(() => engine.masterMeter(0))} />
            </div>
            <div className="master-meter">
              <div className="fader-meter" ref={meter(() => engine.masterMeter(1))} />
            </div>
          </div>
          <Fader label="Master volume" value={state.masterVolume} onChange={(v) => engine.setMasterVolume(v)} />
        </div>
        <div className="strip-name static">Master</div>
      </div>
      {consoleState && <ConsoleFaders s={consoleState} />}
    </div>
  )
}
