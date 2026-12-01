# Plugin Kit

Four agent tools for working on DeepSeek Harness plugins. They exist so a model can
check a bundle it is writing, instead of the author discovering the problem at install
time.

## `dsh_plugin_check`

Takes a directory, finds every package that declares `dsh.bundle`, and reports on:

- the manifest (`type: module`, the patch declaration, exports)
- the Cordis patch (is it valid YAML, does every row have an `id` and `name`)
- the plugin rows (duplicates, missing modules)
- the client half, when one is declared
- display metadata (`meta.title`, `meta.description`, `meta.detail`, the icon)

Nothing is modified. Findings come back with a severity, and errors are what make a
bundle fail to load.

## `dsh_service_lookup`

Browses the 109 Host Services captured from a running Harness, with their descriptions
and recorded method names. Use it before writing `export const inject = [...]`, or to
check whether a method you are about to call exists at all.

## `dsh_inject_suggest`

Proposes an `inject` list from a package name and description, and sketches the first
recorded method for each suggestion. Every suggestion states why it matched, because a
matcher that cannot explain itself is not a suggestion, it is a guess.

## `dsh_catalog_status`

Reports which DSH release the catalog was captured from, which one is installed, and
whether the snapshot has drifted. Check this before trusting a "service not found"
result: the Service may exist in a newer release than the snapshot.

## What these tools do not do

They do not replace [`dsh-doctor`](https://github.com/asdf17128/dsh-doctor) for
diagnosing what a patch replaced, or
[`dsh-plugin-check`](https://github.com/omdsh-dev/dsh-plugin-check) for build traps.
Those cover different ground. This bundle's particular contribution is checking
`inject` names and `ctx.<service>.<method>()` calls against a catalog captured from a
live Host, which catches a misspelled method that loads fine and fails only when it
runs.
