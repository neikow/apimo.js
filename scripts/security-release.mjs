/**
 * Prepares a patch release when the last one allows vulnerable runtime
 * dependencies and the current package.json no longer does.
 *
 * Compares the lowest version each `dependencies` range allows, in the tag of
 * the current version and in the working tree, against GitHub's advisories.
 * When a release is due, bumps package.json, updates CHANGELOG.md and writes the
 * `version` step output. Fails when the release needs a human.
 *
 * Usage: node scripts/security-release.mjs
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const RANGE = /^[\^~]?(\d+\.\d+\.\d+)$/
const UNRELEASED = /^## Unreleased\n([\s\S]*?)(?=^## )/m

export function minimumVersion(range) {
  const match = RANGE.exec(range)
  if (!match)
    throw new Error(`Unsupported dependency range: ${range}`)
  return match[1]
}

/** Lists the advisories that affect the released ranges but not the current ones. */
export async function findFixes(released, current, fetchAdvisories) {
  const fixes = []
  for (const [name, from] of Object.entries(released)) {
    const to = current[name]
    if (from === to)
      continue
    const before = await fetchAdvisories(name, minimumVersion(from))
    const after = to
      ? await fetchAdvisories(name, minimumVersion(to))
      : []
    const remaining = new Set(after.map(advisory => advisory.ghsa_id))
    const advisories = before.filter(advisory => !remaining.has(advisory.ghsa_id))
    if (advisories.length > 0)
      fixes.push({ name, from, to, advisories })
  }
  return fixes
}

export function nextPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

/** Explains why the changes since the last release cannot ship as a patch, if so. */
export function findBlocker({ released, current, changelog, sourceChanged }) {
  if (sourceChanged)
    return 'the source changed since the last release'
  if (UNRELEASED.exec(changelog)?.[1].trim() !== '')
    return 'the changelog has unreleased entries'
  for (const name of new Set([
    ...Object.keys(released),
    ...Object.keys(current),
  ])) {
    if (!released[name] || !current[name])
      return `${name} was added or removed`
    if (released[name] !== current[name] && minimumVersion(released[name]).split('.')[0] !== minimumVersion(current[name]).split('.')[0])
      return `${name} has a new major version`
  }
}

export function addChangelogEntry(changelog, version, date, fixes) {
  const lines = fixes.map(({ name, from, to, advisories }) => {
    const links = advisories.map(({ ghsa_id: id }) => `[${id}](https://github.com/advisories/${id})`)
    return `- Raised \`${name}\` from \`${from}\` to \`${to}\` (${links.join(', ')}).`
  })
  return changelog.replace('## Unreleased\n', () => `## Unreleased\n\n## ${version} — ${date}\n\n### Security\n\n${lines.join('\n')}\n`)
}

async function fetchAdvisories(name, version) {
  const query = new URLSearchParams({ ecosystem: 'npm', affects: `${name}@${version}`, per_page: '100' })
  const token = process.env.GITHUB_TOKEN
  const response = await fetch(`https://api.github.com/advisories?${query}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
  })
  if (!response.ok)
    throw new Error(`Advisory lookup for ${name}@${version} failed: HTTP ${response.status}`)
  return (await response.json()).filter(advisory => !advisory.withdrawn_at)
}

async function main() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
  const manifest = readFileSync('package.json', 'utf8')
  const { version, dependencies: current } = JSON.parse(manifest)
  const tag = `v${version}`

  if (!git('tag', '--list', tag).trim()) {
    console.info(`${tag} is not tagged yet: a release is already in progress.`)
    return
  }

  const { dependencies: released } = JSON.parse(git('show', `${tag}:package.json`))
  const fixes = await findFixes(released, current, fetchAdvisories)
  if (fixes.length === 0) {
    console.info(`No security fix to release since ${tag}.`)
    return
  }

  const changelog = readFileSync('CHANGELOG.md', 'utf8')
  const sourceChanged = git('diff', '--name-only', tag, '--', 'src', 'tsconfig.json').trim() !== ''
  const blocker = findBlocker({
    released,
    current,
    changelog,
    sourceChanged,
  })
  if (blocker)
    throw new Error(`Security fixes for ${fixes.map(fix => fix.name).join(', ')} need a manual release: ${blocker}.`)

  const next = nextPatch(version)
  const date = new Date().toISOString().slice(0, 10)
  writeFileSync('package.json', manifest.replace(`"version": "${version}"`, `"version": "${next}"`))
  writeFileSync('CHANGELOG.md', addChangelogEntry(changelog, next, date, fixes))
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${next}\n`)
  console.info(`Prepared ${next}.`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  })
}
