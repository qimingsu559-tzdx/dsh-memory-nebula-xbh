# 星忆 · Memory Nebula（dsh-memory-nebula-xbh）

给 DeepSeek Harness 用的本地记忆插件：把值得记住的事存进本机，用**本地向量检索 + 关键词检索**找回来，再用一张 3D 星图看记忆之间的关系。

记忆正文只在本机编码、索引和存储。除了首次下载本地嵌入模型，检索过程不访问外网。

## 安装

前置：已安装 DSH，Node.js ≥ 24，还要有一个能用的 `pnpm` —— `dsh plugin` 会把参数原样转给 pnpm，PATH 里找不到 pnpm 会直接报 `'pnpm' is not recognized`。没装的话先 `npm i -g pnpm`。

安装要能访问 npm registry；只有从 GitHub 装才需要访问 GitHub。国内网络可以先把 registry 指向镜像（DSH 的启动脚本默认就用 `registry.npmmirror.com`）。

### 在 DSH 界面里装（推荐）

打开「插件 → 添加插件」，输入包名：

```
dsh-memory-nebula-xbh
```

安装源用默认的 npm 官方源，或者切中国大陆镜像都行。点安装。中途如果弹出构建脚本审批（`onnxruntime-node` 需要跑 postinstall 下载原生库），要选允许；拒绝的话包会装上，但向量检索用不了。装完重启 DSH。

### 命令行

```sh
dsh plugin --profile <profile> add --allow-build=onnxruntime-node dsh-memory-nebula-xbh
```

想跟最新提交而不是 npm 上的发行版，把包名换成仓库地址：

```sh
dsh plugin --profile <profile> add --allow-build=onnxruntime-node github:qimingsu559-tzdx/dsh-memory-nebula-xbh
```

这条要能访问 GitHub；连不上就用上面 npm 包名那条。

### 离线包

到 [Releases](https://github.com/qimingsu559-tzdx/dsh-memory-nebula-xbh/releases) 下载最新的 `dsh-memory-nebula-xbh-<version>.tgz`，然后用 URL：

```sh
dsh plugin --profile <profile> add --allow-build=onnxruntime-node \
  https://github.com/qimingsu559-tzdx/dsh-memory-nebula-xbh/releases/download/v1.0.4/dsh-memory-nebula-xbh-1.0.4.tgz
```

或者用已经下载到本地的文件：

```sh
dsh plugin --profile <profile> add --allow-build=onnxruntime-node "file:E:/下载/dsh-memory-nebula-xbh-1.0.4.tgz"
```

`--allow-build=onnxruntime-node` 不能省。pnpm 10/11 默认不执行依赖的构建脚本，省掉会报 `ERR_PNPM_IGNORED_BUILDS`，插件装一半但不会注册。

安装后启动 DSH，进入「星忆 · Memory Nebula」页面。首次使用会引导你：

1. 可选地从旧插件 `dsh-memory-engine` 迁移记忆（只读复制，旧目录保持原样）；
2. 下载本地嵌入模型并建立向量索引；
3. 之后就可以保存、检索和浏览记忆了。

### 更新

重跑一次安装命令即可，pnpm 会替换成新版本。git 装法跟着默认分支走，Release 装法跟着你写的版本号走。

## 能做什么

- **混合检索**：语义相近和字面命中一起算分，可按分类过滤、看分数拆解。
- **保存与维护**：保存、更新、删除、钉住、复习、归档与恢复。
- **去重与导入**：相似记忆合并预览；支持 JSON、Markdown、纯文本和 QQ 桥接目录导入。
- **3D 星图**：按语义聚类展示记忆，可旋转、聚焦某个星区、查看连接关系，也能导出单文件离线星图。
- **本地优先**：模型与索引都放在本机数据目录，不上传记忆正文。

## 数据放在哪

默认在 `~/.dsh/memory-nebula/`（如果设置了 `DSH_HOME`，则是 `$DSH_HOME/memory-nebula/`）。里面包括：

- `memories.json` / `archive.json`
- `config.json`
- `index/`（向量索引）
- `models/`（本地嵌入模型）
- `backups/`、`exports/`、`cache/`

升级或重装插件不会清空这个目录。卸载插件也不会自动删除记忆；要彻底清掉，需要你自己删除该目录。

## 隐私

- 记忆正文只在本机处理，不发送到任何服务器。
- 首次建索引时需要下载嵌入模型，会访问模型镜像或其官方 CDN；模型就绪后，检索阶段不再发起网络请求。
- 没有遥测。
- 导出的星图 HTML 是明文单文件，内联了每条记忆的摘要，分享前请自己确认内容。

## 已知限制

- 目前只提供 CPU 推理，中文界面，Windows x64 优先。
- 单条记忆正文上限 2000 字；向量编码按 128 token 截断，原文仍完整保存。
- 记忆量很大（例如超过一万条）时星图只保证可用和自动降级，不承诺始终 60fps。
- 插件内部 id 仍是 `dsh-memory-nebula`，所以数据目录和旧版本保持兼容；仓库名和包名才是 `dsh-memory-nebula-xbh`。

## 常见问题

**装完没有出现页面？** 确认安装命令带了 `--allow-build=onnxruntime-node`，然后重启 DSH。

**一直停在建索引？** 第一次要下载模型，网络慢时会久一点；失败后可以在设置里重试，或检查模型镜像是否可达。

**想回退到旧插件？** 停用本插件、重新启用 `dsh-memory-engine` 即可。迁移只复制不修改旧库；不过在本插件里做过的编辑不会同步回旧库。

## 开发

仓库里只有运行时代码（`lib/` 是已构建产物），改了直接提交，不需要构建步骤。打 tag 会自动打包并挂到 Release：

```sh
git tag v1.0.0 && git push origin v1.0.0
```

## License

MIT
