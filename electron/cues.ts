/**
 * Spoken section cues ("Chorus", "two, three, four") for section names Player has no recording of
 * (src/audio/guideCues.ts), made with the computer's own voices: `say` on a Mac (its Premium or
 * Enhanced voices when they're installed), the Windows speech voices, or espeak on Linux. Each phrase is rendered once per
 * language to a WAV in <userData>/cues/<language>/ and served as app://player/cues/<language>/<file>.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const CUE_LANGUAGES = ['en-female', 'en-male', 'es', 'pt', 'fr'] as const
export type CueLanguage = (typeof CUE_LANGUAGES)[number]

/**
 * Mac voices to try, best first; any voice of the language will do after these. Each name's
 * Premium, then Enhanced, download is taken over the voice it improves (System Settings ▸
 * Accessibility ▸ Spoken Content ▸ System Voice ▸ Manage Voices adds them).
 */
const MAC_VOICES: Record<CueLanguage, { names: string[]; locale: string }> = {
  'en-female': { names: ['Ava', 'Zoe', 'Allison', 'Samantha', 'Susan', 'Karen', 'Moira', 'Tessa', 'Serena', 'Kate'], locale: 'en' },
  'en-male': { names: ['Evan', 'Nathan', 'Tom', 'Alex', 'Daniel', 'Oliver', 'Aaron', 'Lee', 'Rishi'], locale: 'en' },
  es: { names: ['Mónica', 'Monica', 'Paulina', 'Marisol', 'Jorge', 'Juan', 'Diego'], locale: 'es' },
  pt: { names: ['Luciana', 'Fernanda', 'Joana', 'Felipe', 'Catarina'], locale: 'pt' },
  fr: { names: ['Audrey', 'Aurélie', 'Amélie', 'Amelie', 'Thomas'], locale: 'fr' },
}

/** Mac voices made for fun or effect, never used for cues ("Bad News", "Zarvox", the robotic Eloquence voices). */
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Good News|Hysterical|Jester|Junior|Kathy|Organ|Pipe Organ|Princess|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley)\b/

/** Premium beats Enhanced beats the plain voice. */
const quality = (name: string) => (/\(Premium\)/.test(name) ? 2 : /\(Enhanced\)/.test(name) ? 1 : 0)

const WIN_CULTURE: Record<CueLanguage, { culture: string; gender: string }> = {
  'en-female': { culture: 'en', gender: 'Female' },
  'en-male': { culture: 'en', gender: 'Male' },
  es: { culture: 'es', gender: '' },
  pt: { culture: 'pt', gender: '' },
  fr: { culture: 'fr', gender: '' },
}

const ESPEAK_VOICE: Record<CueLanguage, string> = { 'en-female': 'en+f3', 'en-male': 'en', es: 'es', pt: 'pt', fr: 'fr' }

const run = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout: 20000, env: { ...process.env, ...env }, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout))
      // What it said went wrong, not the whole command it was given.
      const said = String(stderr).trim().split('\n').pop()
      if (err.killed) err.message = `${cmd} didn’t answer`
      else if (said) err.message = said
      reject(err)
    }),
  )

let macVoiceList: { name: string; locale: string }[] | null = null

export async function macVoice(lang: CueLanguage): Promise<string> {
  if (!macVoiceList) {
    const out = await run('say', ['-v', '?'])
    macVoiceList = out
      .split('\n')
      .map((l) => /^(.+?)\s{2,}([a-z]{2,3}[_-][A-Za-z]{2,})/.exec(l))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ name: m[1].trim(), locale: m[2] }))
  }
  const want = MAC_VOICES[lang]
  const usable = macVoiceList.filter((v) => v.locale.startsWith(want.locale) && !NOVELTY.test(v.name))
  // The named voices (the right kind: a male one for "English - Male"), the best download first
  // ("Ava (Premium)" over "Samantha"), then in their order; then any other voice of the language.
  const base = (name: string) => name.replace(/\s*\((Premium|Enhanced)\)$/, '')
  const rank = (v: { name: string }) => {
    const i = want.names.indexOf(base(v.name))
    return [i < 0 ? 1 : 0, -quality(v.name), i < 0 ? 0 : i] as const
  }
  const best = [...usable].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2]
  })[0]
  if (!best) throw new Error(`there's no ${want.locale} voice on this Mac (add one in System Settings ▸ Accessibility ▸ Spoken Content)`)
  return best.name
}

