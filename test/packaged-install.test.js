import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scaffold } from '../src/scaffold.js'
import { checkBundle } from '../src/doctor.js'
import { applyFixes } from '../src/fix.js'
import { parseYaml } from '../src/yaml.js'

/**
 * The package as a user receives it.
 *
 * Every other test runs against the checkout. A published package is a different
 * artifact: `files` decides what ships, `exports` decides what resolves, and the
 * bin needs a shebang. None of that is exercised by importing from src/.
 *
 * This copies the package the way `npm pack` would — honouring `files` — into a
 * consumer's node_modules, then runs the documented entry points.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** Copy the files `files` publishes, the way packing does. */
function installIntoTemp() {
  const dir = mkdtempSync(join(tmpdir(), 'dsc-install-'))
  const target = join(dir, 'node_modules', pkg.name)
  mkdirSync(target, { recursive: true })
  for (const entry of pkg.files) {
    const from = join(root, entry)
    if (!existsSync(from)) continue
    cpSync(from, join(target, entry), { recursive: true })
    // package.json is always included by npm regardless of `files`.
  }
  cpSync(join(root, 'package.json'), join(target, 'package.json'))
  return { dir, target }
}

test('every published subpath resolves from an installed copy', () => {
  const { dir, target } = installIntoTemp()
  try {
    const subpaths = Object.keys(pkg.exports)
      .filter((key) => !key.includes('*'))
      .map((key) => (key === '.' ? pkg.name : `${pkg.name}${key.slice(1)}`))

    // Resolution has to happen in a child process whose working directory is the
    // consumer, because this repository is itself named `dsh-service-check` and
    // would otherwise resolve every specifier against the checkout.
    const script = `
      const results = []
      for (const specifier of ${JSON.stringify(subpaths)}) {
        try {
          const resolved = import.meta.resolve(specifier)
          results.push({ specifier, resolved })
        } catch (error) {
          results.push({ specifier, error: error.code ?? error.message })
        }
      }
      console.log(JSON.stringify(results))
    `
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: dir,
      encoding: 'utf8',
    })
    const results = JSON.parse(output)
    for (const result of results) {
      assert.equal(result.error, undefined, `${result.specifier} failed to resolve: ${result.error}`)
      const path = fileURLToPath(result.resolved)
      assert.ok(
        path.startsWith(target),
        `${result.specifier} resolved outside the install: ${path}`,
      )
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the bin runs and reports the version', () => {
  const { dir, target } = installIntoTemp()
  try {
    const bin = join(target, 'bin', 'dsh-service-check.js')
    const source = readFileSync(bin, 'utf8')
    assert.match(source, /^#!\/usr\/bin\/env node/, 'the bin needs a shebang to be executable')
    const out = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim()
    assert.equal(out, pkg.version)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the scaffold from an installed copy produces a loadable plugin', async () => {
  const { dir, target } = installIntoTemp()
  try {
    const bin = join(target, 'bin', 'dsh-service-check.js')
    const out = join(dir, 'generated')
    execFileSync(process.execPath, [bin, 'new', out, '--name', 'generated', '--kind', 'tool'], {
      encoding: 'utf8',
    })

    // It must pass its own check...
    const report = execFileSync(process.execPath, [bin, 'doctor', out], { encoding: 'utf8' })
    assert.match(report, /no problems found/)

    // ...and register a tool the registry would accept.
    const bundle = await import(pathToFileURL(join(out, 'index.js')).href)
    const registered = []
    await bundle.apply({ tools: { register: (d) => (registered.push(d), () => {}) }, effect: (f) => f() })
    assert.equal(registered.length, 1)
    const tool = registered[0]
    assert.ok(tool.output?.render, 'the scaffolded tool needs output.render')
    assert.equal(tool.output.schema.type, 'object')
    // parameters is a property map here because the peer is absent in a bare
    // copy; the plugin compiles it at registration in a real profile.
    assert.ok(tool.parameters, 'the scaffolded tool needs parameters')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the installed bundle declares what a profile needs', () => {
  const { dir, target } = installIntoTemp()
  try {
    const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
    assert.ok(manifest.dsh?.bundle?.patch, 'dsh.bundle.patch is required to mount')
    assert.ok(existsSync(join(target, manifest.dsh.bundle.patch)), 'the patch file must ship')
    assert.ok(existsSync(join(target, 'index.js')), 'index.js must ship')
    // The icon and locale files are what make Plugin Manager show a card.
    assert.ok(manifest.exports['./icon'], 'exports["./icon"] is read by Plugin Manager')
    assert.ok(existsSync(join(target, manifest.exports['./icon'])), 'the icon file must ship')
    assert.ok(existsSync(join(target, 'locale', 'en.json')), 'the locale file must ship')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a scaffolded tool plugin registers a valid JSON Schema', async () => {
  // The generated plugin used to import defineTool inside a try/catch and fall back
  // to the identity function. A plugin cannot resolve @deepseek-ai/dsh-tools from
  // its own directory (ERR_MODULE_NOT_FOUND), so the fallback always ran and
  // register() received {"who":{"type":"string"}} — a property map where the
  // request builder expects a schema document. The bundle loaded, and the model got
  // a tool with no parameter schema.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-scaffold-'))
  try {
    const target = join(dir, 'demo-tool')
    await scaffold(target, { kind: 'tool', id: 'demo-tool' })
    const module = await import(pathToFileURL(join(target, 'index.js')).href)

    const registered = []
    const ctx = {
      tools: { register: (definition) => { registered.push(definition); return () => {} } },
      effect: (fn) => fn(),
    }
    module.apply(ctx, { greeting: 'hi' })

    assert.equal(registered.length, 1, 'apply() must register exactly one tool')
    const definition = registered[0]
    assert.equal(definition.parameters.type, 'object', 'register() needs a schema document')
    assert.ok(definition.parameters.properties, 'the parameters must carry properties')
    assert.equal(typeof definition.output.render, 'function', 'output.render is mandatory')
    assert.ok(definition.output.schema, 'output.schema is a JSON Schema document')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the scaffolded bundle passes the Host schema validator', async () => {
  // The previous round checked this by asserting on the object shape. That is not
  // the same claim: an object can look right and still be refused by the Host's
  // validator. This asks the validator.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-hostcheck-'))
  try {
    const target = join(dir, 'demo-tool')
    await scaffold(target, { kind: 'tool', id: 'demo-tool' })
    const module = await import(pathToFileURL(join(target, 'index.js')).href)

    const captured = []
    module.apply(
      {
        tools: { register: (definition) => { captured.push(definition); return () => {} } },
        effect: (fn) => fn(),
      },
      { greeting: 'hi' },
    )

    const profileModules = join(
      process.env.USERPROFILE ?? process.env.HOME ?? '',
      '.dsh',
      'profiles',
      'node_modules',
    )
    const toolsEntry = join(profileModules, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
    if (!existsSync(toolsEntry)) {
      // No Host installed here; the shape assertions below still run.
      assert.equal(captured[0].parameters.type, 'object')
      return
    }
    const host = await import(pathToFileURL(toolsEntry).href)
    for (const definition of captured) {
      // output.schema was written with `text: { type: 'string', required: true }`,
      // which the Host refuses: "required is not supported on type string".
      host.assertSupportedJsonSchema(definition.output.schema)
      // parameters reaches the request builder as input_schema, so it must be a
      // document, not the property map defineTool takes.
      host.assertSupportedJsonSchema(definition.parameters)
      assert.equal(definition.parameters.type, 'object')
      assert.ok(definition.parameters.properties, 'the tool would take no arguments')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * Where scripts/host-check.mjs looks for the Host's tools package.
 *
 * Deliberately mirrors that script rather than inventing a second rule, so the skip
 * below agrees with the checker about what "installed" means.
 */
function hostToolsEntry() {
  const profileModules =
    process.env.DSH_PROFILE_NODE_MODULES ??
    join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'profiles', 'node_modules')
  return join(profileModules, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
}

test('host-check distinguishes a missing prerequisite from a bundle defect', async () => {
  // The skip below is only honest if exit 2 really means "cannot run here". This
  // pins that contract against a bundle that is provably fine: if host-check ever
  // returned 2 for a bad bundle, the skip would swallow the defect.
  //
  // It needs no DSH install, so it holds on a clean runner too.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-prereq-'))
  try {
    const target = join(dir, 'good-tool')
    await scaffold(target, { kind: 'tool', id: 'good-tool' })
    const emptyModules = join(dir, 'empty-node-modules')
    mkdirSync(emptyModules, { recursive: true })

    const result = spawnSync(process.execPath, [join(root, 'scripts', 'host-check.mjs'), target], {
      encoding: 'utf8',
      env: { ...process.env, DSH_PROFILE_NODE_MODULES: emptyModules },
    })
    assert.equal(
      result.status,
      2,
      `a missing @deepseek-ai/dsh-tools must be exit 2 (cannot run), not a verdict on the bundle:\n${result.stdout}${result.stderr}`,
    )
    assert.match(
      result.stderr,
      /cannot find @deepseek-ai\/dsh-tools/,
      'exit 2 must name the missing package so the cause is not guessed',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('host-check still reports a bundle defect as exit 1, which is never skipped', async () => {
  // Requirement: tolerating "cannot run here" must not tolerate "the bundle is
  // wrong". A stand-in tools package gets host-check past the prerequisite check
  // so its own structural assertions run; the validator it borrows here is a stub,
  // so this proves the exit code propagates, not DSH's schema rules — those are
  // covered by 'every scaffolded kind passes ...' against the real Host.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-defect-'))
  try {
    const target = join(dir, 'broken-tool')
    await scaffold(target, { kind: 'tool', id: 'broken-tool' })
    // Register a definition with no execute(): a defect host-check reports itself.
    writeFileSync(
      join(target, 'index.js'),
      `export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({
    name: 'broken_tool',
    description: 'registers without execute',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object', properties: {} }, render: () => [] },
  })
}
`,
    )

    const stubModules = join(dir, 'stub-node-modules')
    const stubLib = join(stubModules, '@deepseek-ai', 'dsh-tools', 'lib')
    mkdirSync(stubLib, { recursive: true })
    writeFileSync(
      join(stubModules, '@deepseek-ai', 'dsh-tools', 'package.json'),
      JSON.stringify({ name: '@deepseek-ai/dsh-tools', type: 'module', version: '0.0.0' }),
    )
    writeFileSync(
      join(stubLib, 'index.js'),
      'export function assertSupportedJsonSchema() {}\n',
    )

    const result = spawnSync(process.execPath, [join(root, 'scripts', 'host-check.mjs'), target], {
      encoding: 'utf8',
      env: { ...process.env, DSH_PROFILE_NODE_MODULES: stubModules },
    })
    assert.equal(
      result.status,
      1,
      `a bundle defect must stay a failure:\n${result.stdout}${result.stderr}`,
    )
    assert.match(result.stdout, /no execute/, 'the defect must be named')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every scaffolded kind passes both host and client checks', async (t) => {
  // host-check and client-check are the two things a bundle must satisfy to load,
  // and neither was exercised against the generator that ships with this package.
  // A kind could regress and every test here would still pass.
  //
  // client-check needs nothing but node, so it runs everywhere and is never
  // skipped. host-check borrows the Host's own schema validator, which exists only
  // in an installed profile; on a clean runner it exits 2 before reading the
  // bundle. That is this machine's gap to declare, not the bundle's defect to
  // carry, so it skips and the exit-2 contract above keeps the skip narrow.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-kinds-'))
  try {
    const targets = []
    for (const kind of ['host', 'tool', 'ui']) {
      const target = join(dir, `${kind}-demo`)
      await scaffold(target, { kind, id: `${kind}-demo` })
      targets.push({ kind, target })
    }

    // Client half first, for every kind, so a skip below cannot cost this coverage.
    for (const { kind, target } of targets) {
      const client = spawnSync(process.execPath, [join(root, 'scripts', 'client-check.mjs'), target], {
        encoding: 'utf8',
      })
      assert.equal(client.status, 0, `${kind}: client-check\n${client.stdout}${client.stderr}`)
    }

    if (!existsSync(hostToolsEntry())) {
      t.skip('no @deepseek-ai/dsh-tools installed; host-check cannot run the Host validator here')
      return
    }

    for (const { kind, target } of targets) {
      const host = spawnSync(process.execPath, [join(root, 'scripts', 'host-check.mjs'), target], {
        encoding: 'utf8',
      })
      assert.notEqual(
        host.status,
        2,
        `${kind}: host-check could not run even though ${hostToolsEntry()} exists — the two disagree on where to look:\n${host.stdout}${host.stderr}`,
      )
      assert.equal(host.status, 0, `${kind}: host-check\n${host.stdout}${host.stderr}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--fix never destroys an exports map it cannot add to', async () => {
  // `--fix` edits a file someone may care about. Three shapes must survive:
  // an object with extra subpaths, a conditional object, and a bare string. The
  // string case cannot be extended without changing resolution for every importer,
  // so it must be reported as skipped rather than normalised.
  const dir = mkdtempSync(join(tmpdir(), 'dsc-fixexports-'))
  try {
    const shapes = {
      extras: { '.': './index.js', './config': './config.js' },
      conditional: { '.': { import: './index.js', require: './index.cjs' } },
      string: './index.js',
    }
    for (const [label, exportsValue] of Object.entries(shapes)) {
      const target = join(dir, label)
      await scaffold(target, { kind: 'tool', id: `${label}-demo` })
      const manifestPath = join(target, 'package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.exports = exportsValue
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

      const before = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const report = await checkBundle(target, { parseYaml })
      await applyFixes(target, JSON.parse(readFileSync(manifestPath, 'utf8')), report.diagnostics)
      const after = JSON.parse(readFileSync(manifestPath, 'utf8'))

      if (label === 'string') {
        assert.equal(after.exports, './index.js', 'a string export must be left alone')
      } else {
        // Every original key must still be there, with the same value.
        for (const [key, value] of Object.entries(before.exports)) {
          assert.deepEqual(after.exports[key], value, `${label}: exports[${key}] changed`)
        }
        assert.ok(after.exports['./locale/*.json'] || after.exports['./icon'], `${label}: nothing added`)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
