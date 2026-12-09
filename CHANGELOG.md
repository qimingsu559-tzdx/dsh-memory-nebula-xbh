# Changelog

## 1.0.4 — 2026-12-09

- 发布到 npm，README 的安装说明改成以包名为主，GitHub 改成“跟最新提交”的备选。

## 1.0.3 — 2026-12-08

- README 补上「在 DSH 界面里安装」一节：插件页粘贴仓库地址、构建脚本审批、重启。

## 1.0.2 — 2026-12-08

- 装配失败不再静默：宿主没接 logger 时退回 console，并带上完整堆栈。
- 工具装配的异步分支不再吞异常；索引预热失败的日志补上错误正文。

## 1.0.1 — 2026-12-08

- 去掉 `lib/index.js` 里遗留的临时诊断钩子（原先会往数据目录写 `tools-error.log`）。
- `@deepseek-ai/dsh-tools` 标为 optional peer，安装时不再报 peer dependency 警告。
- README 补上 pnpm 前置条件与网络说明。

## 1.0.0 — 2026-12-07

- 首个 GitHub 发行版，功能与本机 `memory-nebula` 插件一致。
- 包内只带运行时文件：`lib/`、`dsh-plugin.json`、`cordis.patch.yml`、`README.md`、`LICENSE`。
- 安装方式从 npm 改成 GitHub：仓库直装（`github:owner/repo`）或 Release 里的 tgz。
- 加了 `repository` / `homepage` / `bugs` 字段，以及打 tag 自动打包上传 Release 的工作流。