const WIN_SCRIPT = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like ($env:CUE_CULTURE + '*') -and ($env:CUE_GENDER -eq '' -or $_.VoiceInfo.Gender.ToString() -eq $env:CUE_GENDER) } | Select-Object -First 1
if (-not $v) { $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like ($env:CUE_CULTURE + '*') } | Select-Object -First 1 }
if (-not $v) { exit 3 }
$s.SelectVoice($v.VoiceInfo.Name)
$s.SetOutputToWaveFile($env:CUE_OUT)
$s.Speak($env:CUE_TEXT)
$s.Dispose()
`

async function speak(lang: CueLanguage, text: string, out: string) {
  if (process.platform === 'darwin') {
    await run('say', ['-v', await macVoice(lang), '-o', out, '--file-format=WAVE', '--data-format=LEI16@44100', text])
  } else if (process.platform === 'win32') {
    const { culture, gender } = WIN_CULTURE[lang]
    try {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT], {
        CUE_TEXT: text,
        CUE_OUT: out,
        CUE_CULTURE: culture,
        CUE_GENDER: gender,
      })
    } catch (e) {
      if ((e as { code?: number }).code === 3) throw new Error(`there's no ${culture} speech voice installed (Windows Settings ▸ Time & language ▸ Speech)`)
      throw e
    }
  } else {
    try {
      await run('espeak-ng', ['-v', ESPEAK_VOICE[lang], '-w', out, text])
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      try {
        await run('espeak', ['-v', ESPEAK_VOICE[lang], '-w', out, text])
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('spoken cues need espeak-ng (install it with your package manager)')
        throw e2
      }
    }
  }
}

/** A short, plain phrase: what a cue may say. (A dash before it would be an option to the voice.) */
export function cleanPhrase(p: unknown): string | null {
  if (typeof p !== 'string') return null
  const s = p.replace(/[\u0000-\u001f]/g, ' ').replace(/^[\s-]+/, '').slice(0, 60).trim()
  return s || null
}

/** The WAVs being made now: asked for again meanwhile (the song was edited), each is still made once. */
const making = new Map<string, Promise<void>>()

/** Makes a phrase's WAV, unless it's there. */
function make(lang: CueLanguage, text: string, out: string): Promise<void> {
  let busy = making.get(out)
  if (!busy) {
    busy = (async () => {
      const there = await fs.stat(out).then((s) => s.size > 44, () => false)
      if (there) return
      const tmp = `${out}.${process.pid}.tmp.wav`
      try {
        await speak(lang, text, tmp)
        await fs.rename(tmp, out)
      } catch (e) {
        await fs.rm(tmp, { force: true })
        throw e
      }
    })().finally(() => making.delete(out))
    making.set(out, busy)
  }
  return busy
}

/**
 * Makes (or finds) a WAV for each phrase in the language's voice. Resolves to the file name of
 * each, in <root>/<language>/, and what went wrong with any it couldn't make: the others still are.
 */
export async function renderCues(
  root: string,
  lang: CueLanguage,
  phrases: unknown[],
): Promise<{ files: Record<string, string>; problem: string | null }> {
  const dir = path.join(root, lang)
  await fs.mkdir(dir, { recursive: true })
  const files: Record<string, string> = {}
  let problem: string | null = null
  let failed = 0
  for (const phrase of phrases) {
    const text = cleanPhrase(phrase)
    if (!text) continue
    // v2: better voices chosen, at 44.1 kHz (made again rather than reusing the old ones).
    const file = `${createHash('sha1').update(`v2\n${lang}\n${text}`).digest('hex').slice(0, 20)}.wav`
    try {
      await make(lang, text, path.join(dir, file))
      files[phrase as string] = file
    } catch (e) {
      problem ??= (e as Error).message
      // Two that failed and none that didn't: there's no voice, and the rest would go the same way.
      if (++failed > 1 && !Object.keys(files).length) break
    }
  }
  return { files, problem }
}
