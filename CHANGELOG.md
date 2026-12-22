# 变更日志

版本号只在准备发布时递增；只记用户可见的改动，日期按 UTC。

## 0.0.4（2026-12-22）

0.0.4 正式版：适配 DSH 0.3，修正后台下载归属、幂等与删除保护，并收窄下载守卫的拦截范围。

### 新增功能

- 支持 DSH 0.3.x（`dsh` 与 `dsh-tools` 声明范围 `>=0.2.0-rc.2 <0.4.0-0`），开发与测试基线升到
  DSH 0.3.0-rc.4；系统提示随工具的 `guidance` 注册，在 Native 与 PTC 作用域下随工具可见性出现。

### 体验优化

- 下载守卫只拦「下载器 + 确实落盘 + 大文件后缀证据」：小文件、尺寸未知、stdout、管道、
  `curl -I` / `-X HEAD`、`wget --spider`、`aria2c --dry-run` 不再误拦；证据只认下载 URL 与显式输出文件名。
- 重写 README：新增「插件介绍 / 前置条件 / 在 DSH 中使用」，明确 DSH 包名安装方式与本地 Motrix、
  @motrix/cli 的安装引导；插件页文案（locale zh/en）同步精简并注明依赖软件。
- 插件图标改用配色表达与 Motrix 的关联，加入 Motrix 文字标识并整体垂直居中。
- 等待预算扣除本次调用已耗时与 30s 收尾余量；排队任务转入下载时重置停滞计时。
- 删除保护：已落定任务缺少 `finalPath` 时不再跳过核对；文件被改动、是链接或目录时只删任务记录。

### 问题修复

- 下载守卫改用 `ctx.tools.guard`，不受 `tools/pre-execute` 监听顺序影响；补齐内联 shell 与续行、
  `wget -c`、PowerShell 表达式目标、`Start-BitsTransfer`、`bitsadmin` / `certutil` 等写法，
  并修正请求头、URL 查询串里的 `--head` / `--spider` 等文本造成的漏拦。
- 桥接提交结果不确定时不再回落到使用新 key 的 CLI，避免重复建任务；`.torrent` 幂等键纳入文件
  内容摘要，同一路径替换种子文件后不会误命中旧任务。
- 幂等键归一化：`saveDir` 尾斜杠/反斜杠、headers 顺序与大小写、`select` 写法不同不再派生不同 key；
  重复 URL 自动去重，`added` 不再虚报。
- 后台下载作业归属改用宿主实际字段：owner 取 `exec.agent.id`、工具调用标识取 `exec.rootCallId`；
  完成结果只经 `JobOutcome.result` 交付一次，不再在 `job_output` 与完成通知里重复出现。
- `select` 改为严格十进制整数解析；`filename` 禁止路径分隔符与 `..`；`saveDir` 必须为绝对路径；
  `connections` 越界改为响亮失败。
- 任务名/路径/错误文本压平换行，防止远端文件名伪造模型可见行；解析不出任务对象时不再返回
  `settled: true`；`fmtBytes` 补 1023.x→1024 进位；`noteTasks` 记录状态变化，`queued` 不再永久
  `[stale]`。
- 兼容 DSH 0.2.2-rc.2 与 0.3.x：`@deepseek-ai/schemastery` 的 peer 范围放宽到
  `>=3.18.4 <3.21.0`。

### 其他变更

- 发布链路支持 prerelease：版本号含 `-` 时发布到 `beta` dist-tag；稳定版发布 `latest`。
- 文档审查修订：重写 README 与发布文档结构、补充 DSH/AI 协作规则与必装软件引导；同步 issue/PR 模板。

## 0.0.4-beta.10（2026-12-18）

### 新增功能

- 支持 DSH 0.3.x（声明上限到 `<0.4.0-0`），开发与测试基线升到 DSH 0.3.0-rc.4；
  系统提示改为随工具的 `guidance` 一起注册，在 Native 与 PTC 作用域下都能随工具可见性出现。

### 问题修复

- 下载守卫改用 `ctx.tools.guard`，不受 `tools/pre-execute` 监听顺序影响；修复请求头、URL 查询串
  中的 `--head`/`--spider` 等文本，以及 shell 续行导致的漏拦。
- 桥接提交结果不确定时不再回落到使用新 key 的 CLI，避免重复建任务；`.torrent` 幂等键纳入文件
  内容摘要，同一路径替换种子文件后不会误命中旧任务。
