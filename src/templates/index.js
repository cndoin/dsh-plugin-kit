/**
 * Ready-made bundle templates.
 *
 * Each template is a small set of files layered on top of the base scaffold, so
 * a template only expresses what it changes. `scaffold` writes the base first
 * and then applies the template overlay.
 */

const ICON_THEME = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Theme icon">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22c1c3"/>
  </linearGradient></defs>
  <rect x="4" y="4" width="56" height="56" rx="14" fill="url(#g)"/>
  <path d="M32 16a16 16 0 100 32 12 12 0 010-32z" fill="#fff" opacity=".92"/>
</svg>
`

const ICON_MCP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="MCP bridge icon">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#0f766e"/>
  <path d="M22 22v20M42 22v20M22 32h20" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
</svg>
`

/** @type {Record<string, {description: string, kind: string, files: (ctx: {name: string, id: string}) => Record<string, string>}>} */
export const TEMPLATES = {
  theme: {
    description: 'Registers CSS custom properties so the Web page can be restyled.',
    kind: 'host',
    files: ({ id }) => ({
      'icon.svg': ICON_THEME,
      'index.js': `/**
 * Registers a set of CSS custom properties on the document root.
 *
 * Values are plain strings, so a theme can also be shipped as configuration
 * rather than code. The effect removes what it added when the plugin unloads.
 */
export const Config = {
  type: 'object',
  properties: {
    accent: { type: 'string', default: '#7c5cff', description: 'Accent colour for controls.' },
    radius: { type: 'string', default: '10px', description: 'Corner radius for panels.' },
  },
  additionalProperties: false,
}

export function apply(ctx, config) {
  const settings = config ?? {}
  ctx.effect(() => {
    const root = document?.documentElement
    if (!root) return () => {}
    const applied = {
      '--dsh-accent': settings.accent ?? '#7c5cff',
      '--dsh-radius': settings.radius ?? '10px',
    }
    for (const [key, value] of Object.entries(applied)) root.style.setProperty(key, value)
    return () => {
      for (const key of Object.keys(applied)) root.style.removeProperty(key)
    }
  })
}
`,
      'README.md': `# ${id}

Registers CSS custom properties on the Web page so containers and controls can be restyled.

## Configure

| Key | Default | Meaning |
| --- | --- | --- |
| \`accent\` | \`#7c5cff\` | Accent colour |
| \`radius\` | \`10px\` | Corner radius |
`,
    }),
  },

  mcp: {
    description: 'Wraps an MCP server so its tools appear as agent tools.',
    kind: 'host',
    files: ({ id }) => ({
      'icon.svg': ICON_MCP,
      'index.js': `/**
 * Bridges one MCP server into DeepSeek Harness.
 *
 * The bundle is configuration-only in practice: fill in \`command\` and \`args\`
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
      name: '__ID__:status',
      description: 'Report whether the bridged MCP server is configured.',
      async execute() {
        return {
          content: [
            {
              type: 'text',
              text: '__ID__: ' + config.command + ' (' + (config.transport ?? 'stdio') + ')',
            },
          ],
        }
      },
    }),
  )
}
`,
      'README.md': `# ${id}

Bridges an MCP server into DeepSeek Harness as agent tools.

## Configure

| Key | Required | Meaning |
| --- | --- | --- |
| \`command\` | yes | Executable that starts the MCP server |
| \`args\` | no | Arguments passed to it |
| \`transport\` | no | \`stdio\` (default) or \`http\` |
| \`url\` | http only | Endpoint |

An install with no \`command\` is inert: it loads and does nothing rather than failing.
`,
    }),
  },

  tool: {
    description: 'Adds one callable agent tool with a validated schema.',
    kind: 'tool',
    files: () => ({}),
  },

  decoration: {
    description: 'Renders a small element into the conversation composer dock.',
    kind: 'ui',
    files: () => ({}),
  },
}

export function templateNames() {
  return Object.keys(TEMPLATES)
}
