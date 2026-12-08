# Changelog

## 1.0.0 — 2026-12-07

- 首个 GitHub 发行版，功能与本机 `memory-nebula` 插件一致。
- 包内只带运行时文件：`lib/`、`dsh-plugin.json`、`cordis.patch.yml`、`README.md`、`LICENSE`。
- 安装方式从 npm 改成 GitHub：仓库直装（`github:owner/repo`）或 Release 里的 tgz。
- 加了 `repository` / `homepage` / `bugs` 字段，以及打 tag 自动打包上传 Release 的工作流。