- 修正下载等待预算未扣除提交耗时、排队转下载时误判停滞的问题。
- 已落定任务缺少 `finalPath` 时不再跳过删除保护；`remove` 仍只对已落定任务做成品文件核对，
  未落定任务保留清理部分文件的现有行为。

## 0.0.4-beta.9（2026-11-12）

### 问题修复

- 后台下载（`run_in_background`）的作业归属改用宿主实际字段：owner 取 `exec.agent.id`、
  工具调用标识取 `exec.rootCallId`。此前读的是宿主不存在的 `exec.agent.session.id` 与
  `exec.parentCallId`，作业会变成无主任务，进度通知与会话级取消无法按会话隔离。

## 0.0.4-beta.8（2026-11-12）

### 问题修复

- 适配 DSH 0.2.2-rc.2：`@deepseek-ai/schemastery` 的 peer 范围从 `~3.18.4` 放宽到
  `>=3.18.4 <3.20.0`（新宿主自带 3.19.0，旧范围会让安装时持续出现 peer 告警），开发依赖同步到
  `dsh-tools 0.2.2-rc.2` 与 `schemastery ~3.19.0`。插件 API（`defineTool`、`tools/pre-execute`、
  `systemPrompt.section`）与组合包清单在新宿主上行为不变。

## 0.0.4-beta.7（2026-11-10）

### 问题修复

- 下载守卫改为只拦「下载器 + 确实落盘 + 大文件后缀证据」：此前只要出现 `-o`/`-O`/`-OutFile`
  等写盘参数就拦截，`curl -o small.json`、`curl -o /dev/null` 探活、`Invoke-WebRequest
  -OutFile small.json` 这类小文件下载会被误拦并产生大量报错。现在小文件与尺寸未知一律放行，
  证据只认下载 URL 与输出文件名的后缀（`guardLargeExtensions`），`-e`/`--referer`/`--data`
  等参数里的 URL 不算；stdout、管道、`curl -I`/`-X HEAD`、`wget --spider`、`aria2c --dry-run`
  也不算落盘。
- 下载守卫补齐判定：内联 shell 后跟 `2>/dev/null` 等重定向（`bash -c '…' 2>/dev/null`）、
  `wget -c` 续传、`wget --output-document=-`、PowerShell 表达式目标（`-OutFile (Join-Path …)`）、
  `Start-BitsTransfer -Dest`、`bitsadmin`/`certutil` 末位目标、`aria2c --dry-run=false`、
  `bash -lc` 与 `wsl bash -c` 包装。

## 0.0.4-beta.6（2026-11-09）

### 其他变更

- 文档审查修订：重写 README 与发布文档结构、合并重复内容、补充 DSH/AI 协作规则与必装软件
  引导；同步 issue/PR 模板与 locale 措辞。

## 0.0.4-beta.5（2026-11-09）

### 体验优化

- 重写 README：新增「插件介绍 / 前置条件 / 在 DSH 中使用」，明确 DSH 包名安装方式与本地
  Motrix、@motrix/cli 的安装引导，并精简行为要点。
- 插件页文案（locale zh/en）同步精简，注明依赖软件。

## 0.0.4-beta.4（2026-11-09）

### 体验优化

- 图标构图修正：整体垂直居中，修复文字贴近底边的问题；字形与配色不变。

## 0.0.4-beta.3（2026-11-09）

### 体验优化

- 图标加入 `Motrix` 文字标识（放在下载托盘下方），关联更直接；字形与配色沿用上一版（Motrix 紫箭头 +
  本插件青托盘），仍不复制 Motrix 应用图标的造型。

## 0.0.4-beta.2（2026-11-09）

### 体验优化

- 图标改回原有的下载字形（托盘 + 箭头 + 偏移重影），只用配色表达与 Motrix 的关联：箭头取 Motrix
  紫罗兰色、托盘保留本插件青色；不再复刻 Motrix 应用图标的卡片/凹槽/指示点造型。

## 0.0.4-beta.1（2026-11-09）

### 体验优化

- 插件图标加入 Motrix 元素（beta.2 起改为配色关联，不再复刻 Motrix 应用图标造型）。

## 0.0.4-beta.0（2026-11-09）

### 问题修复

- 幂等键归一化：`saveDir` 尾斜杠/反斜杠、headers 顺序与大小写、`select` 写法不同不再派生不同 key，
  超时重试不会重复建任务；重复 URL 自动去重，`added` 不再虚报。
