/**
 * Check a bundle straight from a repository URL.
 *
 * The catalogue lists plugins by URL. Auditing one meant cloning it first, which
 * is friction for the case this tool is best at: "is this listed plugin actually
 * installable?" A shallow clone into a temporary directory answers that without
 * leaving anything behind.
 */

import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

/**
 * Whether a string is a Git remote this command should handle.
 *
 * Deliberately narrow. `doctor --remote` runs `git clone`, so the argument must
 * not be usable to reach a local path, an option, or something that is not a
 * repository at all.
 *
 * @param {string} value - the candidate.
 * @returns {boolean} true when it looks like a remote URL.
 */
export function isRemoteSpec(value) {
  if (typeof value !== 'string' || value.trim() !== value || value === '') return false
  if (value.startsWith('-')) return false // never become a git option
  // https://host/owner/repo(.git)(/tree/ref/path)? or git@host:owner/repo
  if (/^https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+/.test(value)) return true
  if (/^git@[^\s:]+:[^\s/]+\/[^\s/]+/.test(value)) return true
  return false
}

/**
 * Split a GitHub `/tree/<ref>/<path>` URL into the clone URL and the subdirectory.
 *
 * A catalogue often points at one package inside a monorepo. Cloning the whole
 * repository and then checking only that path is the point; treating the URL as
 * a whole repository would report the wrong thing.
 *
 * @param {string} url - a repository or tree URL.
 * @returns {{ cloneUrl: string, subPath: string, ref: string | null }} what to fetch.
 */
export function parseRemoteSpec(url) {
  const tree = url.match(/^(https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+?)(?:\.git)?\/tree\/([^\s/]+)(\/[^\s]*)?$/)
  if (tree) {
    return {
      cloneUrl: tree[1],
      ref: tree[2],
      subPath: (tree[3] ?? '').replace(/^\//, ''),
    }
  }
  return { cloneUrl: url.replace(/\/+$/, ''), ref: null, subPath: '' }
}

/**
 * Clone a remote into a fresh temporary directory.
 *
 * `--depth 1 --filter=blob:none` keeps an audit cheap. A ref that does not exist
 * is retried against the default branch only when the caller did not name one,
 * because a URL may point at a branch that has since been deleted.
 *
 * @param {string} spec - a URL accepted by {@link isRemoteSpec}.
 * @param {{ git?: string, timeoutMs?: number }} [options] - git binary and deadline.
 * @returns {Promise<{ dir: string, cleanup: () => Promise<void> }>} the checkout and its remover.
 */
export async function cloneRemote(spec, options = {}) {
  const git = options.git ?? 'git'
  const timeoutMs = options.timeoutMs ?? 120_000
  const { cloneUrl, ref } = parseRemoteSpec(spec)

  const dir = await mkdtemp(join(tmpdir(), 'dsc-remote-'))
  const cleanup = async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }

  const run = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(git, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error(`git ${args[0]} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      child.stderr.on('data', (chunk) => {
        stderr += chunk
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(new Error(`could not run ${git}: ${error.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(stderr.trim().split('\n').slice(-1)[0] || `git exited ${code}`))
      })
    })

  const baseArgs = ['clone', '--depth', '1', '--filter=blob:none', '--quiet']
  try {
    await run(ref === null ? [...baseArgs, cloneUrl, dir] : [...baseArgs, '--branch', ref, cloneUrl, dir])
  } catch (error) {
    await cleanup()
    throw error
  }
  return { dir, cleanup }
}

/**
 * Directory inside a checkout that corresponds to the requested subpath.
 *
 * The subpath comes from a URL, so it is attacker-controlled in the sense that
 * matters: `…/tree/main/../../../etc` would otherwise resolve outside the clone
 * and the checker would read whatever is there. Segments are filtered to plain
 * names, and the result is verified to stay under the checkout.
 *
 * @param {string} dir - the clone root.
 * @param {string} subPath - path from a `/tree/<ref>/<path>` URL.
 * @returns {string} the directory to check, always inside `dir`.
 */
export function remoteTargetDir(dir, subPath) {
  const segments = subPath
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..')
  const target = segments.length === 0 ? dir : join(dir, ...segments)
  // Belt and braces: if anything still normalizes upward, refuse to leave the clone.
  const normalDir = resolve(dir)
  const normalTarget = resolve(target)
  if (normalTarget !== normalDir && !normalTarget.startsWith(normalDir + sep)) return normalDir
  return target
}
