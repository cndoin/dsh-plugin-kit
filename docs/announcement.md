# Announcing this project

Two venues were prepared. Both refused the write for the same reason, so this
file records what was drafted and what is needed to finish it.

## Blocked

| venue | category | result |
| --- | --- | --- |
| `deepseek-ai/deepseek-harness` | Show Your Plugins! | `FORBIDDEN` |
| `awesome-dsh-plugin/awesome-dsh-plugin` | Plugins | `FORBIDDEN` |

The error in both cases:

```
Although you appear to have the correct authorization credentials, the `<org>`
organization has enabled OAuth App access restrictions, meaning that data access
to third-parties is limited.
```

Reading works, including the discussion lists and their bodies. Writing does
not — `createDiscussion` and `addDiscussionComment` are both refused.

**This is an organisation setting, not a token scope and not something this
repository can change.** No amount of retrying, no different query, and no code
change here affects it.

## To unblock

Either:

1. The organisation owner approves the OAuth app under
   `https://github.com/organizations/<org>/settings/oauth_application_policy`, or
2. A fine-grained personal access token with discussion write permission is used
   in place of the OAuth app.

## The drafts

Both are written to the format those categories already use — what it does, why
it is needed, the limits stated plainly, and installation. Neither uses
superlatives; the reviewers in those venues check the claims against the
repository.

### deepseek-harness → Show Your Plugins!

Title: `dsh-service-check：装之前校验插件注入的 Host Service 与方法是否真实存在`

Bilingual, matching the three other posts in that category.

### awesome-dsh-plugin → Plugins

Title: `plugin:cndoin/dsh-service-check — 装之前校验注入的 Host Service 与方法是否真实存在`

Uses the `plugin:owner/repo` prefix the category already uses for entries, and
follows the structure of `#20087` (dsh-sweeper): a concrete failure, what the tool
does about it, then the honest limits.

## What is already in place instead

The catalogue submission runs through a pull request rather than a discussion,
and that path works:

- `awesome-dsh-plugin/awesome-dsh-plugin#20507` — one file, one commit,
  `validateEntries` clean over all 14,284 entries.

An announcement post would add visibility on top of the listing. It is not a
prerequisite for being listed.
