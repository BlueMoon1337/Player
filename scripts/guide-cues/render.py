"""Renders Player's recorded guide cues with Kokoro: trimmed, faded, loudness-matched, FLAC.

    render.py <model folder> <phrases.json> <out: public/guide-cues>
"""
import hashlib, json, os, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

VOICES = {  # cue language → (Kokoro voice, Kokoro language)
    'en-female': ('af_heart', 'en-us'),
    'en-male': ('am_michael', 'en-us'),
    'es': ('ef_dora', 'es'),
    'pt': ('pf_dora', 'pt-br'),
}
# How fast each kind is said: section names a little quicker than Kokoro's reading pace, and the
# count words brisk, as a count is called (a count word has to fit in a beat at fast tempos).
SPEED = {'names': 1.05, 'counts': 1.15}
TARGET_RMS = 10 ** (-20 / 20)   # voiced part at -20 dBFS
PEAK = 10 ** (-1 / 20)          # never above -1 dBFS

def norm(p):
    return ' '.join(p.lower().replace('-', ' ').split())

def tidy(y, sr):
    peak = np.abs(y).max() or 1.0
    loud = np.nonzero(np.abs(y) > peak * 10 ** (-40 / 20))[0]
    a = max(0, loud[0] - int(0.004 * sr))        # 4 ms before the first sound
    # The end: 60 ms after the last sound (the tail of the word). A short burst after the phrase has
    # gone quiet (a breath or click: "uno" heard as "unos") is left out: one no longer than 80 ms,
    # after at least 40 ms 30 dB down, at the very end.
    w = int(0.01 * sr)
    env = np.array([np.sqrt(np.mean(y[i:i + w] ** 2)) for i in range(0, len(y) - w, w)])
    level = 20 * np.log10(env / (env.max() or 1) + 1e-9)
    last = len(y) - 1
    voiced = np.nonzero(level > -30)[0]
    if len(voiced) > 1:
        runs = np.split(voiced, np.nonzero(np.diff(voiced) > 1)[0] + 1)
        if len(runs) > 1 and len(runs[-1]) <= 8 and runs[-1][0] - runs[-2][-1] > 4:
            last = (runs[-2][-1] + 1) * w
            loud = loud[loud < last]
    b = min(len(y), loud[-1] + int(0.06 * sr))
    y = y[a:b].astype(np.float32).copy()
    fi, fo = int(0.003 * sr), int(0.03 * sr)
    y[:fi] *= np.linspace(0, 1, fi)
    y[-fo:] *= np.linspace(1, 0, fo)
    voiced = y[np.abs(y) > np.abs(y).max() * 0.1]
    rms = np.sqrt(np.mean(voiced ** 2)) or 1.0
    g = min(TARGET_RMS / rms, PEAK / np.abs(y).max())
    return y * g

def main(MODEL, PHRASES, OUT):
    k = Kokoro(f'{MODEL}/kokoro-v1.0.onnx', f'{MODEL}/voices-v1.0.bin')
    phrases = json.load(open(PHRASES))
    index = {'version': 1, 'voices': {}, 'phrases': {}}
    for lang, kinds in phrases.items():
        voice, klang = VOICES[lang]
        index['voices'][lang] = f'Kokoro {voice}'
        os.makedirs(f'{OUT}/{lang}', exist_ok=True)
        table = index['phrases'][lang] = {}
        for kind, items in kinds.items():
            for p in items:
                y, sr = k.create(p + '.', voice=voice, speed=SPEED[kind], lang=klang)
                y = tidy(np.asarray(y), sr)
                # FLAC, lossless: Opus (tried at 40 and 64 kbit/s) added a hiss that made "five" sound like "fives".
                name = hashlib.sha1(norm(p).encode()).hexdigest()[:12]
                sf.write(f'{OUT}/{lang}/{name}.flac', y, sr, format='FLAC', subtype='PCM_16')
                table[norm(p)] = f'{name}.flac'
        print(lang, len(table), flush=True)
    json.dump(index, open(f'{OUT}/index.json', 'w'), ensure_ascii=False, indent=1, sort_keys=True)


if __name__ == '__main__':
    main(*sys.argv[1:4])
