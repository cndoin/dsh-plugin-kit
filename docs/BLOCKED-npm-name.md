# 已知问题：npm 包名被占用

**严重程度：已通过改名解决。**

## 事实

`dsh-plugin-kit` 这个名字在 npm 上**属于别人**：

```
$ npm view dsh-plugin-kit
version     = '0.1.0'
maintainers = sutang-vain <1945564086@qq.com>
description = 'Quality-assurance toolkit for DSH plugin bundles: declarative verify runs
               and template-driven client-bundle generation.'
dist.tarball = https://registry.npmmirror.com/dsh-plugin-kit/-/dsh-plugin-kit-0.1.0.tgz
```

同理，GitHub 上 `PerryLink/dsh-plugin-kit` 也已存在并已被社区 awesome 列表收录。

在改名之前，本仓库里所有 `npx dsh-plugin-kit` 的说明都会让人**下载并执行他人的代码**。

## 为什么漏掉了

前面几轮验证的都是本地行为：单元测试、`npm pack --dry-run`、把 tarball 装进临时目录再跑。
这些全部通过。

从没验证的是**用户拿到它的入口是否真的通向这份代码**。`npm pack` 成功只说明打包没问题，
不说明包名可用；单元测试通过只说明逻辑对，不说明这个名字在生态里是空的。

## 处理

已改名为 `dsh-service-check`，详见 [NAME-HISTORY.md](NAME-HISTORY.md)。

本文件保留原始证据，作为记录：**发布任何东西之前，先查这个名字在目标平台上属于谁。**
