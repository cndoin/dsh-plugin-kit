/**
 * Compile a tool's `parameters` property map into the JSON Schema the registry
 * shows the model.
 *
 * Why this exists instead of importing `defineTool`
 * ------------------------------------------------
 * `defineTool` from `@deepseek-ai/dsh-tools` is the canonical compiler, and it
 * works when the peer is resolvable. It is not reliably resolvable for a plugin
 * installed into a profile:
 *
 *   - DSH installs plugins as links (`link:` in the profile, a junction on
 *     Windows). Node resolves a junction to its real directory, so
 *     `import.meta.url` inside the plugin points at the author's checkout and a
 *     bare `import('@deepseek-ai/dsh-tools')` from there fails with
 *     ERR_MODULE_NOT_FOUND even though the package sits two directories away in
 *     the profile.
 *   - `createRequire` sees the linked layout and resolves, but that relies on
 *     the install being a link; a tarball install behaves differently again.
 *
 * The compilation itself is small and fully specified by the Host's behaviour, so
 * this performs it directly. `resolveDefineTool` is still preferred when it does
 * resolve, so a Host that changes the rules keeps control; this is the fallback
 * that makes the plugin work in every install layout.
 *
 * The rules, observed from `parameterSchemaSpecToJsonSchema` in dsh-tools:
 *
 *   { path: { type: 'string', required: true, description } }
 *     -> { type: 'object', properties: { path: { type: 'string', description } },
 *          required: ['path'] }
 *
 * A property's `required: true` is lifted into the schema-wide `required` array
 * and removed from the property. `required: false` is not valid and is dropped.
 * Empty parameters compile to `{ type: 'object', properties: {} }`.
 *
 * @module src/define-tool
 */

let resolved

/**
 * The Host's `defineTool`, or null when the peer is not resolvable.
 * @returns {Promise<((options: object) => object) | null>} the compile helper.
 */
export async function resolveDefineTool() {
  if (resolved !== undefined) return resolved
  resolved = null
  const importers = [
    // A bare specifier, correct for a normal install.
    async () => import('@deepseek-ai/dsh-tools'),
  ]
  for (const attempt of importers) {
    try {
      const mod = await attempt()
      const defineTool = mod.defineTool ?? mod.default?.defineTool
      if (typeof defineTool === 'function') {
        resolved = defineTool
        return resolved
      }
    } catch {
      // try the next strategy
    }
  }
  return resolved
}

const JSON_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object'])

/**
 * Compile one property map entry into a value schema.
 * @param {unknown} spec - the property's own schema spec.
 * @param {string} path - dotted path for error messages.
 * @returns {object} a JSON Schema value node.
 */
function compileValueSchema(spec, path) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError(`${path} must be a value schema object`)
  }
  // `required` is per-property in this DSL, and the only legal value is `true`.
  // The key exists solely to lift the name into the enclosing schema-wide
  // `required` array, so `false` states nothing and the Host refuses it:
  //   JsonSchemaError: parameters.page.required must be true when present
  // Omitting the key is how an optional property is written.
  if (spec.required !== undefined && spec.required !== true) {
    throw new TypeError(`${path}.required must be true when present; omit it for an optional parameter`)
  }
  const { required: _required, ...rest } = spec
  if (rest.type === undefined) {
    if (rest.oneOf !== undefined) return compileOneOf(rest, path)
    throw new TypeError(`${path}.type must be a value schema name or oneOf`)
  }
  if (!JSON_TYPES.has(rest.type)) {
    throw new TypeError(`${path}.type must be string/number/integer/boolean/null/array/object/json, or use oneOf`)
  }
  const out = { ...rest }
  if (out.properties !== undefined) {
    if (!out.properties || typeof out.properties !== 'object') {
      throw new TypeError(`${path}.properties must be an object`)
    }
    // A nested object uses the same property-map rules: a child marked
    // `required: true` is lifted into this node's own `required` array.
    const nested = compilePropertyMap(out.properties, `${path}.properties`)
    out.properties = nested.properties
    if (nested.required !== undefined) out.required = nested.required
  }
  if (out.items !== undefined) out.items = compileValueSchema(out.items, `${path}.items`)
  if (out.additionalProperties !== undefined && typeof out.additionalProperties === 'object') {
    out.additionalProperties = compileValueSchema(out.additionalProperties, `${path}.additionalProperties`)
  }
  return out
}

