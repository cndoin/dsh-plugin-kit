/**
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
