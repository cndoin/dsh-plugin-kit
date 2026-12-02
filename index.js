/**
 * DeepSeek Harness bundle entry.
 *
 * The package has two halves and they are deliberately separate:
 *
 * - the CLI (`bin/`, `src/`) is invoked, never mounted, which is why the `dsh`
 *   field lives here and in `plugin/` rather than on the CLI alone;
 * - this module is the bundle, registered by `cordis.patch.yml`.
 *
 * It registers the same four tools as the standalone `plugin/` package, but
 * reads its implementation directly from `src/` instead of a vendored copy.
 * `plugin/` exists so the checker can be installed without the CLI as well.
 */

import { checkBundle, findBundles, explainNoBundle, SEVERITY } from './src/doctor.js'
import { parseYaml } from './src/yaml.js'
import { loadCatalog, suggestServices, sketchFor } from './src/services.js'
import { detectDshVersion, compareCatalog } from './src/version.js'
import { createToolCompiler } from './src/define-tool.js'

export const name = 'dsh-service-check'

export const inject = ['tools']

function text(value) {
  return { text: value }
}

/**
 * The output declaration every registration needs.
 *
 * ctx.tools.register() validates this before anything else and throws when it is
 * absent:
 *   TypeError: tool "<name>" must declare output { schema, render, presentationMeta? }
 *
 * execute() returns the canonical value; render projects it to model content.
 *
 * Note the asymmetry, which is easy to get wrong: `parameters` is a MAP of
 * property name to value schema, while `output.schema` is a real JSON Schema
 * document with `type`, `properties` and `additionalProperties`.
 */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
}

export async function apply(ctx) {
  // Resolve the Host's tool-definition compiler once. `register()` on its own
  // stores `parameters` verbatim, which is a property map rather than the JSON
  // Schema the model is shown; defineTool performs that compilation.
  const def = await createToolCompiler()

  // loadCatalog is async: it reads the captured JSON once and caches the result.
  // Awaiting it here means a missing or malformed catalog fails at activation
  // rather than inside the first tool call, which is where a plugin author would
  // otherwise have to go looking for it.
  const catalog = await loadCatalog()

  ctx.tools.register(def({
    name: 'dsh_plugin_check',
    description:
      'Check a DeepSeek Harness plugin bundle: manifest shape, cordis.patch.yml, locale and icon metadata, ' +
      'and whether the Services it injects actually exist on this Host.',
    parameters: {
      path: { type: 'string', description: 'Directory to check. Defaults to the current working directory.' },
    },
    async execute({ path }) {
      const root = path ?? process.cwd()
      const bundles = await findBundles(root)
      if (bundles.length === 0) return text(await explainNoBundle(root))

      const reports = []
      for (const entry of bundles) reports.push(await checkBundle(entry.dir, { parseYaml }))
      const issuesOf = (report) => report.diagnostics ?? []
      const errors = reports.reduce(
        (n, r) => n + issuesOf(r).filter((i) => i.severity === SEVERITY.error).length,
        0,
      )
      const warnings = reports.reduce(
        (n, r) => n + issuesOf(r).filter((i) => i.severity === SEVERITY.warn).length,
        0,
      )

      const lines = [`${reports.length} bundle(s): ${errors} error(s), ${warnings} warning(s)`]
      for (const report of reports) {
        lines.push('', report.name)
        const issues = issuesOf(report)
        if (issues.length === 0) lines.push('  clean')
        for (const issue of issues) {
          lines.push(`  ${issue.severity === SEVERITY.error ? 'x' : '!'} ${issue.rule}  ${issue.message}`)
        }
      }
      return text(lines.join('\n'))
    },
  
    output: OUTPUT,
    }))

  ctx.tools.register(def({
    name: 'dsh_service_lookup',
    description: 'Look up DeepSeek Harness Host Services and their method names in the captured catalog.',
    parameters: {
      query: { type: 'string', description: 'Case-insensitive substring of a Service key or a method name.' },
    },
    async execute({ query }) {
      const needle = query ? String(query).toLowerCase() : null
      const matches = catalog.services.filter((svc) => {
        if (!needle) return true
        if (svc.key.toLowerCase().includes(needle)) return true
        return svc.methods.some((m) => m.toLowerCase().includes(needle))
      })
      if (matches.length === 0) return text(`No Service matches "${query}".`)

      const lines = []
      for (const svc of matches) {
        lines.push(`${svc.key} — ${svc.description ?? ''}`)
        for (const method of svc.methods) lines.push(`  ${method}`)
      }
      lines.push('', `Catalog captured from DSH ${catalog.dshVersion} on ${catalog.capturedAt}.`)
      return text(lines.join('\n'))
    },
  
    output: OUTPUT,
    }))

  ctx.tools.register(def({
    name: 'dsh_inject_suggest',
    description:
      'Given a draft plugin manifest, suggest which Host Services it probably uses and sketch the ' +
      'ctx.<service>.<method>() calls that would pass validation.',
    parameters: {
      manifest: { type: 'string', required: true, description: 'The plugin package.json contents as a JSON string.' },
    },
    async execute({ manifest }) {
      let parsed
      try {
        parsed = JSON.parse(manifest)
      } catch (error) {
        return text(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
      }
      const keys = suggestServices(parsed, catalog)
      if (keys.length === 0) return text('No Service suggestions for this manifest.')

      const lines = [`${keys.length} Service(s) suggested:`]
      for (const key of keys) {
        lines.push('', key)
        lines.push(sketchFor([key], catalog))
      }
      return text(lines.join('\n'))    },
  
    output: OUTPUT,
    }))

  ctx.tools.register(def({
    name: 'dsh_catalog_status',
    description: 'Report the Service catalog this bundle carries and whether the running Host matches it.',
    parameters: {},
    async execute() {
      const installed = await detectDshVersion(process.env)
      const verdict = compareCatalog(installed, catalog.dshVersion)
      return text(
        [
          `catalog: ${catalog.services.length} Services from DSH ${catalog.dshVersion ?? 'unknown'} (${catalog.capturedAt})`,
          `installed: ${installed.version ?? 'unknown'}${installed.source ? ` (from ${installed.source})` : ''}`,
          `verdict:   ${verdict.state} — ${verdict.message}`,
        ].join('\n'),
      )
    },
  
    output: OUTPUT,
    }))
}
