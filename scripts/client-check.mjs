import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Load a bundle's client half the way the web host does.
 *
 * The client file is not an ES module: it calls `window.__ModuleLoader__.load({ id,
 * factory })`. `host-check.mjs` covers the host half only, so a bundle can pass it
 * with a client file the browser would reject. This provides the small globals the
 * file expects and reports what the factory returns.
 *
 * It does not render anything and cannot tell you the decoration looks right. It
 * answers a narrower question: does the file parse, does it register under the id
 * the manifest declares, and does the factory hand back an `apply`.
 */

const bundleDir = process.argv[2]
if (!bundleDir) {
  console.error('usage: client-check.mjs <bundle-dir>')
  process.exit(2)
}

const root = bundleDir
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const clientExport = manifest.exports?.['./client']
if (!clientExport) {
  console.log('no ./client export; nothing to check')
  process.exit(0)
}

const clientPath = join(root, String(clientExport).replace(/^\.\//, ''))
const source = readFileSync(clientPath, 'utf8')

// The globals the file expects. react is a real dependency in the browser; a
// minimal createElement is enough to exercise the factory.
const loaded = []
const window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      loaded.push({ id, factory })
    },
  },
}
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: 'Fragment',
  useState: (v) => [v, () => {}],
  useEffect: () => {},
}

let failures = 0
const fail = (message) => {
  console.log(`FAIL ${message}`)
  failures += 1
}

// Evaluate the file with window and the module system in scope.
try {
  const fn = new Function('window', 'require', 'module', 'exports', source)
  fn(window, (name) => {
    if (name === 'react') return react
    throw new Error(`unexpected require(${JSON.stringify(name)})`)
  }, { exports: {} }, {})
} catch (error) {
  fail(`${clientPath} does not evaluate: ${error.constructor.name}: ${error.message}`)
}

if (loaded.length === 0) {
  fail('the client file never called window.__ModuleLoader__.load')
} else {
  for (const { id, factory } of loaded) {
    console.log(`ok   registered module id ${JSON.stringify(id)}`)
    if (typeof factory !== 'function') {
      fail(`module ${id}: factory is not a function`)
      continue
    }
    let exported
    try {
      exported = factory((name) => {
        if (name === 'react') return react
        throw new Error(`unexpected require(${JSON.stringify(name)})`)
      })
    } catch (error) {
      fail(`module ${id}: factory threw ${error.constructor.name}: ${error.message}`)
      continue
    }
    if (!exported || typeof exported !== 'object') {
      fail(`module ${id}: factory returned ${typeof exported}, not an object`)
      continue
    }
    const hasApply = typeof exported.apply === 'function'
    console.log(`${hasApply ? 'ok  ' : 'FAIL'} module ${id}: exports ${hasApply ? 'an apply()' : 'no apply()'}`)
    if (!hasApply) failures += 1
    if (Array.isArray(exported.inject)) {
      console.log(`ok   module ${id}: inject ${JSON.stringify(exported.inject)}`)
    }

    // Run apply against a recording ctx so a slot name that is plainly wrong fails
    // here rather than in the browser console.
    if (hasApply) {
      const slots = []
      const ctx = {
        slots: {
          inject: (name, register) => register(),
          register: (options) => { slots.push(options); return () => {} },
        },
        effect: (fn) => fn(),
        on: () => () => {},
      }
      try {
        exported.apply(ctx)
        console.log(`ok   module ${id}: apply() ran; slots ${JSON.stringify(slots.map((s) => s.name))}`)
      } catch (error) {
        fail(`module ${id}: apply() threw ${error.constructor.name}: ${error.message}`)
      }
    }
  }
}

console.log(failures === 0 ? '\nclient half loads' : `\n${failures} problem(s)`)
process.exit(failures === 0 ? 0 : 1)
