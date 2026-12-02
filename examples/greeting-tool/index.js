/** Adds one callable tool to the agent that mounts this bundle. */

export const inject = ['tools']

export const Config = {
  type: 'object',
  properties: {
    greeting: { type: 'string', default: 'hello', description: 'Text the tool returns.' },
  },
  additionalProperties: false,
}

/**
 * The output declaration every registration needs: the Host throws at load when
 * it is missing.
 *
 * `parameters` and `output.schema` do not have the same shape. `parameters` is a
 * map of property name to value schema, and a property marks itself with
 * `required: true`. `output.schema` is a real JSON Schema document.
 */
const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
}

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.tools.register({
      name: 'greeting_tool',
      description: 'Returns a greeting. Replace this with the real capability.',
      parameters: { who: { type: 'string', description: 'Who to greet.' } },
      async execute(args) {
        const who = args?.who ?? 'world'
        // A canonical value; the executor projects it through output.render.
        return { text: `${config.greeting}, ${who}` }
      },
      output: OUTPUT,
    }),
  )
}
