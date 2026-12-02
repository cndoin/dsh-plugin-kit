/**
 * A deliberately small YAML subset parser.
 *
 * DSH bundle patches are plain YAML: a sequence of mappings, each with an
 * `insert` key holding a sequence of plugin rows. Full YAML would require a
 * dependency; this module covers exactly what `cordis.patch.yml` can express in
 * practice and reports a precise error for anything it does not understand.
 */

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `${message} (line ${line})` : message)
    this.name = 'YamlError'
    this.line = line
  }
}

const INDENT_UNIT = '  '

function stripComment(text) {
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#') {
      if (i === 0 || /\s/.test(text[i - 1])) return text.slice(0, i)
    }
  }
  return text
}

function isBlank(text) {
  return text.trim().length === 0
}

function splitKey(text) {
  let quote = null
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') depth -= 1
    else if (ch === ':' && depth === 0) {
      return [text.slice(0, i).trim(), text.slice(i + 1).trim()]
    }
  }
  return null
}

function parseScalar(raw, line) {
  const text = raw.trim()
  if (text === '') return ''
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  if (/^[\[{]/.test(text)) return parseFlow(text, line)
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10)
  if (/^-?\d*\.\d+$/.test(text)) return Number.parseFloat(text)
  if (/^!!js\b/.test(text)) {
    // `!!js` is part of the DSH patch language, not an error:
    //
    //   "a top-level YAML array of loader patch entries (...; `!!js` expressions allowed)"
    //   (deepseek-ai/deepseek-harness, packages/boot/app-boot/src/profile.ts)
    //
    // It wraps a JavaScript expression the Loader evaluates at compose time. This
    // parser does not evaluate JavaScript, so the value is represented by the
    // expression source and marked, rather than thrown on or silently replaced.
    const source = text.replace(/^!!js\s*/, '').trim()
    const unquoted =
      (source.startsWith('"') && source.endsWith('"')) || (source.startsWith("'") && source.endsWith("'"))
        ? source.slice(1, -1)
        : source
    return { __js: unquoted }
  }
  if (text.startsWith('!!')) {
    throw new YamlError(
      `tags such as "${text.split(/\s/)[0]}" are not supported by this parser`,
      line,
    )
  }
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length > 1) ||
    (text.startsWith("'") && text.endsWith("'") && text.length > 1)
  ) {
    const body = text.slice(1, -1)
    return text.startsWith('"') ? body.replace(/\\(.)/g, (_, c) => unescapeYaml(c)) : body.replace(/''/g, "'")
  }
  return text
}

function unescapeYaml(ch) {
  const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', '0': '\0' }
  return map[ch] ?? ch
}

