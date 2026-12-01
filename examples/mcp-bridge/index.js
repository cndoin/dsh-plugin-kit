/**
 * Bridges one MCP server into DeepSeek Harness.
 *
 * The bundle is configuration-only in practice: fill in `command` and `args`
 * and the Harness owns the process. Nothing here connects until the row is
 * configured, so an unconfigured install is inert rather than failing.
 */
export const inject = ['commands']

export const Config = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'Executable that starts the MCP server.' },
    args: { type: 'array', items: { type: 'string' }, default: [], description: 'Arguments passed to the command.' },
    transport: { type: 'string', enum: ['stdio', 'http'], default: 'stdio' },
    url: { type: 'string', description: 'Endpoint when transport is http.' },
  },
  required: ['command'],
  additionalProperties: false,
}

export function apply(ctx, config) {
  if (!config?.command) {
    ctx.effect(() => () => {})
    return
  }
  ctx.effect(() =>
    ctx.commands.register({
      name: 'mcp-bridge:status',
      description: 'Report whether the bridged MCP server is configured.',
      async execute() {
        return {
          content: [
            {
              type: 'text',
              text: 'mcp-bridge: ' + config.command + ' (' + (config.transport ?? 'stdio') + ')',
            },
          ],
        }
      },
    }),
  )
}
