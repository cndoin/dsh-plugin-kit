/**
 * DSH bundle half of dsh-service-check.
 *
 * The CLI in `src/` is for a person at a terminal. This bundle exposes the same
 * checks as an agent tool, so a model can validate a plugin it is writing
 * before the author ever runs anything.
 *
 * It is deliberately a separate package (`dsh-service-check-plugin`) because a DSH
 * bundle must declare `dsh.bundle`, and the CLI package deliberately does not:
 * adding that field to the CLI would make it look installable via
 * `dsh plugin add`, which it is not — it is invoked, not mounted.
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { checkBundle, findBundles } from './vendor/doctor.js'
import { parseYaml } from './vendor/yaml.js'
import { loadCatalog, suggestServices, sketchFor } from './vendor/services.js'
import { detectDshVersion, compareCatalog } from './vendor/version.js'

export const inject = ['tools']

/**
 * The Host's tool-definition compiler, resolved once at module load.
 *
 * `ctx.tools.register()` alone stores `parameters` verbatim, and the registry then
 * projects that value to the model as the tool's parameter schema. `defineTool`
 * is what compiles the property map into a JSON Schema:
 *
 *   defineTool({ parameters: { path: { type: 'string', required: true } } })
 *     -> { type: 'object', properties: { path: {...} }, required: ['path'] }
 *
 * @deepseek-ai/dsh-tools is a peer dependency, so the profile that installs this
 * plugin provides it. `apply` below is synchronous and a Cordis plugin body must
 * stay so; the import is therefore resolved when this module loads.
 */
let def = (options) => options
try {
  const tools = await import('@deepseek-ai/dsh-tools')
  if (typeof tools.defineTool === 'function') def = tools.defineTool
} catch {
  // Loaded outside a profile (this repository's own tests). The registry still
  // accepts the raw definition; only the model-facing projection differs.
}

export const Config = {
  type: 'object',
  properties: {
    maxBundles: {
      type: 'number',
      default: 20,
      description: 'Refuse to scan a tree with more bundles than this, to bound one tool call.',
    },
  },
  additionalProperties: false,
}

function homeFrom(env) {
  return env.DSH_HOME ?? null
}

function text(value) {
  return { text: value }
}

/**
 * The output declaration every registration needs: the Host throws at load when
 * it is absent.
 *
 * Note that `parameters` is a property map while `output.schema` is a real JSON
 * Schema document; the two are not the same shape.
 */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
}

function formatReport(result) {
  const lines = [`${result.name ?? result.dir}`]
  if (result.diagnostics.length === 0) {
    lines.push('  no problems found')
  } else {
    for (const item of result.diagnostics) {
      lines.push(`  ${item.severity.padEnd(5)} ${item.rule}  ${item.message}`)
    }
  }
  const s = result.summary
  lines.push(`  ${s.errors} error(s), ${s.warnings} warning(s), ${s.infos} info`)
  return lines.join('\n')
}

