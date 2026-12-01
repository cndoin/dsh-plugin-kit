# Usage

## Get the command

This repository is not on npm, because the `dsh-plugin-kit` name on npm belongs to someone else.
Clone it and link it once:

```sh
git clone https://github.com/cndoin/dsh-plugin-kit
cd dsh-plugin-kit
npm link            # provides `dsh-plugin-kit` and `dshpk` on your PATH
```

Without linking, every command below also works as
`node /path/to/dsh-plugin-kit/bin/dsh-plugin-kit.js …`.

## Generate a bundle

```sh
dsh-plugin-kit new my-plugin --kind ui --description "Shows X in the composer dock"
```

`--kind` decides what gets generated:

| Kind | Generates | Use when |
| --- | --- | --- |
| `host` | `index.js` with `export function apply(ctx)` | Registering a Service or an Event listener |
| `tool` | `index.js` with a tool registration and a `Config` schema | Adding a capability the agent can call |
| `ui` | the above plus `client.js` that registers a Slot | Rendering something in the Web page |

Then install the directory in DeepSeek Harness through **Plugins** > **Add plugin**.

## Check before installing

```sh
dsh-plugin-kit doctor my-plugin
```

Exit code is `0` when every bundle passes, `1` when any bundle has an error, `2` when no bundle
was found. That makes it usable directly as a CI step:

```yaml
- run: dsh-plugin-kit doctor --quiet .   # fails the job on errors
```

## Read the report

Diagnostics are grouped by rule id. Errors mean DSH will not load the bundle; warnings mean it
loads but not the way you expect.

```
my-plugin
  ✖ row/id-duplicate  row id "main" appears more than once
  ⚠ meta/icon  no icon is exported
      Plugin Manager falls back to generic artwork.

  1 error, 1 warning
```

## Check a monorepo

`doctor` walks the directory it is given and checks every package that declares `dsh.bundle`, so a
repository holding several plugins needs one command:

```sh
dsh-plugin-kit doctor packages/
```

## Use it from code

```js
import { checkBundle, findBundles, parseYaml } from 'dsh-plugin-kit'

for (const { dir } of await findBundles('.')) {
  const result = await checkBundle(dir, { parseYaml })
  if (!result.ok) process.exitCode = 1
}
```
