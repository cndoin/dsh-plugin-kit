# 改名记录：`dsh-plugin-kit` → `dsh-service-check`

## 为什么改

选定 `dsh-plugin-kit` 这个名字时，我只查了 npm，**没有查 GitHub 上是否已有同名仓库**。

结果这个名字实际上被三个不同的项目用着：

| 位置 | 归属 | 状态 |
| --- | --- | --- |
| npm `dsh-plugin-kit` | `sutang-vain` | 已发布 0.1.0，功能描述与本项目高度重叠 |
| GitHub `PerryLink/dsh-plugin-kit` | `PerryLink` | 4 星，README 标注 **"MOVED to dsh-scaffold"**，本仓库是迁移后的指针 |
| GitHub `cndoin/dsh-plugin-kit` | 本项目 | 0 星 |

更麻烦的是：社区 awesome 列表（`walkinglabs/awesome-deepseek-harness-plugins`、`Anysome-dsh-plugin`
等）已经收录了 `dsh-plugin-kit` 条目，**指向的是 `PerryLink` 的仓库**。也就是说，任何人在这些
列表里搜到这个名字，点进去看到的是别人的项目。

这跟之前发现的 npm 撞名是同一类错误的两半：我查了 npm，没查 GitHub；或者反过来。

## 新名字怎么来的

`dsh-service-check` 取自本项目唯一不被同类工具覆盖的能力：**用从运行中的 DSH 抓取下来的
Host Service 目录，校验 `inject` 声明的 Service 名和 `ctx.<service>.<method>()` 调用的方法名
是否真实存在**。

同分类里已有的三个工具覆盖的是别的东西：

| 工具 | 覆盖 |
| --- | --- |
| `dsh-plugin-check` | 清单协议 / patch 格式 / 构建陷阱 / hub 收录 |
| `dsh-doctor` | patch 整体替换 `config` 导致字段静默丢失 |
| `dsh-plugin-doctor` | peer 版本兼容性 |

所以新名字描述的是差异点，不是又一个"体检"。

## 迁移了什么

- GitHub 仓库改名（旧 URL 自动 301 重定向到新地址）
- npm 包名改为 `dsh-service-check`（尚未发布）
- bundle 包名改为 `dsh-service-check-plugin`，`cordis.patch.yml` 里的 row id 同步更新
- CLI 命令 `dsh-service-check`，短别名 `dsc`（原 `dshpk`）
- 入口文件 `bin/dsh-service-check.js`
- README、文档、测试、GitHub Action 里的全部引用

## 保留了什么

`docs/BLOCKED-npm-name.md` 保留原始证据，作为这次教训的记录，不随改名一并删除。