export function apply(ctx, config) {
  const maxBundles = config?.maxBundles ?? 20

  ctx.effect(() =>
    ctx.tools.register(def({
      name: 'dsh_plugin_check',
      description:
        'Validate DeepSeek Harness plugin bundles: manifest fields, Cordis patch, plugin rows, client half, ' +
        'display metadata, and whether the Services a bundle injects and the methods it calls exist in the ' +
        'Host Service catalog captured from a running Harness. Reports findings; never modifies files.',
      parameters: {
        path: { required: true,
          type: 'string',
          description: 'Directory to scan. Every package declaring dsh.bundle is checked.',
        },
      },
      async execute(args) {
        const target = resolve(args?.path ?? '.')
        if (!existsSync(target)) {
          return text(`No such directory: ${target}`)
        }
        const bundles = await findBundles(target)
        if (bundles.length === 0) {
          return text(
            `No DSH bundle found under ${target}. A bundle is a package whose package.json declares ` +
              `"dsh": { "bundle": { "patch": ... } }.`,
          )
        }
        if (bundles.length > maxBundles) {
          return text(
            `${bundles.length} bundles found under ${target}, which exceeds maxBundles=${maxBundles}. ` +
              'Point the tool at a narrower directory.',
          )
        }
        const results = []
        for (const bundle of bundles) results.push(await checkBundle(bundle.dir, { parseYaml }))
        const failed = results.filter((r) => !r.ok).length
        const head = `${results.length} bundle(s), ${failed} with errors`
        return text(`${head}\n\n${results.map(formatReport).join('\n\n')}`)
      },
      output: OUTPUT,
    }),)
  )

  ctx.effect(() =>
    ctx.tools.register(def({
      name: 'dsh_service_lookup',
      description:
        'Look up Host Services in the catalog captured from a running DeepSeek Harness, with their recorded ' +
        'method names. Use it before writing export const inject, or to check whether a method you are about ' +
        'to call actually exists.',
      parameters: {
        query: {
          type: 'string',
          description: 'Case-insensitive substring of a Service name or description. Omit to list every Service.',
        },
        limit: {
          type: 'number',
          description: 'Maximum Services to return. Defaults to 25.',
        },
      },
      async execute(args) {
        const catalog = await loadCatalog()
        const query = (args?.query ?? '').toLowerCase()
        const limit = args?.limit ?? 25
        const matched = query
          ? catalog.services.filter(
              (s) => s.key.toLowerCase().includes(query) || s.description.toLowerCase().includes(query),
            )
          : catalog.services
        const shown = matched.slice(0, limit)
        const header =
          `${matched.length} of ${catalog.services.length} Host Services match` +
          `${query ? ` "${args.query}"` : ''} (catalog from DSH ${catalog.dshVersion}, captured ${catalog.capturedAt})`
        const body = shown
          .map((s) => `${s.key}\n  ${s.description}\n  methods: ${(s.methods ?? []).join(', ') || '(none recorded)'}`)
          .join('\n')
        const tail = matched.length > shown.length ? `\n\n… ${matched.length - shown.length} more, narrow the query` : ''
        return text(`${header}\n\n${body}${tail}`)
      },
      output: OUTPUT,
    }),)
  )

  ctx.effect(() =>
    ctx.tools.register(def({
      name: 'dsh_inject_suggest',
      description:
        'Suggest which Host Services a package probably needs, from its name and description, and sketch the ' +
        'first recorded method for each. A hint generator, not an oracle: every suggestion states why it matched.',
      parameters: {
        name: { required: true, type: 'string', description: 'The package name.' },
        description: { type: 'string', description: 'The package description.' },
      },
      async execute(args) {
        const catalog = await loadCatalog()
        const suggestions = suggestServices({ name: args?.name, description: args?.description }, catalog)
        if (suggestions.length === 0) {
          return text('No obvious Service matches in that name or description.')
        }
        const declared = `export const inject = [${suggestions.map((s) => `'${s.key}'`).join(', ')}]`
        const sketches = sketchFor(suggestions.map((s) => s.key), catalog)
        const lines = suggestions.map((s) => `${s.key}\n  ${s.description}\n  matched because ${s.reason}`)
        return text(
          `${lines.join('\n\n')}\n\n${declared}\n\n${sketches.map((s) => s.snippet).join('\n')}`,
        )
      },
      output: OUTPUT,
    }),)
  )

  ctx.effect(() =>
    ctx.tools.register(def({
      name: 'dsh_catalog_status',
      description:
        'Report which DSH release the Host Service catalog was captured from, which release is installed, and ' +
        'whether the snapshot has drifted. Check this before trusting a service-not-found result.',
      parameters: {},
      async execute() {
        const catalog = await loadCatalog()
        const installed = await detectDshVersion()
        const verdict = compareCatalog(installed.version, catalog.dshVersion)
        return text(
          [
            `catalog:   ${catalog.services.length} Host Services from DSH ${catalog.dshVersion}, captured ${catalog.capturedAt}`,
            `installed: ${installed.version ?? 'unknown'}${installed.source ? ` (from ${installed.source})` : ''}`,
            `state:     ${verdict.state} — ${verdict.message}`,
          ].join('\n'),
        )
      },
      output: OUTPUT,
    }),)
  )
}

export const __testing = { homeFrom, formatReport }
