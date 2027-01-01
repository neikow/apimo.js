import { describe, expect, it } from 'vitest'
import { addChangelogEntry, findBlocker, findFixes, minimumVersion, nextPatch } from './security-release.mjs'

const advisory = { ghsa_id: 'GHSA-aaaa-bbbb-cccc' }
const changelog = '# Changelog\n\n## Unreleased\n\n## 1.0.0 — 2026-01-01\n'

describe('security release', () => {
  it('reads the lowest version a range allows', () => {
    expect(minimumVersion('^4.3.6')).toBe('4.3.6')
    expect(minimumVersion('~4.3.6')).toBe('4.3.6')
    expect(() => minimumVersion('>=4 <6')).toThrow('Unsupported')
  })

  it('reports only advisories the new range fixes', async () => {
    const lookup = async (_name, version) => version === '1.0.0'
      ? [
          advisory,
          { ghsa_id: 'GHSA-open' },
        ]
      : [
          { ghsa_id: 'GHSA-open' },
        ]
    expect(await findFixes({ a: '^1.0.0', b: '^1.0.0' }, { a: '^1.0.1', b: '^1.0.0' }, lookup))
      .toEqual([
        {
          name: 'a',
          from: '^1.0.0',
          to: '^1.0.1',
          advisories: [advisory],
        },
      ])
  })

  it('ignores updates that fix no advisory', async () => {
    expect(await findFixes({ a: '^1.0.0' }, { a: '^1.1.0' }, async () => [])).toEqual([])
  })

  it('blocks releases that are not a plain dependency patch', () => {
    const base = {
      released: { a: '^1.0.0' },
      current: { a: '^1.0.1' },
      changelog,
      sourceChanged: false,
    }
    expect(findBlocker(base)).toBeUndefined()
    expect(findBlocker({ ...base, sourceChanged: true })).toContain('source')
    expect(findBlocker({
      ...base,
      current: { a: '^2.0.0' },
    })).toContain('major')
    expect(findBlocker({ ...base, current: {} })).toContain('removed')
    expect(findBlocker({
      ...base,
      changelog: changelog.replace('Unreleased\n', 'Unreleased\n\n- New\n'),
    })).toContain('unreleased')
  })

  it('writes the version and changelog entry', () => {
    expect(nextPatch('3.0.9')).toBe('3.0.10')
    expect(addChangelogEntry(changelog, '1.0.1', '2026-01-02', [
      {
        name: 'a',
        from: '^1.0.0',
        to: '^1.0.1',
        advisories: [advisory],
      },
    ]))
      .toBe('# Changelog\n\n## Unreleased\n\n## 1.0.1 — 2026-01-02\n\n### Security\n\n- Raised `a` from `^1.0.0` to `^1.0.1` ([GHSA-aaaa-bbbb-cccc](https://github.com/advisories/GHSA-aaaa-bbbb-cccc)).\n\n## 1.0.0 — 2026-01-01\n')
  })
})
