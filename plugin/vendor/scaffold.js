/**
 * Generate a runnable DSH bundle.
 *
 * The output mirrors the shapes documented for DSH bundles: a package whose
 * `package.json` declares `dsh.bundle.patch`, a Cordis patch that inserts one
 * row, and (for the UI kind) a client half that registers into a live Slot.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { TEMPLATES } from './templates/index.js'

export const PLUGIN_KINDS = {
  host: {
    label: 'Host plugin (registers a Service or Event listener)',
    needsClient: false,
  },
  tool: {
    label: 'Agent tool (adds a callable tool)',
    needsClient: false,
  },
  ui: {
    label: 'UI decoration (renders into a Web Slot)',
    needsClient: true,
  },
}

function toKebab(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function validateName(name) {
  if (!name) throw new Error('a package name is required')
  const bare = name.startsWith('@') ? name.split('/')[1] ?? '' : name
  if (!/^[a-z0-9][a-z0-9-]*$/.test(bare)) {
    throw new Error(`"${name}" is not a usable package name; use lowercase words separated by dashes`)
  }
  return name
}

function manifestFor(name, kind, description) {
  const exportsMap = {
    '.': './index.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  }
  const files = ['index.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md', 'LICENSE']
  const dsh = { bundle: { patch: './cordis.patch.yml' } }
  if (PLUGIN_KINDS[kind].needsClient) {
    exportsMap['./client'] = './client.js'
    files.push('client.js')
    dsh.client = {
      platform: 'web',
      immediately: true,
      inject: ['@deepseek-ai/dsh-client-ui-conversation'],
    }
  }
  return {
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    description,
    exports: exportsMap,
    files,
    dsh,
    keywords: ['deepseek-harness', 'dsh', 'dsh-plugin', 'cordis'],
    license: 'MIT',
    engines: { node: '>=20' },
  }
}

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Plugin icon">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#1b6fd6"/>
  <path d="M20 34l8 8 16-18" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`

function hostSource(id) {
  return `/** Host half of the ${id} bundle. */
export function apply(ctx) {
  ctx.effect(() => {
    // Register Services or Event listeners here; return their cleanup.
    return () => {}
  })
}
`
}

function toolSource(id) {
  return `/** Adds one callable tool to the agent that mounts this bundle. */

export const inject = ['tools']

/**
 * Build the tool definition passed to \`ctx.tools.register()\`.
 *
 * \`register()\` does not compile anything: it stores \`parameters\` and the request
 * builder forwards that value as the tool's \`input_schema\`. So \`parameters\` here
 * must already be a JSON Schema document, not the property map \`defineTool\`
 * takes. Writing it out keeps this bundle loadable without resolving
 * \`@deepseek-ai/dsh-tools\`, which a plugin cannot do from its own directory.
 *
 * If you would rather use the property-map DSL, import \`defineTool\` from
 * \`@deepseek-ai/dsh-tools\` and pass the map to that instead — but the import must
 * resolve in the profile that loads you, so keep it out of the hot path here.
 */
function defineTool(definition) {
  return definition
}