/** @param {object} spec @param {string} path */
function compileOneOf(spec, path) {
  if (!Array.isArray(spec.oneOf)) throw new TypeError(`${path}.oneOf must be an array`)
  const { required: _required, oneOf, ...rest } = spec
  return { ...rest, oneOf: oneOf.map((item, i) => compileValueSchema(item, `${path}.oneOf[${i}]`)) }
}

/**
 * Compile a property map into `{ properties, required? }`.
 * @param {object} input - property name -> value schema spec.
 * @param {string} path - dotted path for error messages.
 * @returns {{properties: object, required?: string[]}} the compiled halves.
 */
function compilePropertyMap(input, path) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError(`${path} must be a property map object`)
  }
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(input)) {
    const compiled = compileValueSchema(spec, `${path}.${key}`)
    properties[key] = compiled
    if (spec && spec.required === true) required.push(key)
  }
  return required.length > 0 ? { properties, required } : { properties }
}

/**
 * The schema the model is shown for a tool's arguments.
 * @param {unknown} parameters - the property map written in the registration.
 * @returns {object} a JSON Schema document.
 */
export function compileParameters(parameters) {
  if (parameters === undefined || parameters === null) return { type: 'object', properties: {} }
  // Already a document? Leave it alone rather than double-compiling.
  if (parameters.type === 'object' && parameters.properties && Object.keys(parameters).some((k) => k === 'type')) {
    return parameters
  }
  const compiled = compilePropertyMap(parameters, 'parameters')
  return {
    type: 'object',
    properties: compiled.properties,
    ...(compiled.required === undefined ? {} : { required: compiled.required }),
  }
}

/**
 * Compile an output schema spec.
 *
 * `output.schema` is written as a document (`type`/`properties`/…), but supporting
 * a property map here too keeps the two positions symmetric for authors.
 * @param {unknown} schema - the declared output schema.
 * @returns {object} a JSON Schema document.
 */
export function compileOutputSchema(schema) {
  if (!schema || typeof schema !== 'object') throw new TypeError('output.schema must be a JSON Schema object')
  if (schema.type !== undefined) {
    // A document: give its `properties` the same property-map treatment so
    // `required: true` on a field behaves identically in both positions.
    if (schema.properties && typeof schema.properties === 'object') {
      const compiled = compilePropertyMap(schema.properties, 'output.schema.properties')
      const required = [...new Set([...(schema.required ?? []), ...(compiled.required ?? [])])]
      return {
        ...schema,
        properties: compiled.properties,
        ...(required.length > 0 ? { required } : {}),
      }
    }
    return schema
  }
  return compileParameters(schema)
}

/**
 * Build the definition the registry expects.
 *
 * Mirrors `defineTool`: compile `parameters` and `output.schema`, wrap `render` so
 * a Host that later inspects it sees a normal function, and pass the remaining
 * optional hooks through untouched.
 *
 * @param {object} options - a registration written in defineTool form.
 * @returns {object} a registry-ready definition.
 */
export function buildTool(options) {
  if (!options || typeof options !== 'object') throw new TypeError('tool definition must be an object')
  const { name, description, parameters, output, ...rest } = options
  if (typeof name !== 'string' || name.length === 0) throw new TypeError('tool definition needs a name')
  if (!output || typeof output !== 'object' || typeof output.render !== 'function') {
    throw new TypeError(`tool "${name}" must declare output { schema, render, presentationMeta? }`)
  }
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new TypeError(`tool "${name}" timeoutMs must be a positive finite number`)
  }
  return {
    ...rest,
    name,
    description,
    parameters: compileParameters(parameters),
    output: {
      schema: compileOutputSchema(output.schema),
      render: output.render,
      ...(typeof output.presentationMeta === 'function' ? { presentationMeta: output.presentationMeta } : {}),
    },
  }
}

/**
 * A synchronous compiler for use inside a plugin's `apply`.
 *
 * Uses the Host's `defineTool` when it resolved, otherwise `buildTool`, so the
 * result is the same shape either way.
 *
 * @returns {{(options: object): object}} the compiler.
 */
export function createCompiler() {
  if (resolved) return resolved
  return buildTool
}

/**
 * Resolve the Host compiler once and return the synchronous one to use.
 * @returns {Promise<{(options: object): object}>} the compiler.
 */
export async function createToolCompiler() {
  await resolveDefineTool()
  return createCompiler()
}