function parseFlow(text, line) {
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    const body = trimmed.endsWith(']') ? trimmed.slice(1, -1) : null
    if (body === null) throw new YamlError('unterminated flow sequence', line)
    const items = splitFlow(body)
    return items.filter((i) => i.trim() !== '').map((i) => parseScalar(i, line))
  }
  if (trimmed.startsWith('{')) {
    const body = trimmed.endsWith('}') ? trimmed.slice(1, -1) : null
    if (body === null) throw new YamlError('unterminated flow mapping', line)
    const out = {}
    for (const item of splitFlow(body)) {
      if (item.trim() === '') continue
      const pair = splitKey(item.trim())
      if (!pair) throw new YamlError('flow mapping entry must be "key: value"', line)
      out[pair[0].replace(/^["']|["']$/g, '')] = parseScalar(pair[1], line)
    }
    return out
  }
  throw new YamlError('not a flow collection', line)
}

function splitFlow(body) {
  const parts = []
  let quote = null
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  parts.push(body.slice(start))
  return parts
}

/**
 * Parse the YAML subset into plain JavaScript values.
 *
 * @param {string} source
 * @returns {unknown}
 */
export function parseYaml(source) {
  const rawLines = source.split(/\r?\n/)
  const lines = []
  for (let index = 0; index < rawLines.length; index += 1) {
    const original = rawLines[index]
    const withoutComment = stripComment(original)
    if (isBlank(withoutComment)) continue
    if (withoutComment.trim() === '---' || withoutComment.trim() === '...') continue
    const indent = withoutComment.length - withoutComment.trimStart().length
    if (withoutComment.slice(0, indent).includes('\t')) {
      throw new YamlError('tabs are not allowed for indentation; use spaces', index + 1)
    }
    lines.push({
      indent,
      text: withoutComment.trim(),
      line: index + 1,
      blankBefore: index > 0 && isBlank(rawLines[index - 1]),
    })
  }
  if (lines.length === 0) return null
  // A document may be a single flow collection on its own line — `[]`, `{}`.
  // `zhqowo/dsh-whale-tray` ships a patch that is a comment block followed by `[]`
  // and nothing else, which is how a bundle says "this patch intentionally changes
  // nothing". PyYAML reads it as an empty list; this parser tried to parse it as a
  // mapping and reported the file as broken.
  if (lines.length === 1 && /^(\[\]|\{\})$/.test(lines[0].text)) {
    return lines[0].text === '[]' ? [] : {}
  }
  const { value } = parseBlock(lines, 0, lines[0].indent)
  return value
}

function parseBlock(lines, start, indent) {
  const first = lines[start]
  if (first.text.startsWith('- ')) return parseSequence(lines, start, indent)
  if (first.text === '-') {
    return parseSequence(lines, start, indent)
  }
  return parseMapping(lines, start, indent)
}

function parseSequence(lines, start, indent) {
  const out = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line.indent < indent) break
    if (line.indent > indent) {
      throw new YamlError('unexpected indentation inside a sequence', line.line)
    }
    if (!line.text.startsWith('-')) break
    const rest = line.text === '-' ? '' : line.text.slice(2)
    const itemIndent = indent + 2
    if (rest === '') {
      const next = lines[index + 1]
      if (next && next.indent > indent) {
        const { value, next: after } = parseBlock(lines, index + 1, next.indent)
        out.push(value)
        index = after
      } else {
        out.push(null)
        index += 1
      }
      continue
    }
    const pair = splitKey(rest)
    if (pair) {
      // "- key: value" starts a mapping item; remaining keys sit at itemIndent.
      const synthetic = [{ indent: itemIndent, text: rest, line: line.line }]
      let cursor = index + 1
      while (cursor < lines.length && lines[cursor].indent >= itemIndent) {
        synthetic.push(lines[cursor])
        cursor += 1
      }
      const { value } = parseBlock(synthetic, 0, itemIndent)
      out.push(value)
      index = cursor
      continue
    }
    // A plain scalar item can continue on the following lines when they are
    // indented past the dash:
    //   - public_api — published interfaces, schemas, or user-visible
    //     behavior break
    // That is one string, not a new key. `vitas/dsh-jev-subagent-dispatch` writes
    // exactly this and PyYAML accepts it; without this, the whole file was
    // reported as unparseable.
    let text = rest
    let next = index + 1
    while (next < lines.length && lines[next].indent > indent) {
      text += ` ${lines[next].text}`
      next += 1
    }
    out.push(parseScalar(text, line.line))
    index = next
  }
  return { value: out, next: index }
}

function parseMapping(lines, start, indent) {
  const out = {}
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line.indent < indent) break
    if (line.indent > indent) {
      throw new YamlError('unexpected indentation inside a mapping', line.line)
    }
    if (line.text.startsWith('- ')) break
    const pair = splitKey(line.text)
    if (!pair) {
      throw new YamlError(`expected "key: value", found "${line.text}"`, line.line)
    }
    const [key, rawValue] = pair
    const cleanKey = key.replace(/^["']|["']$/g, '')
    if (rawValue === '') {
      const next = lines[index + 1]
      if (next && next.indent > indent) {
        const { value, next: after } = parseBlock(lines, index + 1, next.indent)
        out[cleanKey] = value
        index = after
      } else if (next && next.indent === indent && next.text.startsWith('- ')) {
        out[cleanKey] = []
        index += 1
      } else {
        out[cleanKey] = null
        index += 1
      }
      continue
    }
    if (rawValue === '|' || rawValue === '>' || rawValue.startsWith('|') || rawValue.startsWith('>')) {
      const folded = rawValue.startsWith('>')
      const body = []
      let cursor = index + 1
      let blockIndent = null
      while (cursor < lines.length) {
        const candidate = lines[cursor]
        if (candidate.indent <= indent) break
        if (blockIndent === null) blockIndent = candidate.indent
        body.push(candidate.text)
        cursor += 1
      }
      out[cleanKey] = folded ? body.join(' ') : body.join('\n')
      index = cursor
      continue
    }
    out[cleanKey] = parseScalar(rawValue, line.line)
    index += 1
  }
  return { value: out, next: index }
}

export const __testing = { INDENT_UNIT }
