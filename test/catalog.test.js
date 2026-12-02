import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

const root = dirname(import.meta.dirname)
const catalog = JSON.parse(readFileSync(join(root, 'src/catalog/dsh-host-services.json'), 'utf8'))

/**
 * The catalog began life with 26 services carrying an empty-string method where
 * the capture lost the name. Six of those were reduced to `[""]`, so every call
 * on them was reported as `service/unknown-method` — a false warning on correct
 * code, which is the worst thing a linter can do.
 *
 * The names were recovered from `@Remote` decorators in the shipped Harness.
 * These tests keep the placeholders from coming back and keep the recovery
 * honest.
 */

test('no service records an empty method name', () => {
  const offenders = catalog.services.filter((s) => s.methods.some((m) => typeof m !== 'string' || m.trim() === ''))
  assert.deepEqual(
    offenders.map((s) => s.key),
    [],
    'an empty method name means the capture lost one; fix the source, do not keep it',
  )
})

test('no service is left with no methods at all', () => {
  // `subagentModelSelection` was already empty before the repair: the capture
  // recorded a description and no methods, and no @Remote source matched it.
  // It is listed here rather than deleted so the gap stays visible - a service
  // with no methods makes every call on it warn, and the fix is to capture it.
  const known = new Set(['subagentModelSelection'])
  const empty = catalog.services.filter((s) => s.methods.length === 0 && !known.has(s.key))
  assert.deepEqual(
    empty.map((s) => s.key),
    [],
    'a service with no methods cannot be checked against; it would warn on every call',
  )
  // The known gap must still be a real entry, not a stale exemption.
  for (const key of known) {
    assert.ok(catalog.services.some((s) => s.key === key), `${key} is exempted but no longer exists`)
  }
})

test('no method name is duplicated within a service', () => {
  for (const service of catalog.services) {
    const seen = new Set()
    for (const method of service.methods) {
      assert.ok(!seen.has(method), `${service.key} lists ${method} twice`)
      seen.add(method)
    }
  }
})

test('the recovery is recorded, and says what it could not find', () => {
  assert.ok(catalog.recoveredFrom, 'the catalog must carry the provenance of the repair')
  assert.match(catalog.recoveredFrom.source, /@Remote/)
  assert.ok(catalog.recoveredFrom.servicesRepaired > 0)
  assert.ok(catalog.recoveredFrom.methodsAdded > 0)
  // The ones with no located source must be named, not silently dropped.
  assert.ok(Array.isArray(catalog.recoveredFrom.stillUnknown))
  for (const key of catalog.recoveredFrom.stillUnknown) {
    assert.ok(
      catalog.services.some((s) => s.key === key),
      `${key} is listed as unrecovered but is not a service`,
    )
  }
})

test('methods the capture lost are present again', () => {
  // Spot checks across services whose only recorded method was the blank one.
  const expect = {
    jobController: ['follow', 'kill', 'list'],
    liveshareShares: ['create', 'list', 'stop'],
    goals: ['get', 'pause', 'resume'],
    directoryPickerController: ['createDirectory', 'list', 'pick'],
    workspaceController: ['create', 'rename', 'delete'],
  }
  for (const [key, methods] of Object.entries(expect)) {
    const service = catalog.services.find((s) => s.key === key)
    assert.ok(service, `${key} is missing from the catalog`)
    for (const method of methods) {
      assert.ok(
        service.methods.includes(method),
        `${key} should record ${method}, has ${JSON.stringify(service.methods)}`,
      )
    }
  }
})

test('the catalog still describes the version it was captured from', () => {
  assert.equal(catalog.count, catalog.services.length)
  assert.match(catalog.dshVersion, /^\d+\.\d+\.\d+/)
  assert.ok(catalog.capturedAt)
})
