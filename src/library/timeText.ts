/** Section start times as text, the way MultiTracks.com writes them. */

/** "04:18:462", as MultiTracks writes a section's start. */
export function formatStart(t: number): string {
  const ms = Math.round(Math.max(0, t) * 1000)
  const m = Math.floor(ms / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(ms % 1000).padStart(3, '0')}`
}

/** "4:18:462", "4:18.5", "258.462" (seconds), or with a comma, "4:18,5" → seconds; null if it isn't a time. */
export function parseStart(text: string): number | null {
  const t = text.trim().replace(/,(?=\d+$)/, '.')
  const m = /^(\d{1,3}):(\d{1,2})(?:[:.](\d{1,3}))?$/.exec(t)
  if (m) {
    if (Number(m[2]) > 59) return null
    return Number(m[1]) * 60 + Number(m[2]) + Number((m[3] ?? '0').padEnd(3, '0')) / 1000
  }
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null
}
