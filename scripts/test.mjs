// Runs the tests in test/: bundled with esbuild, as the app is, then run by Node's own test runner.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const names = fs.readdirSync('test').filter((f) => f.endsWith('.test.ts'))
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'player-test-'))
try {
  await build({
    entryPoints: names.map((f) => path.join('test', f)),
    outdir: out,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: 'inline',
    logLevel: 'warning',
  })
  const files = names.map((f) => path.join(out, f.replace(/\.ts$/, '.cjs')))
  const { status } = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...files], { stdio: 'inherit' })
  process.exitCode = status ?? 1
} finally {
  fs.rmSync(out, { recursive: true, force: true })
}
