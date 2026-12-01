/**
 * Discover the DSH installation a plugin author is working against, so the
 * catalog snapshot can be reported as current or stale instead of silently
 * drifting.
 *
 * Sources, in order of reliability:
 *
 * 1. `$DSH_INSTALL_DIR/package.json` — set by a profile-launched Harness.
 * 2. `$DSH_PROFILE_DIR/node_modules/@deepseek-ai/*` — profile-installed
 *    packages share the Harness release line, so their version is a good
 *    proxy when the main package is not unpacked beside the app.
 * 3. Nothing. Then the check reports that it could not determine a version
 *    rather than guessing.
 *
 * The catalog records the DSH version it was captured from. When the installed
 * version is newer, the catalog may be missing Services, and a warning that
 * names a Service as unknown could be wrong.
 */

import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const PROXY_PACKAGES = ['dsh-brand', 'dsh-sdk-protocol', 'dsh-tool-subagent']

async function readVersion(file) {
  try {
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

/**
 * Split a version into comparable parts. Prerelease ordering follows semver:
 * `0.2.1-rc.5` sorts before `0.2.1`.
 *
 * @param {string} version
 */
export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version ?? '')
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

/**
 * @returns {number} negative when a < b, 0 when equal, positive when a > b.
 */
export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key]
  }
  // A release outranks any prerelease of the same version.
  if (left.prerelease.length === 0 && right.prerelease.length > 0) return 1
  if (right.prerelease.length === 0 && left.prerelease.length > 0) return -1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i]
    const r = right.prerelease[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    const ln = Number(l)
    const rn = Number(r)
    const lNum = !Number.isNaN(ln)
    const rNum = !Number.isNaN(rn)
    if (lNum && rNum) {
      if (ln !== rn) return ln - rn
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1
    } else if (l !== r) {
      return l < r ? -1 : 1
    }
  }
  return 0
}

/**
 * Locate the DSH version behind the current environment.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {Promise<{version: string|null, source: string|null}>}
 */
export async function detectDshVersion(env = process.env) {
  const installDir = env.DSH_INSTALL_DIR
  if (installDir) {
    const direct = await readVersion(join(installDir, 'package.json'))
    if (direct) return { version: direct, source: `DSH_INSTALL_DIR (${installDir})` }
  }

  const profileDir = env.DSH_PROFILE_DIR
  if (profileDir) {
    const scope = join(profileDir, 'node_modules', '@deepseek-ai')
    if (existsSync(scope)) {
      let entries = []
      try {
        entries = await readdir(scope, { withFileTypes: true })
      } catch {
        entries = []
      }
      const names = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name))
      for (const proxy of PROXY_PACKAGES) {
        if (!names.has(proxy)) continue
        const version = await readVersion(join(scope, proxy, 'package.json'))
        if (version) {
          return { version, source: `${profileDir}/node_modules/@deepseek-ai/${proxy}` }
        }
      }
    }
  }

  return { version: null, source: null }
}

/**
 * Decide whether a catalog captured at `capturedFrom` is stale for `installed`.
 *
 * @param {string|null} installed Installed DSH version, or null when unknown.
 * @param {string|null} catalogVersion Version the catalog was captured from.
 * @returns {{state: 'current'|'stale'|'unknown', message: string}}
 */
export function compareCatalog(installed, catalogVersion) {
  if (!installed) {
    return {
      state: 'unknown',
      message: `could not determine the installed DSH version; the catalog was captured from ${catalogVersion ?? 'an unknown release'}`,
    }
  }
  if (!catalogVersion) {
    return { state: 'unknown', message: 'the catalog does not record the release it came from' }
  }
  const order = compareVersions(installed, catalogVersion)
  if (order === 0) return { state: 'current', message: `catalog matches DSH ${installed}` }
  if (order > 0) {
    return {
      state: 'stale',
      message: `DSH ${installed} is newer than the catalog (captured from ${catalogVersion}); a Service reported as unknown may exist in your release`,
    }
  }
  return {
    state: 'stale',
    message: `DSH ${installed} is older than the catalog (captured from ${catalogVersion}); a Service reported as present may not exist in your release`,
  }
}
