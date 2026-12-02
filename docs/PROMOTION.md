# dsh-service-check 推广素材

> ## ⚠️ 暂时不要发这三段文案
>
> `npx dsh-service-check` 装到的**不是这个仓库的代码**：npm 上 `dsh-service-check` 目前没有人占用，只是本项目没有发布（缺 npm 账号与 token）。
>
> 详情与处理方案见 [BLOCKED-npm-name.md](BLOCKED-npm-name.md)。
>
> **文案里的安装方式用的是 `github:cndoin/dsh-service-check`，不是 `npx`。** `npx` 目前会 404（包名没人占用），但 git 安装路径是实测可用的——见 README 的 Install 一节。

三份可直接复制的文案，按平台分布。**发不发、什么时候发，由你决定。**

---

## 一、V2EX（中文，发在 /go/programmer 或 /go/create）

**标题**

```
[开源] dsh-service-check — 写 DSH 插件前先跑一遍检查，省掉"装上去才发现名字显示成包名"
```

**正文**

```
DeepSeek Harness 没有官方插件市场，几个社区市场的元数据格式还不统一。
写插件时真正耗时的不是写代码，是这些：

- package.json 少了 "type": "module"，装上去直接不加载，但没有任何报错
- cordis.patch.yml 里 row 的 id 重复了，后一个悄悄覆盖前一个
- meta.title 没写，Plugin Manager 里显示的是包名
- meta.detail 指向一个不存在的文件，详情页直接显示错误，不会回退到 README

这些问题都不难查，但每次都要翻文档 + 装上去试错。

所以写了 dsh-service-check，零依赖，一条命令：

  git clone https://github.com/cndoin/dsh-service-check && cd dsh-service-check && node bin/dsh-service-check.js new ../my-plugin --template theme
  node bin/dsh-service-check.js doctor ../my-plugin

doctor 覆盖 38 条规则：清单字段、patch 操作、插件行、client 半边、显示元数据。
退出码 0/1/2，可以直接当 CI 门禁用。

几个我特意做的取舍：

1. YAML 解析器是自己写的子集。我知道这违反"不造轮子"，但为了零依赖 + clone 即可运行，
   我认为值得。代价是锚点、别名、!!js 标签会显式报错而不是静默半解析——
   与其给你一个解析了一半的 patch，不如直接告诉你哪一行不支持。

2. doctor 不激活插件。所以它验证不了你依赖的 Service 在已装版本里到底存不存在。
   这是真实局限，写在 README 的 Limits 里了。

167 个测试，4 个模板（theme / mcp / tool / decoration），examples/ 里有生成产物。

https://github.com/cndoin/dsh-service-check

MIT 许可。

有 DSH 插件踩过什么坑，欢迎在 issue 里说，能加进 doctor 的规则我就加。
```

---

## 二、Reddit r/DeepSeekHarness（英文）

**Title**

```
dsh-service-check — scaffold DSH bundles that already satisfy the Loader, then check before you install
```

**Body**

```
DSH has no official plugin marketplace, and the community ones disagree on metadata.
The expensive part of writing a plugin isn't the code — it's these:

- a missing `"type": "module"` means the bundle silently never loads
- a duplicate row `id` in `cordis.patch.yml` quietly overrides the earlier row
- no `meta.title` in `locale/en.json`, and Plugin Manager shows your package name
- a `meta.detail` pointing at a missing file shows the failure instead of falling back to the README

None are hard to find, but each one costs a doc dive plus a reinstall to confirm.

So: `dsh-service-check`. Zero dependencies, two commands.

```
git clone https://github.com/cndoin/dsh-service-check && cd dsh-service-check && node bin/dsh-service-check.js new ../my-plugin --template theme
node bin/dsh-service-check.js doctor ../my-plugin
```

`doctor` covers 46 rules across the manifest, patch operations, plugin rows, the client half,
and display metadata. Exit codes are 0/1/2, so it drops straight into CI.

Two deliberate tradeoffs:

1. **The YAML parser is a hand-written subset.** That's normally a bad idea. I did it to keep
   the package at zero dependencies so a clone runs immediately. The cost: anchors, aliases and `!!js`
   tags raise an explicit error with a line number rather than half-parsing. A half-parsed patch
   is worse than a refusal.

2. **`doctor` never activates the plugin.** So it cannot tell you whether a Service you depend on
   exists in your installed DSH version. That limitation is stated in the README rather than
   papered over.

167 tests, 4 templates (theme / mcp / tool / decoration), and `examples/` holds the generated
output so you can read it without running anything.

https://github.com/cndoin/dsh-service-check

If you've hit a DSH plugin pitfall that `doctor` should catch, open an issue — I'll add the rule.
```

---

## 三、Hacker News（Show HN，英文）

**Title**

```
Show HN: DSH Plugin Kit – Scaffold and lint DeepSeek Harness plugins
```

**Body**

```
DeepSeek Harness is an open-source agent harness where every component is a plugin, built on
the Cordis composability framework. It has no official plugin marketplace; several community
marketplaces exist with different metadata conventions, and none validates a plugin before install.

A DSH bundle is a package whose package.json declares dsh.bundle.patch, plus a Cordis YAML patch
that inserts plugin rows. The failure modes are quiet ones: omit "type": "module" and the bundle
never loads, with no error. Duplicate a row id and the earlier row is silently overridden. Skip
meta.title and Plugin Manager displays your package name where a title belongs.

dsh-service-check generates a bundle that already satisfies those contracts, and checks an existing
one before you install it.

    git clone https://github.com/cndoin/dsh-service-check && cd dsh-service-check && node bin/dsh-service-check.js new ../my-plugin --template theme
    node bin/dsh-service-check.js doctor ../my-plugin

46 rules across the manifest, patch operations, plugin rows, the client half and display metadata.
Exit codes 0/1/2, usable as a CI gate.

Two things worth flagging rather than burying:

The YAML parser is a hand-written subset of what a patch can express. I'd normally reach for a
library, but keeping the package dependency-free is what makes a clone runnable with no install step, and the patch
language is small and closed. Unsupported constructs — anchors, aliases, !!js tags — raise an
error with a line number instead of producing a half-parsed patch.

doctor checks structure and metadata; it does not activate the plugin. So it cannot verify that a
Service name you depend on actually exists in your installed DSH version. That's a real gap and
it's written into the README's Limits section.

167 tests, 4 templates, and examples/ contains four generated bundles so the output is readable
without running the generator.

https://github.com/cndoin/dsh-service-check
```

---

## 四、我建议的发法

| 平台 | 时机 | 理由 |
|---|---|---|
| **V2EX** | 先发 | 中文、反馈快，DSH 中文用户密度高 |
| **r/DeepSeekHarness** | V2EX 之后 1-2 天 | 该 subreddit 就是插件分享场，最精准 |
| **Show HN** | 最后 | 门槛最高，需要前两个平台有反馈后改进了一版再发 |

**别同一个小时全发。** 三个平台同时发，任何一个出问题都会同时暴露。
