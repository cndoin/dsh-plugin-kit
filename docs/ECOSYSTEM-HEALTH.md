# DSH plugin ecosystem: health report

Data collected 2026-12-01 by checking every `github.com/owner/repo` link in the five
curated DSH plugin lists, 830 unique repositories in total. Not a sample.

Produced with [`dsh-service-check links`](https://github.com/cndoin/dsh-service-check).
The raw observation set is reproducible: re-running the same command on the same
lists today should produce this report plus whatever has rotted since.

## Headline

| | |
| --- | --- |
| Unique repositories linked | **830** |
| Resolve and are not archived | **784 (94.5%)** |
| Archived | 29 |
| Deleted (404) | **17** |
| Median stars | **7** |

## Correction: the star total, and what it was hiding

The first version of this report led with "586,200 stars across the set" and a
top-ten share of 81.4%. **That number is not a measure of the plugin ecosystem.**

The link set includes the host itself. `deepseek-ai/deepseek-harness` alone
carries 289,614 stars, so it contributed **49.4%** of the total while being the
thing the plugins plug into, not a plugin. Counting it made the ecosystem look
roughly twice as popular as it is.

Excluding the host and recomputing:

| | With the host | Host excluded |
| --- | ---: | ---: |
| Repositories | 784 | **783** |
| Total stars | 586,200 | **296,586** |
| Top one repository | 49.4% of total | 12.6% of total |
| Top ten share | 81.4% | **66.1%** |
| Median | 7 | **7** |

The median does not move, which is the useful part: the long tail was real, and
only the headline total was inflated.

### The number that actually describes the plugin market

Breaking the 783 down by what the repository is:

| Kind | Count | Median stars | Highest |
| --- | ---: | ---: | ---: |
| **Plugins** | **698** | **7** | **10,700** |
| Curated lists | 11 | 535 | 26,002 |
| Infrastructure (desktop, market, guides) | 48 | 7 | 37,155 |
| Other | 26 | 5 | 37,225 |

**The most-starred actual plugin has 10,700 stars.** Everything above that is a
list, a desktop shell, or a tool that merely carries the topic. Judging a new
plugin against a 26,000-star list entry is comparing it to a directory, not to a
competitor.

A median of 7 across 698 plugins means half the ecosystem has under seven stars.
That is the honest scale of the thing: a small, young, long-tailed field, not a
land rush.

### What I got wrong, and how

My first attempt to correct this went the other way and was also wrong: I
filtered by whether a repository mentions DSH in its name, description or topics
and concluded "most of them are not DSH at all". That filter returned 775 of 784
as DSH-related, so the claim was false — the link set was almost entirely
on-topic.

The real problem was narrower than either version: the set was on-topic, and one
member of it was the host. Both the original figure and my first correction are
recorded here rather than quietly replaced, because a report whose numbers are
meant to be re-checkable should not hide that its author changed his mind.

## Per list

| List | Links | Deleted | Archived | Resolve |
| --- | ---: | ---: | ---: | ---: |
| `kejixiaoliang/awesome-dsh-plugins` | 353 | 7 | 11 | 94.9% |
| `Anil-matcha/awesome-dsh-plugin` | 342 | 6 | 10 | 95.3% |
| `walkinglabs/awesome-deepseek-harness-plugins` | 285 | 1 | 18 | 93.3% |
| `Alex-Yanggg/awesome-DSH-plugin` | 80 | 3 | 3 | 92.5% |
| `DshMarketPlace/awesome-dsh-plugin` | 67 | 1 | 1 | 97.0% |

Two of these lists already carry an archived marker convention and use it
inconsistently; the other three mark nothing. That is why the archived counts do
not track the missing-link counts.

## The 17 deleted repositories

Every one of these returns 404, so a reader following the entry lands on nothing.

```
1052326311/dsh-plan-lattice
Degurechaff57/dsh-openapi
JasonJin2006/dsh-sound-effects-plugin
RealAlexandreAI/dsh-all-search
RevolutionLA/dsh-dream-skin
SnowCrescenter-tech/dsh-launcher
aerince/dsh-active-context-pruning
dsh-external/cross-harness-cite
dsh-external/dsh-browser-panel
dsh-external/dsh-session-search
fengzhiyushui/dsh-desktop-window
ssjob123/dsh-file-panel-left
suimi8/dsh-test-runner
temotee2103/dsh-ci-co-pilot
wangxiang0605qvq/dsh-auto-compact
yanglongyun/dsh-ramify
ywleeo/dsh-md-preview
```

`dsh-external/*` is worth a separate note: it looks like an organisation namespace
that no longer exists, and three entries point into it.

## Licensing is the bigger finding

| License | Repositories |
| --- | ---: |
| MIT | 555 |
| Apache-2.0 | 75 |
| BSD-3-Clause | 60 |
| **None declared** | **53** |
| NOASSERTION | 31 |
| GPL-3.0 | 4 |
| CC0-1.0 | 3 |
| AGPL-3.0 | 3 |

**53 repositories in these lists declare no license at all.** Under default
copyright, that means nobody may legally reuse, fork or redistribute them, which
is the opposite of what a "here is a plugin you can install" list implies.

Four repositories with more than 100 stars have no declared license:

| Stars | Repository |
| ---: | --- |
| 6,498 | `deepseek-ai/awesome-deepseek-agent` |
| 411 | `kingOfSoySauce/dsh-liang-skin` |
| 277 | `Devin-AXIS/jev-dsh-decision` |
| 165 | `yjh051108/dsh-super-injector` |

The `NOASSERTION` rows are a different problem: GitHub recognised a license file
but could not identify it, usually a hand-edited or truncated `LICENSE`.

## What the star distribution says

Median stars is **7** across 783 repositories. The top ten account for **66.1%** of
296,586 stars once the host is excluded, and 12.6% of that sits in a single
repository that is a curated list, not a plugin.

- 60 repositories have zero stars.
- 122 have at least 100.
- 602 sit between 1 and 99.

So the ecosystem is not "mostly popular" or "mostly dead": it is a long tail with a
sharp head. A new plugin's realistic competition is the median, not the top — and
the top of this list is mostly directories and desktop shells anyway.

The narrower, more useful reading is in the correction section above: of 698 real
plugins the median is 7 and the highest is 10,700. That is the field a new plugin
actually enters.

## Method, and what this report does not establish

- Every link was resolved through the GitHub API and classified by HTTP status:
  404 and 451 are dead, `archived: true` is archived, a 403 or 429 is `unknown`
  and is excluded from the counts rather than being called broken. No link in this
  run came back unknown.
- A repository that redirects to a different slug is counted as resolving. Renames
  are not rot.
- Star counts and push dates are a single observation on 2026-12-01, not a trend.
- "Deleted" means the API returned 404 for that owner/name today. It does not
  distinguish deletion from a rename to an unrecorded new name, though a rename
  would normally redirect.
- The lists were read at their default branch as of the collection time; a list
  updated after that may differ.

## Reproducing

```bash
git clone https://github.com/cndoin/dsh-service-check
cd dsh-service-check && npm install
node bin/dsh-service-check.js links path/to/README.md --json
```
