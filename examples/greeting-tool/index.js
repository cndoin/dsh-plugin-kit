/** Adds one callable tool to the agent that mounts this bundle. */

export const inject = ['tools']

export const Config = {
  type: 'object',
  properties: {
    greeting: { type: 'string', default: 'hello', description: 'Text the tool returns.' },
  },
  additionalProperties: false,
}

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.tools.register({
      name: 'greeting_tool',
      description: 'Returns a greeting. Replace this with the real capability.',
      parameters: {
        type: 'object',
        properties: { who: { type: 'string', description: 'Who to greet.' } },
        additionalProperties: false,
      },
      async execute(args) {
        const who = args?.who ?? 'world'
        return { content: [{ type: 'text', text: `${config.greeting}, ${who}` }] }
      },
    }),
  )
}
