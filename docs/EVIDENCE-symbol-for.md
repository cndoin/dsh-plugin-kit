# Evidence for discussion #8924: does `Symbol.for` actually fix the dual-copy hazard?

Short answer: **yes, measured, not assumed.** This file exists because the finding
cannot be posted — `deepseek-ai` blocks OAuth App writes — and a measured result
should not be lost because the account that produced it cannot reach the thread.

Verified against `@deepseek-ai/dsh-tools@0.2.0-rc.2`, the version the discussion
reports against.

## The claim under test

`packages/core/tools/src/index.ts:480` (built: `lib/index.js:2526`):

```js
const TOOL_RUNTIME_SCHEDULER = Symbol("@deepseek-ai/dsh-tools.scheduler")
```

`agent-loop` imports this symbol from `@deepseek-ai/dsh-tools`. When the profile
carries its own copy and the CLI nests another, the import resolves to copy A while
the registry was populated by copy B. `ctx.tools[TOOL_RUNTIME_SCHEDULER]` is
`undefined`, and `.prepare(...)` throws
`Cannot read properties of undefined (reading 'prepare')`.

The thread proposes `Symbol.for('@deepseek-ai/dsh-tools.scheduler')` and several
people endorse it. Nobody in the thread says whether it works.

## Method

Copy the installed `lib/index.js` four times:

| directory | content |
| --- | --- |
| `a` / `a2` | as shipped — `Symbol(...)` |
| `b` / `b2` | one line changed to `Symbol.for('@deepseek-ai/dsh-tools.scheduler')` |

`a` and `a2` are byte-identical to each other; so are `b` and `b2`. They must sit in
**separate directories**: two `import`s of the same path are cached to one module
instance, which hides the defect. Separate paths are the two-copy scenario.

## Result

```
as shipped,   two byte-identical copies -> symbols identical = false
proposed fix, two byte-identical copies -> symbols identical = true
```

## What this establishes, and what it does not

1. **The fix works.** `Symbol.for` removes the mismatch. Before this, the proposal
   was reasoning from the language spec; here it is an observation.

2. **It rules out "upgrade to fix" once more.** Two copies that are byte-identical
   still mismatch. The problem is module identity, not version drift.

3. **`Symbol.for` shares only within one realm.** Two copies in one process are
   fine. A future worker or separate-interpreter loader would need its own answer.
   For the situation in the thread, the fix holds.

4. **It repairs lookup, not the duplicate.** Two `dsh-tools` instances still exist;
   types and state still split. The second defence — peer dependency, a singleton
   guard, or a build-time duplicate warning — is still worth doing. `Symbol.for`
   stops the bleeding; it does not remove the wound.

## Reproducing

```sh
# a profile node_modules is needed so the file's own imports resolve
BASE=~/.dsh/profiles/node_modules/__symprobe
SRC=~/.dsh/profiles/node_modules/@deepseek-ai/dsh-tools/lib/index.js

mkdir -p $BASE/{a,a2,b,b2}
cp $SRC $BASE/a/index.mjs; cp $SRC $BASE/a2/index.mjs
sed "s|Symbol(\"@deepseek-ai/dsh-tools.scheduler\")|Symbol.for('@deepseek-ai/dsh-tools.scheduler')|" \
  $SRC > $BASE/b/index.mjs
cp $BASE/b/index.mjs $BASE/b2/index.mjs
```

Then import `a` and `a2`, compare `TOOL_RUNTIME_SCHEDULER`; repeat for `b` and `b2`.

## Why this is in the repository

Because the result is real and the channel is closed. If the organisation policy is
ever lifted — or if someone reading this has the permission — post it at
[deepseek-ai/deepseek-harness#8924](https://github.com/deepseek-ai/deepseek-harness/discussions/8924).

The same restriction blocks the plugin announcement in `announcement.md`.
