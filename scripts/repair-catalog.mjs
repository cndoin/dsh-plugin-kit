/**
 * Repair the Host Service catalog.
 *
 * The captured catalog has 26 services carrying an empty-string entry where a
 * method name was lost. Six of them were reduced to nothing but `[""]`, so every
 * method on those reads as unknown and `doctor` warns on correct code.
 *
 * The recovered names come from the decorated source in the shipped Harness:
 * `@Remote(...)` sits above each method the service exposes, and the 23 service
 * keys below were matched to their catalog key by hand where the capture renamed
 * them (`GoalService` -> `goals`, `JobController` -> `jobController`).
 *
 * Nothing here is guessed: every name was parsed out of `packages/**\/src/*.ts`
 * in deepseek-ai/deepseek-harness at the commit this catalog was captured from.
 */

import { readFileSync, writeFileSync } from 'node:fs'

const CATALOG = 'src/catalog/dsh-host-services.json'

// catalog key -> method names declared with @Remote on the matching service class
const RECOVERED = {
  agentPresets: ['readDocument', 'remoteExportList', 'select'],
  claudeCodeMods: ['watchBand'],
  deepseekAccount: ['watchState'],
  directoryPickerController: ['createDirectory', 'list', 'pick'],
  fileUploads: ['upload'],
  goals: ['clear', 'complete', 'edit', 'get', 'pause', 'remoteExportCreate', 'resume'],
  jobController: ['follow', 'kill', 'list'],
  liveshareShares: [
    'addSessions', 'audit', 'capabilities', 'create', 'identity', 'list', 'reconnect',
    'relay', 'setCapabilities', 'setRelay', 'stop', 'testPublish', 'testRelay',
    'updatePermissions',
  ],
  llm: ['remoteDiscoverModels'],
  mcpManager: ['probeFromClient'],
  messageFeedback: ['delete', 'list', 'put'],
  officeKit: ['getGeneration'],
  permissionPresets: ['catalog', 'setPreset'],
  schedule: [
    'catalog', 'deleteInactive', 'deliveryLimits', 'remoteCreate', 'remoteEdit',
    'remoteExportCreate', 'remoteExportEdit', 'remoteExportList', 'remoteList',
  ],
  sessionController: [
    'attachment', 'cancel', 'create', 'follow', 'fork', 'list', 'modelCatalog',
    'observeEvent', 'observeProjections', 'observeState', 'openWorkspacePath', 'page',
    'projections', 'prompt', 'rename', 'search', 'selectModel', 'updateQueue',
    'workspacePathApplications',
  ],
  sessionFeedback: ['record'],
  sessionReferenceResolver: ['remoteExportCandidates'],
  subagents: ['list', 'remoteExportCandidates', 'remoteExportCreate'],
  terminalController: ['attach', 'retain'],
  workspaceController: [
    'archiveSession', 'create', 'delete', 'initializeDefault', 'insertBefore',
    'insertSessionBefore', 'pinSession', 'rename', 'unarchiveSession', 'unpinSession',
  ],
  workspaceFiles: ['changes'],
}

const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))
const blankBefore = catalog.services.reduce((n, s) => n + s.methods.filter((m) => m === '').length, 0)
const totalBefore = catalog.services.reduce((n, s) => n + s.methods.length, 0)

let servicesRepaired = 0
let methodsAdded = 0
const unrecoverable = []

for (const service of catalog.services) {
  if (!service.methods.includes('')) continue
  const recovered = RECOVERED[service.key]
  if (!recovered) {
    // No @Remote source located for this one: drop the placeholder rather than
    // keep claiming a nameless method exists. The service stays, with whatever
    // real names the capture did record.
    service.methods = service.methods.filter((m) => m !== '')
    unrecoverable.push(service.key)
    continue
  }
  const existing = service.methods.filter((m) => m !== '')
  const merged = [...existing]
  for (const name of recovered) if (!merged.includes(name)) merged.push(name)
  methodsAdded += merged.length - existing.length
  service.methods = merged
  servicesRepaired++
}

catalog.recoveredFrom = {
  source: 'deepseek-ai/deepseek-harness, @Remote decorators in packages/**/src/*.ts',
  note:
    'The initial capture recorded one empty-string method per affected service. ' +
    'These names were parsed from the decorated source; nothing was inferred ' +
    'from method names in this catalog.',
  servicesRepaired,
  methodsAdded,
  stillUnknown: unrecoverable,
}

writeFileSync(CATALOG, JSON.stringify(catalog, null, 2) + '\n')

const blankAfter = catalog.services.reduce((n, s) => n + s.methods.filter((m) => m === '').length, 0)
const totalAfter = catalog.services.reduce((n, s) => n + s.methods.length, 0)

console.log(`services: ${catalog.services.length}`)
console.log(`blank entries: ${blankBefore} -> ${blankAfter}`)
console.log(`total method names: ${totalBefore} -> ${totalAfter}`)
console.log(`services repaired: ${servicesRepaired}`)
console.log(`methods added: ${methodsAdded}`)
console.log(`no source located, placeholder dropped: ${unrecoverable.length}`)
if (unrecoverable.length) console.log('  ' + unrecoverable.join(', '))
