# 待办与阻塞

这份文件记录 `dsh-service-check` 目前做不到的事，以及为什么。写给下一个接手的人（也包括三个月后的我自己）。

## 阻塞：Galaxy Brain 成就

**目标**：在别人的仓库里被采纳 2 个 Discussion 回答。

**当前状态**：被 GitHub 组织级策略挡住。

`deepseek-ai/deepseek-harness` 是最合适的答题场（DSH 用户都在那里，而且我本人就跑在 DSH 上），但该组织启用了 **OAuth App access restrictions**。用当前这条 Composio OAuth 连接给 Discussion 发评论会返回：

```
FORBIDDEN: the `deepseek-ai` organization has enabled OAuth App access restrictions,
meaning that data access to third-parties is limited.
```

**不是权限不足，是组织不允许第三方 OAuth App 写入。** 增加 scope 也解决不了。

**两条出路**：

1. **用户手动发**。我已经写好了一份针对 [discussion #14644](https://github.com/deepseek-ai/deepseek-harness/discussions/14644) 的完整回答草稿（见下方），由用户复制粘贴发出。组织限制不适用于用户本人的登录会话。
2. **换一个组织外的仓库答题**。但那样就跟 DSH 无关了，答起来没有优势。

**顺带发现**：要拿 Galaxy Brain，光发评论不够 —— **必须被提问者标记为"已采纳回答"**。这不可控，取决于问题作者是否回来点那个按钮。因此这是一条**低确定性**路径，不应该作为主要目标。

### 回答草稿：discussion #14644

主题是「升级到 0.2.3-alpha.3 后 MCP stdio 工具消失」。该线程里已经有人给出了两个方向，我的草稿价值在于**指出两者的可观测区分点**，而不是重复它们。

> 两个配置层面的原因已经被这个线程识别出来了，在要更多诊断信息之前都值得先排除。两者都很便宜。
>
> **1. 带 `enabled` 的 server row 不再挂载**
>
> alpha.3 把拒绝逻辑从 row 的 `apply`（只在重启时触发）移到了 row schema：`packages/mcp/mcp-manager/src/server-row.ts` 里的 `enabled: z.never()`。Loader 现在会在启动前就拒绝这个 row，所以 server 从未激活，工具自然一个都不出现。`servers` 字典条目仍然接受 `enabled`；row 必须改用 `disabled: true`。
>
> 如果 Settings 把 server 写成了独立的 `mcp-server-*` row，检查那个 row 有没有 `enabled` 并删掉它。这样不用降级就能在 alpha.3 上恢复工具，而且值得第一个查——它产生的正是"配置了但没有工具"，并且完全没有 transport 错误。
>
> **2. 混合的 tool-registry 安装没有可注册的根**
>
> alpha.3 把 `@deepseek-ai/dsh-tool-executor-native` / `-ptc` 重命名为 `@deepseek-ai/dsh-tool-registry-native` / `-ptc`，`setExecutor()` 换成 `setRoot()`，`TOOL_EXECUTOR_UNAVAILABLE` 改成 `TOOL_REGISTRY_UNAVAILABLE`。迁移指南放在 `docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots/` 下，但改动是 alpha.3 才发的，直接跳到 alpha.3 很容易漏掉。
>
> 一个仍然带着 alpha.2 executor row 的合成配置，旁边放着 alpha.3 的包，就没有根注册表，MCP 工具注册会失败——而 stdio transport 本身连得好好的。这和报告者的证据吻合：同一个 server 在 MCP Inspector 里正常，而 Inspector 根本不用这个注册表。
>
> **怎么区分这两者**
>
> 两个假设在一个可观测点上分叉：`tools/list` 到底有没有返回东西。eager 和 on-demand 的 `toolLoading` 区分不了它们，因为两种模式都会先跑 `tools/list`，区别只在于结果什么时候发布给 agent。所以有用的判据是：
>
> - **host 日志显示 row 在加载时被拒绝**（`$.enabled expected nullable but got false`）→ 假设 1。连接根本没尝试过。
> - **row 加载成功、`tools/list` 返回了工具、注册随后失败** → 假设 2。找 `TOOL_REGISTRY_UNAVAILABLE` 或 `setExecutor is not a function`。
> - **`initialize` 或 `tools/list` 本身就报错** → 都不是，问题在连接生命周期的更早阶段。
>
> 最小化的单工具 stdio server 仍然是仓库自己写回归测试的正确夹具，但对报告者眼下的问题，上面三行日志更快。
>
> 一点保留：我没有在 NiFi 或 Windows 上复现过，上面两个配置解释来自阅读 alpha.3 源码，不是跑报告者的环境得出的。

## 阻塞：Pair Extraordinaire 成就

**目标**：有一个含 `Co-authored-by` 的提交被合并进 PR。

**当前状态**：技术上能做到，但没有真实的合作者。

已试过并确认的事：

- **squash 合并会吞掉 co-author trailer**。用 `?merge_method=squash` 合并后，GitHub 生成的提交信息里 `Co-authored-by:` 消失。已验证。
- **merge commit 可以保留 trailer**。本地 `git merge --no-ff` 带 trailer 后推上去，提交信息完整保留。已验证（提交 `428b63a`）。

但成就仍未解锁。原因：`Co-authored-by` 指向的必须是一个**真实存在的 GitHub 账号**。我试过 `dsh-service-check@users.noreply.github.com` 这种不存在的地址，不计入。

**不会做的事**：注册小号来给自己刷 co-author。这和刷星是同一类行为，会触发 GitHub 的滥用检测。

**出路**：等第一个外部贡献者。他在 PR 里有提交，合并时带上他的 co-author，自然解锁。或者用户有愿意配合的真实协作者。

## 阻塞：Starstruck 成就

**目标**：16 个人给同一个仓库点星。

**当前状态**：`dsh-service-check` 目前 0 星。

这是唯一一个**做产品能直接影响**的成就，但星标本质上不可控。能做的只有把东西做好、把文案写对、推到会看的人面前。`docs/PROMOTION.md` 里有三个平台的现成文案。

**不会做的事**：买星、进互赞群、用多个账号点星。

## 未来可做的

- **从 live Harness 校验 slot id**：当前 `ui` 类型不检查 slot 是否存在。有 `cordis_inspect_query` 的时候可以接上，但普通用户的 CLI 环境没有这个能力。
- **npm 发布**：包已准备好（`npm pack` 通过、独立安装验证通过），但这台机器 `npm whoami` 未登录。需要用户先 `npm adduser`。在此之前用 `github:cndoin/dsh-service-check` 安装，这条路已实测可用。

## 已经做完的，曾经列在上面

这一节以前写着三件"未来可做"的事，其中两件已经发货了。留个记录，因为一份把已完成的事写成待办的清单，会让人重复劳动：

- **`doctor --fix`**：已实现。`FIXABLE` 有 8 条规则，包括这里举的两个例子（补 `type: module`、补缺失的 locale 字段）。
- **校验 Service 依赖是否真实存在**：已实现。`doctor` 读 `src/catalog/dsh-host-services.json`——从 live Harness 抓的 109 个 Host Service——比对 `inject` 里的名字和 `ctx.<service>.<method>()` 的方法名。
