# 已知问题：npm 包名被占用

**严重程度：阻断发布。**

## 事实

`dsh-plugin-kit` 这个名字在 npm 上**已经属于别人**：

```
$ npm view dsh-plugin-kit
version     = '0.1.0'
maintainers = sutang-vain <1945564086@qq.com>
description = 'Quality-assurance toolkit for DSH plugin bundles: declarative verify runs
               and template-driven client-bundle generation.'
dist.tarball = https://registry.npmmirror.com/dsh-plugin-kit/-/dsh-plugin-kit-0.1.0.tgz
```

本仓库**从未**发布到 npm。所以：

```sh
npx dsh-plugin-kit ...
```

下载并执行的是**他人的代码**，不是本仓库的代码。

## 影响面

仓库里所有写着 `npx dsh-plugin-kit` 的地方都会误导使用者：

- `README.md` —— 多处
- `docs/USAGE.md`
- `docs/PROMOTION.md` —— 三段推广文案，全部以 `npx` 开头
- 每个 Release 的说明
- `src/cli.js` 的 `--help` 输出末尾的 "Next:" 提示

**在这一点解决之前，`docs/PROMOTION.md` 里的任何一段都不应该被发出去。** 否则看到帖子的人 `npx` 之后拿到的是别人的包，既解决不了问题，也会让我们看起来像在挂羊头卖狗肉。

## 为什么会漏掉

前面几轮验证的都是本地行为：单元测试、`npm pack --dry-run`、把 tarball 装进临时目录再跑。这些全部通过。

从没验证的是**用户拿到它的入口是否真的通向这份代码**。`npm pack` 成功只说明打包没问题，不说明包名可用。

这是一类容易漏的验证：本地一切正常，而入口根本不是你的。

## 候选解决方案

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| A | 改用 scope 包名 `@cndoin/dsh-plugin-kit` 并真正 `npm publish` | 需要 npm 凭据；`npx` 变成 `npx @cndoin/dsh-plugin-kit` |
| B | 不发布，README 改成 clone 后直接跑 | 失去一行安装的体验，但零风险、零凭据 |
| C | 两者都做 | 维护两套安装说明 |

无论选哪个，都需要先完成下面这件事。

## 需要用户决定的事

1. **npm 凭据。** `npm whoami` 当前报未登录。发布需要用户执行 `npm adduser`，或提供一个 automation token。
2. **包名。** `@cndoin/dsh-plugin-kit` 是否接受（scope 包永不与他人冲突），或者别的名字。
3. **或者明确不发 npm**，那就把所有 `npx` 说明改成 clone 方式。

## 在解决前，本仓库的临时规则

- 不改名，不发 npm。
- 新增文档一律使用 clone 形式的安装命令。
- `docs/PROMOTION.md` 保持未发布状态，顶部已标注阻断说明。
