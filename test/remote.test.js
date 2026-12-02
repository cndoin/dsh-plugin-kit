import test from 'node:test'
import assert from 'node:assert/strict'
import { isRemoteSpec, parseRemoteSpec, remoteTargetDir } from '../src/remote.js'
import { join } from 'node:path'

/**
 * `doctor --remote` runs `git clone` with an argument the user supplies, so the
 * accepted form has to be narrow. Everything here is about refusing things that
 * are not a repository URL, not about being permissive.
 */

test('accepts the URL shapes a catalogue actually lists', () => {
  const accepted = [
    'https://github.com/owner/repo',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo/',
    'https://gitlab.com/owner/repo',
    'http://internal.example.com/owner/repo',
    'git@github.com:owner/repo.git',
  ]
  for (const value of accepted) {
    assert.equal(isRemoteSpec(value), true, `should accept ${value}`)
  }
})

test('refuses anything that is not a remote URL', () => {
  const refused = [
    '',                       // empty
    '/etc/passwd',            // local absolute path
    './repo',                 // local relative path
    'repo',                   // bare name
    '--upload-pack=evil',     // would become a git option
    '-u',                     // short option
    ' https://github.com/a/b', // leading space
    'https://github.com/a/b ', // trailing space
    'file:///tmp/repo',       // local scheme
    'https://github.com',     // no owner/repo
  ]
  for (const value of refused) {
    assert.equal(isRemoteSpec(value), false, `should refuse ${JSON.stringify(value)}`)
  }
})

test('a leading dash can never reach git', () => {
  // isRemoteSpec rejects it, so cloneRemote is never called; this pins the reason.
  assert.equal(isRemoteSpec('--upload-pack=touch /tmp/pwned'), false)
})

test('a /tree/ URL splits into clone URL, ref and subpath', () => {
  const spec = parseRemoteSpec('https://github.com/owner/repo/tree/main/packages/harness')
  assert.equal(spec.cloneUrl, 'https://github.com/owner/repo')
  assert.equal(spec.ref, 'main')
  assert.equal(spec.subPath, 'packages/harness')
})

test('a /tree/ URL without a subpath yields an empty subpath', () => {
  const spec = parseRemoteSpec('https://github.com/owner/repo/tree/develop')
  assert.equal(spec.cloneUrl, 'https://github.com/owner/repo')
  assert.equal(spec.ref, 'develop')
  assert.equal(spec.subPath, '')
})

test('a plain repository URL keeps its clone URL and names no ref', () => {
  for (const url of [
    'https://github.com/owner/repo',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo/',
  ]) {
    const spec = parseRemoteSpec(url)
    assert.equal(spec.ref, null, `${url} should not name a ref`)
    assert.equal(spec.subPath, '', `${url} should have no subpath`)
    assert.match(spec.cloneUrl, /^https:\/\/github\.com\/owner\/repo(\.git)?$/)
  }
})

test('the target directory joins the subpath under the checkout', () => {
  assert.equal(remoteTargetDir('/tmp/clone', ''), '/tmp/clone')
  assert.equal(remoteTargetDir('/tmp/clone', 'packages/harness'), join('/tmp/clone', 'packages', 'harness'))
})

test('a subpath cannot escape the checkout', () => {
  // parseRemoteSpec keeps whatever follows /tree/<ref>/, so a URL could carry
  // `..`. remoteTargetDir normalizes rather than climbing out of the clone.
  const { subPath } = parseRemoteSpec('https://github.com/owner/repo/tree/main/../../../etc')
  const target = remoteTargetDir('/tmp/clone', subPath)
  assert.ok(!target.startsWith('/etc'), `must not resolve outside the checkout: ${target}`)
  assert.ok(target.includes('clone'), `must stay inside the checkout: ${target}`)
})
