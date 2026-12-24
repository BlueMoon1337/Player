// What moves by itself while a song plays (the clock, the playhead, the meters) is drawn here: all
// of it in the same frame, and only while something does move. An open Player that's waiting for
// its next song looks a few times a second whether anything has changed, and otherwise rests.

import { useEffect, useRef, useState } from 'react'
import { getSettings } from '../settings'

/** Draws what has changed since the last time. Returns whether it's still moving. */
export type Draw = (now: number) => boolean

const drawings = new Set<Draw>()
let raf = 0
let timer = 0
/** Drawn every frame until then: something moved, was touched or changed a moment ago. */
let awakeUntil = 0

const AWAKE_MS = 400
/** Between looks while nothing moves. */
const REST_MS = 250
/** Between drawings with Settings ▸ Power Saver on: ten a second. */
const SAVING_MS = 100

function frame(now: number) {
  raf = 0
  for (const draw of [...drawings]) {
    try {
      if (draw(now)) awakeUntil = now + AWAKE_MS
    } catch (e) {
      // It stops until the next render, rather than failing again at every frame; the others go on.
      drawings.delete(draw)
      reportError(e)
    }
  }
  // (A drawing can have woken it already.)
  if (raf || !drawings.size) return
  const wait = now >= awakeUntil ? REST_MS : getSettings().powerSaver ? SAVING_MS : 0
  if (!wait) raf = requestAnimationFrame(frame)
  else
    timer = window.setTimeout(() => {
      timer = 0
      raf = requestAnimationFrame(frame)
    }, wait)
}

/** Something changed: it's drawn in the next frame. */
export function wake() {
  awakeUntil = performance.now() + AWAKE_MS
  if (raf || !drawings.size) return
  window.clearTimeout(timer)
  timer = 0
  raf = requestAnimationFrame(frame)
}

/** Draws with `draw` (the one from the latest render) for as long as the component is there. */
export function useFrames(draw: Draw) {
  const latest = useRef(draw)
  latest.current = draw
  const [run] = useState(() => (now: number) => latest.current(now))
  // Drawn again after a render, which may have changed what there is to draw (one that failed gets another try).
  useEffect(() => {
    drawings.add(run)
    wake()
  })
  useEffect(() => () => void drawings.delete(run), [run])
}
