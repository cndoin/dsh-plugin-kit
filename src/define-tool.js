/**
 * Register tools the way the Host expects: `ctx.tools.register(defineTool({...}))`.
 *
 * Why not call `register()` directly
 * ----------------------------------
 * `defineTool` compiles the `parameters` property map into a JSON Schema:
 *
 *   defineTool({ parameters: { path: { type: 'string', required: true } } })
 *     -> definition.parameters =
 *        { type: 'object', properties: { path: {...} }, required: ['path'] }
 *
 * `register()` does not do that. It validates only `output.schema` and stores
 * `definition.parameters` verbatim, and `schemaOf()` then projects that verbatim
 * value to the model as the tool's parameter schema. A raw property map therefore
 * reaches the model as `{"path":{"type":"string"}}` — a property map where a JSON
 * Schema is required.
 *
 * Every shipped tool in the Harness registers through `defineTool`, and so does
 * every real third-party tool plugin inspected while writing this (for example
 * XMoon/dsh-pi-tui, src/app/host/visual-tools.ts). That is the contract.
 *
 * Resolution
 * ----------
 * `@deepseek-ai/dsh-tools` is a peer dependency, the same arrangement real
 * plugins use: the profile installs it, so an installed plugin can import it.
 * It is imported lazily and cached once per module instance. A bundle loaded
 * outside a profile — this repository's own tests — gets the identity function,
 * so the property map is passed through and the registry still accepts it; only
 * the model-facing projection differs.
 *
 * @module src/define-tool
 */

let resolved

/**
 * The Host's `defineTool`, or null when the peer is not installed.
 * @returns {Promise<((options: object) => object) | null>} the compile helper.
 */
export async function resolveDefineTool() {
  if (resolved !== undefined) return resolved
  resolved = null
  try {
    const mod = await import('@deepseek-ai/dsh-tools')
    if (typeof mod.defineTool === 'function') resolved = mod.defineTool
  } catch {
    resolved = null
  }
  return resolved
}

/**
 * Create a sync `define(options)` for use inside a plugin's `apply`.
 *
 * `apply` is async but each `ctx.tools.register()` sits inside a synchronous
 * `ctx.effect`, so the compile helper has to be resolved once, up front.
 *
 * @returns {Promise<<T>(options: T) => (T | object)>} identity or the Host's compile helper.
 */
export async function createToolCompiler() {
  const defineTool = await resolveDefineTool()
  return defineTool ?? ((options) => options)
}