export const Config = {
  type: 'object',
  properties: {
    greeting: { type: 'string', default: 'hello', description: 'Text the tool returns.' },
  },
  additionalProperties: false,
}

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.tools.register(defineTool({
      name: '${id.replace(/[^a-z0-9]+/gi, '_')}',
      description: 'Returns a greeting. Replace this with the real capability.',
      // A JSON Schema document, because ctx.tools.register() stores parameters
      // as-is and the request builder forwards it as the tool input_schema.
      // (defineTool is the other way round: it takes a property map and compiles
      // it into this shape.)
      parameters: {
        type: 'object',
        properties: { who: { type: 'string', description: 'Who to greet.' } },
        additionalProperties: false,
      },
      async execute(args) {
        const who = args?.who ?? 'world'
        // Return the canonical value declared by output.schema — not content.
        // The executor projects it through output.render.
        return { text: config.greeting + ', ' + who }
      },
      // Mandatory. ctx.tools.register() validates this before anything else:
      //   throw new TypeError('tool "<name>" must declare output { schema, render, presentationMeta? }')
      // Unlike parameters, output.schema IS a JSON Schema document.
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          // output.schema is a JSON Schema document, so required is the
          // document-level array, not a per-property flag. Writing
          // text: { type: 'string', required: true } is refused outright:
          //   unsupported JSON schema: schema.properties.text.required is not
          //   supported on type "string"
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        render: (args, value) => [{ type: 'text', text: value.text }],
      },
    })),
  )
}
`
}

function clientSource(name, id) {
  return `window.__ModuleLoader__.load({
  id: '${name}',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function Decoration() {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            padding: '2px 8px',
            borderRadius: 999,
            background: 'var(--dsh-color-surface-muted, rgba(127,127,127,.16))',
            color: 'inherit',
          },
        },
        h('span', { 'aria-hidden': true }, '\\u2713'),
        h('span', null, '${id}'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: '${id}', order: 5 },
            Decoration,
          ),
        )
      },
    }
  },
})
`
}

/**
 * Scaffold a bundle into `targetDir`.
 *
 * @param {string} targetDir Destination directory; created when absent.
 * @param {{ name?: string, kind?: keyof PLUGIN_KINDS, template?: string, description?: string, force?: boolean }} options
 */
export async function scaffold(targetDir, options = {}) {
  const dir = resolve(targetDir)
  let kind = options.kind ?? 'host'
  const description = options.description ?? `A DeepSeek Harness plugin created by dsh-service-check.`
  let overlay = {}

  if (options.template) {
    const template = TEMPLATES[options.template]
    if (!template) {
      throw new Error(
        `unknown template "${options.template}"; expected one of ${Object.keys(TEMPLATES).join(', ')}`,
      )
    }
    if (!options.kind) kind = template.kind
    const name = validateName(options.name ?? toKebab(basename(dir)))
    const id = name.startsWith('@') ? name.split('/')[1] : name
    overlay = template.files({ name, id })
  }

  if (!PLUGIN_KINDS[kind]) {
    throw new Error(`unknown plugin kind "${kind}"; expected one of ${Object.keys(PLUGIN_KINDS).join(', ')}`)
  }
  const name = validateName(options.name ?? toKebab(basename(dir)))
  const id = name.startsWith('@') ? name.split('/')[1] : name

  if (existsSync(dir) && !options.force) {
    throw new Error(`"${dir}" already exists; pass --force to write into it`)
  }

  await mkdir(join(dir, 'locale'), { recursive: true })

  const files = {
    'package.json': `${JSON.stringify(manifestFor(name, kind, description), null, 2)}\n`,
    'cordis.patch.yml': `- insert:\n    - id: ${id}\n      name: '${name}'\n`,
    'index.js': kind === 'tool' ? toolSource(id) : hostSource(id),
    'locale/en.json': `${JSON.stringify(
      {
        meta: {
          title: id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
          description,
        },
      },
      null,
      2,
    )}\n`,
    'icon.svg': ICON_SVG,
    'README.md': `# ${id}\n\n${description}\n\n## Install\n\nInstall this directory in DeepSeek Harness through **Plugins** > **Add plugin**, or use\n\`dsh-service-check\`'s own checker first:\n\n\`\`\`\nnpx dsh-service-check doctor .\n\`\`\`\n`,
    'LICENSE': 'MIT License\n\nCopyright (c) the authors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.\n',
  }

  if (PLUGIN_KINDS[kind].needsClient) files['client.js'] = clientSource(name, id)

  // A template only states what it replaces, so the base stays authoritative.
  for (const [relative, content] of Object.entries(overlay)) {
    files[relative] = content.replaceAll('__ID__', id)
  }

  const written = []
  for (const [relative, content] of Object.entries(files)) {
    const file = join(dir, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content, 'utf8')
    written.push(relative)
  }
  return { dir, name, kind, template: options.template ?? null, written }
}
