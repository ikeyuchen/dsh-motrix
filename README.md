<p align="center">
  <img src="icon.svg" width="96" height="96" alt="dsh-motrix" />
</p>
<h1 align="center">dsh-motrix</h1>
<p align="center"><strong>Motrix 大文件下载（DSH 插件）</strong></p>
<p align="center">
  <a href="https://github.com/ikeyuchen/dsh-motrix/actions/workflows/ci.yml"><img src="https://github.com/ikeyuchen/dsh-motrix/actions/workflows/ci.yml/badge.svg" height="20" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/dsh-motrix"><img src="https://img.shields.io/npm/v/dsh-motrix?logo=npm" height="20" alt="npm" /></a>
  <a href="https://github.com/ikeyuchen/dsh-motrix/blob/main/package.json"><img src="https://img.shields.io/node/v/dsh-motrix" height="20" alt="node" /></a>
  <a href="https://github.com/ikeyuchen/dsh-motrix/blob/main/package.json"><img src="https://img.shields.io/badge/DSH-%3E%3D0.2.0--rc.2%20%3C0.5.0--0-6c5ce7" height="20" alt="DSH" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" height="20" alt="license" /></a>
</p>

## 插件介绍

把本机 [Motrix](https://motrix.app) 下载引擎接入 DeepSeek Harness（DSH），让 AI 通过 `motrix`
工具下载、查看和管理文件。支持 HTTP(S)/FTP、磁力链接与 `.torrent`；多连接、支持断点续传。
下载在 Motrix 中进行，工具超时或会话中断不会打断。

`motrix` 工具用 `action` 选择三种操作：

| action | 用途 |
| --- | --- |
| `download` | 提交 HTTP(S)/FTP、磁力或 `.torrent` 下载，默认等待并返回进度与保存路径；可用 `sha256` 校验文件、用 `wait:false` 入队即返回；HTTP/FTP 下载支持 HTTP/HTTPS/SOCKS4/SOCKS5/SOCKS5H 代理。 |
| `tasks` | 查看任务进度、速度、预计剩余时间、保存路径与任务 id。 |
| `manage` | `op = pause \| resume \| remove`；`remove` 配 `deleteFiles: true` 才删除文件，且删前会核对文件是否仍是当初那次下载。 |

内置下载守卫会拦截 shell 中的大文件下载，并提示改用 `motrix`。守卫不读取实际文件大小，只按下载
URL 或显式输出文件名的后缀判断；不落盘、只探测或未命中后缀的命令直接放行。完整规则见
[SECURITY.md](https://github.com/ikeyuchen/dsh-motrix/blob/main/SECURITY.md)。

## 兼容性

| 项目 | 支持范围 |
| --- | --- |
| DeepSeek Harness | `>=0.2.0-rc.2 <0.5.0-0`：0.2.0-rc.2 起的 0.2.x、0.3.x 与 0.4.x（含预发布版） |
| 当前测试基线 | DSH `0.4.0-rc.1`（开发依赖、CI 契约测试与真实宿主验收） |
| Node.js | `^22.19.0 || >=24.0.0`；DSH 0.4 自身要求 `^24.22.3 || >=26.13.1`，同时运行插件与宿主时需满足两者 |

兼容范围以 `package.json` 的 `engines.dsh` 与 `@deepseek-ai/dsh-tools` 的 peer 范围为准；DSH 0.2.2-rc.2、
0.3.0-rc.4 与 0.4.0-rc.1 均已适配。测试基线随宿主升级更新，以仓库当前的 `devDependencies` 与 CI 为准。

## 前置条件

除 DSH 外，还需：

1. **Motrix 桌面应用**：从 <https://motrix.app> 安装，并至少启动一次。
2. **@motrix/cli**（Node.js 版本要求见上方「兼容性」）：

   ```bash
   npm install -g @motrix/cli@latest
   ```

确认 `motrix` 命令可执行且 Motrix 正在运行。桥接不可达时，插件会尝试静默拉起应用（不弹主窗口；
`launchHidden: false` 可关闭），Linux 会回退到 `motrix open`。需要代理时，可在 Motrix 应用内
设置，或在调用时传 `proxy`（HTTP/HTTPS/SOCKS4/SOCKS5/SOCKS5H）。

## 在 DSH 中使用

### 安装

三选一：

1. DSH →「插件」→「添加插件」→ 输入包名 `dsh-motrix`，安装源保持「npm 官方源」→ 安装 →
   启用 `tool-motrix`。
2. 命令行：

   ```bash
   dsh plugin add dsh-motrix
   ```
3. 源码（开发）：

   ```bash
   git clone https://github.com/ikeyuchen/dsh-motrix.git
   dsh plugin --profile <profile> add ./dsh-motrix
   ```

安装后无需额外配置。直接说明需求即可，例如「用 Motrix 下载 <链接> 到 <目录>」；也可以让 AI
查看进度、暂停、恢复或移除任务。任务在 Motrix 中执行，也可在应用内查看。

镜像源（npmmirror）同步有延迟，可用 `npm view dsh-motrix dist-tags` 核对发布版本。

## 配置

通常无需配置。要修改默认值时，在 profile 的 `cordis.patch.yml` 中覆盖对应字段。配置会在插件
加载时校验，非法值直接报错；默认值与约束以 `lib/index.js` 的 `Config` 为准。

```yaml
- id: tool-motrix
  name: 'dsh-motrix'
  config:
    cliCommand: motrix
    autoOpen: true
    launchHidden: true
    motrixExePath: ''
    defaultWaitTimeoutMs: 600000
    listLimit: 30
```

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `cliCommand` | `motrix` | CLI 命令、可执行文件路径或 `.js` 入口 |
| `nodeCommand` | 空 | 运行 `.js` 入口用的 node；空 = 自动探测 |
| `autoOpen` | `true` | 桥接不可达（exit 3/6）时拉起桌面应用后重试 |
| `launchHidden` | `true` | 静默拉起（`--opened-at-login=1`，不弹主窗口） |
| `motrixExePath` | 空 | Motrix 主程序路径；空 = 自动探测常见安装位置 |
| `openTimeoutMs` | `45000` | 拉起后等待桥接就绪的上限 |
| `cliTimeoutMs` | `30000` | 单次 CLI 调用上限 |
| `addTimeoutMs` | `60000` | `add` 子命令上限 |
| `pollIntervalMs` | `2000` | 轮询间隔 |
| `defaultWaitTimeoutMs` | `600000` | `action=download` 默认等待预算 |
| `downloadToolTimeoutMs` | `960000` | 工具整体上限（须至少比默认等待预算大 30000ms，否则加载即报错） |
| `listLimit` | `30` | `action=tasks` 默认条数，上限 200 |
| `maxUrlsPerCall` | `8` | 单次最多 URL 数 |
| `stallWindowMs` | `60000` | 等待期间判定停滞的时长；0 = 关闭 |
| `staleAfterMs` | `60000` | `tasks` 标注 `[stale]` 的时长 |
| `useWatch` | `true` | 用 `motrix watch --json` 事件流降低轮询 |
| `watchPollMs` | `5000` | watch 存活时的安全轮询间隔 |
| `idempotent` | `true` | 用桥接层幂等键避免重复任务；桥接在提交前确认不可用时回落 CLI |
| `guardEnabled` | `true` | 拦截 shell 下载器下载大文件，引导到 `motrix` |
| `guardAllowPatterns` | `[]` | 守卫放行正则 |
| `guardLargeExtensions` | 内置 15 项 | 守卫认定的「大文件」URL/输出文件名后缀 |
| `endpoint` | 空 | 远端 Motrix server 地址 |
| `token` | 空 | 桥接 token（`MOTRIX_BRIDGE_TOKEN`） |

## 行为要点

- 任务进入 `completed` / `seeding` / `paused` / `error` 时，默认等待结束并返回紧凑结果。
- 失败任务带 `errorCode` / `stage` / `source`；多 URL 时单个源失败不影响其余源。
- 桥接提交的结果无法确认时，不再回落 CLI 重复建任务，而是提示先查询任务。
- `remove` 对已落定（`completed` / `seeding`）任务先核对文件（存在、普通文件、非符号链接、
  大小可核对且相符）；不符或拿不到路径时只删任务记录并给出 `keptReason`。未落定任务按清理
  未完成文件处理。
- 停滞检测在下载任务长时间无字节增长时提前返回；`fetching_metadata` 与排队任务不参与判定。
- 指向远端 `endpoint` 时，本机无法核对远端文件：`sha256` 会报告未校验（`remote`），`remove` 只删任务记录并保留文件。

## 仓库结构

npm 包内容（`package.json` 的 `files` 白名单）：

```
lib/index.js       插件入口（apply + Schemastery Config）
lib/tools.js       网关工具注册体与辅助
lib/runner.js      CLI 子进程管理、桥接探测、静默拉起
lib/inspect.js     结果校验纯函数（失败阶段、header 校验、stale、落盘校验、删除核对）
lib/guard.js       内置下载守卫（ctx.tools.guard）
locale/*.json      插件页展示文案（zh/en）
cordis.patch.yml   组合包声明（insert tool-motrix 一行）
icon.svg           插件图标
README.md / CHANGELOG.md / LICENSE
```

仓库文件（不随包发布）：`docs/`（发布流程）、`test/`（契约与发布边界测试）、`scripts/`
（token 报表、发布自检、集成自测）、`.github/`（CI、发布工作流与模板）、`CONTRIBUTING.md`、
`SECURITY.md`、`AGENTS.md`。

## 文档与贡献

- [AGENTS.md](https://github.com/ikeyuchen/dsh-motrix/blob/main/AGENTS.md)：开发与 AI 协作约束。
- [CONTRIBUTING.md](https://github.com/ikeyuchen/dsh-motrix/blob/main/CONTRIBUTING.md)：贡献流程与自检命令。
- [SECURITY.md](https://github.com/ikeyuchen/dsh-motrix/blob/main/SECURITY.md)：漏洞报告与安全边界。
- [docs/RELEASING.md](https://github.com/ikeyuchen/dsh-motrix/blob/main/docs/RELEASING.md)：版本策略、beta 与发布流程。

## 版本

当前 **0.0.6**（稳定版）。版本规则与发布流程见 `docs/RELEASING.md`；预发布版用
`dsh plugin add dsh-motrix@beta` 安装。

## 开源协议

本项目采用 MIT 协议，详见 [LICENSE](LICENSE)。