- `select` 改为严格十进制整数解析（`"0x"`/`"2.9"` 响亮失败），CLI 与桥接两条路径同义。
- `filename` 禁止路径分隔符与 `..`（不能借桥接写出 `saveDir`）；`saveDir` 必须为绝对路径；
  `connections` 越界不再静默 clamp 到 1–64，改为响亮失败。
- 任务名/路径/错误文本压平换行，防止远端文件名伪造模型可见行；`error` 与 `finalPath` 同时存在时
  两者都保留。
- 解析不出任务对象时不再返回 `settled: true`（避免首行被读成已完成）。
- `fmtBytes` 补 1023.x→1024 进位；`noteTasks` 记录状态变化（queued 不再永久 `[stale]`），
  超 2000 条按最后变化时间淘汰。

### 其他变更

- 发布链路支持 prerelease：版本号含 `-` 时自动发 `beta` dist-tag，`latest` 保持稳定版；
  安装 beta 用 `dsh plugin add dsh-motrix@beta`。

## 0.0.3（2026-11-09）

### 问题修复

- 下载守卫：不再因为命令里出现 `aria2c` 字样就误拦（如 `grep aria2c`、`git commit -m '… aria2c …'`）；
  `2>/dev/null` / `2>$null`、`curl -I` 等只读写法放行。
- 下载守卫：补上 `sudo` / `env` / `command` / `timeout` / `xargs` 包装、多行脚本、绝对路径、
  `-OJ` / `-ofoo` 等写法的识别；`wget` 默认落盘与 `iwr` / `bitsadmin` / `certutil -urlcache`
  纳入下载器；当前环境里的 `ops_bash` 工具名也受守卫覆盖。
- 等待循环：单次 `list` 失败不再把整次下载判失败（保留上次快照，连续 3 次才优雅收尾）；
  `motrix watch` 子进程在所有退出路径上都会被关闭。
- 多 URL 下载：某个源失败不再吃掉其余 URL，已建任务与失败源都会在结果里说明。
- 删除保护：`finalPath` 是符号链接、目录或大小未知时，`remove --delete-files` 只删任务记录，
  不再递归删目录或顺链接删外部文件。
- 配置校验：`downloadToolTimeoutMs` 必须至少比 `defaultWaitTimeoutMs` 大 30s，避免等待预算
  被静默压到 5s。
- 运行时：卸载期间不再可能 spawn 孤儿 `watch`；桥接请求受调用方取消控制；静默拉起失败会
  正确回退 `motrix open`；watch 的 stderr 被消费，不再因管道写满而静默失效；CLI 输出截断与
  JSON 解析更稳。

### 其他变更

- 版本策略统一为 `0.0.x`（不再使用 `0.x.0` minor 位），同步 README 与 `docs/RELEASING.md`。

## 0.0.2（2026-11-08）

### 体验优化

- README 安装说明改为「DSH 内输入包名 / 命令行 / 源码」三种方式，优先包名安装，并补充镜像源延迟提示。
- `docs/RELEASING.md` 的发布冒烟项改为从 npm 安装。

## 0.0.1（2026-11-08）

首个公开版本：单工具网关、HTTP/FTP/磁力/.torrent 下载、断点续传、`sha256` 校验与下载守卫。

### 新增功能

- 新增 `motrix` 网关工具，用 `action` 区分下载、查询与任务管理，原三个工具合并为一个。
- 下载支持 HTTP(S)、FTP、磁力与 `.torrent`，多 URL 批量添加，可按 `sha256` 校验落盘文件。
- 下载支持 `proxy`（HTTP / SOCKS5 / SOCKS4）：代理地址按协议白名单校验后传给 Motrix。
- 任务列表输出进度、速度、ETA 与保存路径，并标注长时间无进展的 `[stale]` 任务。
- 失败任务带 `errorCode`、`stage` 与请求源，批量下载时能定位到具体哪条源失败。
- 桥接不可达时静默拉起 Motrix 桌面应用再重试，不弹主窗口。

### 体验优化

- 等待期间用 `motrix watch` 事件流降低轮询频率，停滞时提前返回并给出处置建议。
- 重复调用通过派生幂等键避免建重复任务。
- 删除任务前核对落盘文件，文件被移走或被改过时只删记录并说明原因。
- 工具描述与参数说明压到最短可读形态，常驻 token 从 512 降到 423 tokA（工具本体 489 到 403），
  并在预算内补上 `proxy` 参数。

### 其他变更

- 仓库独立为 `dsh-motrix`，包名、组合包行与文档路径同步更新。
