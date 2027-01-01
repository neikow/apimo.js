/**
 * Checks that the published package works in plain Node, without a bundler.
 *
 * Installs the tarball in an empty project, then loads it with both `import`
 * and `require`. Packs the current build when no tarball is given.
 *
 * Usage: node scripts/test-package.mjs [tarball]
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'

const project = mkdtempSync(join(tmpdir(), 'apimo-package-'))
function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

try {
  let tarball = process.argv[2] && resolve(process.argv[2])
  if (!tarball) {
    const output = run('npm', [
      'pack',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      project,
    ])
    // An array up to npm 11, an object keyed by package name from npm 12.
    const [{ filename }] = Object.values(JSON.parse(output))
    tarball = join(project, filename)
  }

  writeFileSync(join(project, 'package.json'), '{ "private": true }')
  run('npm', [
    'install',
    '--no-audit',
    '--no-fund',
    tarball,
  ], project)

  const check = `new Apimo('1', 'token')`
  run('node', ['--input-type=module', '-e', `import { Apimo } from 'apimo.js'; ${check}`], project)
  run('node', ['--input-type=commonjs', '-e', `const { Apimo } = require('apimo.js'); ${check}`], project)
  console.info('The package can be imported and required.')
}
finally {
  rmSync(project, { recursive: true, force: true })
}
