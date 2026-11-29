# Guide cues

Player's recorded guide cues (`public/guide-cues/`): the usual section names and the count words
in each Guide Cue Language, spoken by [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (an open
neural voice, Apache 2.0), through [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx).
Player plays these in place of the computer's voice wherever there's a recording
(`src/audio/guideCues.ts`); other section names are spoken by the computer (`electron/cues.ts`).

Each recording is cut to the word (so it starts on the beat), faded for a few milliseconds at each
end, brought to the same loudness (-20 dBFS while speaking) and saved as FLAC (Opus, tried at 40
and 64 kbit/s, added a hiss that made "five" sound like "fives"). Count words are said 15% faster
than Kokoro's reading pace, names 5%.

French isn't recorded: Kokoro's French voice wasn't understood well enough when checked, so French
cues stay with the computer's voice. In Spanish and Portuguese only the names Player translates
(and Intro, Instrumental, Solo, Coda) are recorded: an English name read by those voices was garbled.

To make them again (to add section names to `phrases.ts`, say):

```sh
python3 -m venv .venv-cues && .venv-cues/bin/pip install kokoro-onnx soundfile   # and espeak-ng (apt, brew)
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
npx esbuild scripts/guide-cues/phrases.ts --bundle --platform=node --log-level=warning | node > phrases.json
.venv-cues/bin/python scripts/guide-cues/render.py . phrases.json public/guide-cues
```

The voices: English female `af_heart`, English male `am_michael`, Spanish `ef_dora`, Portuguese
(Brazilian) `pf_dora`. Every recording was checked with Whisper (speech recognition), heard after
a spoken lead-in ("The next word is…") so a single word has context.
