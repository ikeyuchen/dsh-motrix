# 发布流程

本文件是 dsh-motrix 版本、发布与发行说明的唯一说明。准备发版、检查稳定性，或用户要求「更新文档并推送
GitHub」时，按本文完整执行，不再向用户逐项确认步骤。事实源仍是 `package.json` 的 scripts、
`.github/workflows/` 与 `scripts/release-check.mjs`；它们与本文冲突时以实际配置为准，并回写本文。

## 触发与完成标准

用户说「检查稳定性」「发正式版」「发版并更新文档」时，默认要完成：

1. 审查当前版本是否有阻塞发布的 bug（见「发布前审查」），有则修复并补测试、复测；
2. 按本文更新版本、`CHANGELOG.md` 与 `README.md`；
3. 提交、打 tag、推送，等 GitHub Actions 发布 npm 与 GitHub Release；
4. 从 npm 源装到本机 profile，跑真实 Motrix 验收与守卫检查；
5. 清理测试任务、文件与进程，汇报版本、链接、执行的命令与结果。

只在全部完成、没有阻塞问题时才能说「已发布 / 没有问题」。无法确认的内容标「待确认」，不猜测。

## 版本策略

- 版本只沿 `0.0.x`：修 bug、改文档/文案、改模型可见契约都升 `0.0.x`（0.0.4 → 0.0.5）；`0.x.0` 的
  minor 位与 `1.0.0` 留给契约稳定后的决定。
- beta 用 `0.0.x-beta.N`，发布到 npm 的 `beta` dist-tag；稳定版用 `0.0.x`，发布到 `latest`。
- **版本号只在准备发布时递增**。日常提交不改 `package.json` / `package-lock.json` 的 version，也不
  提前补 CHANGELOG；发版提交里一次补齐。
- 稳定版发布前建议先发 beta 验证（尤其涉及 DSH 兼容性、后台作业、守卫等行为改动）；纯文档修正可
  直接发稳定版。beta 转正沿用同一个 `0.0.x`，不要另起 minor。
- 已发布版本不可覆盖。要修正内容只能发新版本（beta 递增 `beta.N+1`，稳定版发下一个 patch）。
- 确认目标版本未发布：`npm view dsh-motrix@<version> version` 应返回 404；发布前也看一眼
  `npm view dsh-motrix dist-tags`，避免撞上刚发的版本。

## 发布前审查（稳定性门禁）

发版前先审查，而不是直接打包：

- 读 `lib/` 最近改动、`test/` 与 `scripts/selftest.mjs`，重点看：子进程/取消与清理、超时预算、
  幂等、文件删除保护、守卫误拦/漏拦、DSH 宿主 API 兼容性。
- 跑完整检查（见「命令与门禁」）；`lib/` 有改动时 `npm test` 连跑两次确认没有不确定性。
- 对照当前 DSH 与 `@motrix/cli` 实际版本核验兼容性声明与行为；涉及新宿主版本时用真实宿主跑一遍
  工具与使用提示（`guidance`）。
- 改 `engines.dsh`、`@deepseek-ai/dsh-tools` 的 peer 范围或测试基线时，同步 README 顶部的 DSH 徽章、
  「兼容性」表与 `CONTRIBUTING.md` 的环境声明；`release:check` 会校验 README、CONTRIBUTING 写明
  `engines.dsh`，并校验 README 写明当前 `@deepseek-ai/dsh-tools` 开发版本，徽章与 peer 范围仍需人工核对。
- 检查 GitHub Actions 最近一次 CI 是否通过（`gh run list`），不要把失败或未跑的 CI 说成通过。
- 发现 bug：能修就修并补回归测试；修后重跑全部检查。修不了或属已知边界的，写入发布说明/风险；
  有阻塞问题就不要发稳定版。

## 命令与门禁

```bash
npm test              # 离线契约测试 + 发布边界（tarball 内容）；改完必跑
npm run test:pack     # 只跑发布边界
npm run tokens        # 模型可见 token 报表；改工具描述/参数说明必跑
npm run release:check # 发布前静态检查（版本一致/预算/清单/patch/文案）
npm run release:notes -- <version>  # 预览 GitHub Release 正文（来自 CHANGELOG）
npm run selftest      # 集成自测：需本机 Motrix 与 @motrix/cli，真实下载到临时目录
npm pack --dry-run    # 看最终会进包的文件
```

- 提交前至少 `npm test` 与 `npm run release:check`；改 `lib/` 再连跑一次 `npm test`；改工具文案加跑
  `npm run tokens`；发布前再跑 `npm pack --dry-run` 与 `npm run selftest`。
- `selftest` 需要真实 Motrix 在跑、`motrix` 在 PATH（`@motrix/cli`）；它不进 CI，所以发版前本机必跑。
- `prepublishOnly` 会再执行 `release:check` 与 `npm test`；CI 在 Windows/Ubuntu 上跑测试与检查。
- `release:check` 还会校验最新 CHANGELOG 小节能生成发行说明、含条目且不含内部实现符号，以及
  README 写明当前 DSH 兼容范围与测试基线、README / CONTRIBUTING 写明 DSH 兼容范围。

## CHANGELOG 与 GitHub Release 文案

两者是同一份内容，面向使用者写，不写实现细节。`scripts/release-notes.mjs` 从 `CHANGELOG.md` 提取
指定版本的小节作为 GitHub Release 正文（并附安装命令）；不要用 `gh release create --generate-notes`
这种只列提交的自动正文。

写法：

- 顶部新增 `## <version>（YYYY-MM-DD）`（日期按 UTC），紧接着写一句本版主题；分区从
  `新增功能 / 体验优化 / 问题修复 / 其他变更` 中按需使用，不要求每版齐全。
- **稳定版小节要能独立阅读**：汇总自上一稳定版以来的全部用户可见改动；beta 小节留在下面作历史。
  不要只写「包含 beta.x 的全部改动」让读者自己去翻。
- 每条写清用户能感知到的变化：什么场景、以前怎样、现在怎样。不要写内部函数名、字段名、重构过程、
  codereview 编号、提交号；工具参数、配置键、命令这类用户会输入的词可以写。
- 避免空话：「优化体验」「修复若干问题」「适配新版」「提升稳定性」单独出现都不合格，要写具体行为。
- 一条一个变化；影响升级/兼容性的写清楚（如支持的 DSH 范围、Node 版本、需要改的配置）。
- 每条都要能对应到实现或测试；不夸大、不编造，无法确认的标「待确认」。
- 不在正文写「本轮修改」「按用户要求」「临时」等过程叙述。

正例：

> - 下载守卫不再误拦小文件：`curl -o small.json`、`curl -o /dev/null`、`curl -I` 等只读或小文件
>   命令直接放行，只有下载 URL 或输出文件名命中大文件后缀时才拦截。
> - 后台下载（`run_in_background`）的完成通知与取消按会话归属，不会再变成无主任务；`job_output`
>   只显示一次完成结果。

反例（不要这样写）：

> - 修复若干问题，优化体验。
> - 后台作业归属改用宿主实际字段。
> - 下载守卫改用 `ctx.tools.guard`，不受 `tools/pre-execute` 监听顺序影响。

GitHub Release：

- 标题只用 `v<version>`；正文由 `npm run release:notes -- <version>` 生成（CHANGELOG 小节 + 安装
  命令），不要手写一套与 CHANGELOG 不同的内容。
- `release.yml` 在 publish 之前生成正文；缺 CHANGELOG 小节或正文为空会让发布失败。workflow 重跑时
  用 `gh release edit` 更新已有 Release，不重复创建。

## 发布步骤

1. **准备**：确认 `git status` 干净或只有本次发版改动；`git fetch origin` 并确认本地 `main` 与
   `origin/main` 同步；确认目标版本未发布。
2. **升版本**：`npm version <version> --no-git-tag-version`（同时更新 `package.json` 与
   `package-lock.json`）；改 `README.md` 的「当前 **x.y.z**」声明；在 `CHANGELOG.md` 顶部写同版本小节。
3. **检查**：`npm test`（必要时两次）、`npm run release:check`、`npm run tokens`、`npm pack --dry-run`、
   `npm run selftest`；用 `npm run release:notes -- <version>` 预览 Release 正文。
4. **提交**：按 AGENTS.md 的提交规则。未推送的提交在推前合成一个（发布版本允许 `fix` + `release`
   两个提交）；不改写已推送历史。`release` 提交只放版本、CHANGELOG、README 这类发版改动。
5. **打 tag 并推送**：`git tag v<version>`；用全局工作纪律的 `git-push.ps1` 推送 `main` 与
   `v<version>`（`git-push.ps1 push origin main v<version>`；token 只在子进程环境，不写入 git
   config）。tag 即发布：不要推无关 tag，也不要本地再 `npm publish`（CI 会发，重复会撞版本）。
6. **等 CI**：`gh run list --workflow=Release --limit 3` 找到本次 run，`gh run watch <id> --exit-status`
   等它结束；确认 `Build release notes`、`Publish` 与 `GitHub Release` 步骤成功。`release.yml` 会核对
   tag 与版本一致、跑测试、`npm publish --provenance`（版本含 `-` 发 `beta`，否则发 `latest`），
   再用 CHANGELOG 正文建/改 GitHub Release。
7. **核对注册表**：`npm view dsh-motrix dist-tags --json` 与 `npm view dsh-motrix@<version> version`。
   刚发布完注册表/元数据可能短暂返回旧值或 404；以 workflow 的 Publish 成功为准，等传播后再验收，
   不要因为暂时 404 就升版本重发。
8. **本机验收**：见下一节，全部通过才算完成。
9. **汇报**：给出 npm 版本/dist-tag、GitHub Release 链接、执行的检查与结果、验收证据、已知风险；
   清理 `.tmp` 与测试残留。

### beta 与稳定版的差异

- beta：`npm version 0.0.x-beta.N --no-git-tag-version`，CHANGELOG 顶部写带日期的 beta 小节，其余步骤
  相同；tag 含 `-` 时 workflow 自动发 `beta` dist-tag，`latest` 不变。用户安装
  `dsh plugin add dsh-motrix@beta`（或精确的 beta 版本号）。
- 稳定版：`npm version 0.0.x --no-git-tag-version`，CHANGELOG 顶部按上文汇总自上一稳定版以来的全部
  用户可见改动；发布到 `latest`。

## 本机验收（从 npm 源安装，必做）

用户安装走 npm，不接受 `link:` 源代表用户安装。

```bash
dsh plugin --profile desktop add dsh-motrix@<version>   # profile 名以本机 DSH_PROFILE 为准
```

1. **安装来源**：profile 的 `package.json` 里依赖是精确版本（不是 `link:` / `file:`）；
   `node_modules/dsh-motrix` 是真实目录（不是链接），`package.json` 的 `version` 一致。
2. **宿主识别**：用 DSH 的 `plugin_manager` → `list_bundles` 核对 `dsh-motrix` 的 `source` 是
   `dsh-motrix@<version>`、`version` 一致、`installed` 为 true。
3. **让宿主加载新代码**：`dsh plugin add` 只改 profile 文件；运行中的桌面宿主可能仍在跑旧模块。
   若行为还是旧版（例如后台下载仍重复输出），用 `plugin_manager` 的 `set_bundle` 对 `dsh-motrix`
   先 `enabled: false` 再 `enabled: true`，触发 profile 重载（HMR 会替换磁盘上已变化的插件文件），
   然后复测；不要把旧代码的结果当成新版验收。仍不生效才考虑重启宿主（会打断当前会话）。
4. **真实 Motrix 验收**（`action=tasks`、小文件下载等都要真跑，不能只看 mock）：
   - `action=tasks` 能列出任务与速度统计；
   - 小文件 `action=download` 带 `sha256`，结果有 `[sha256 ok]`；
   - `action=manage` `op=remove` + `deleteFiles: true` 能删任务并删掉文件；
   - 一条大文件 shell 下载（如 `pwsh` 里 `curl -o x.zip https://example.com/x.zip`）被下载守卫拒绝；
   - `run_in_background: true` 的后台下载能用 `job_output` 收到一次完成结果，任务归属当前会话。
   - 本地夹具 HTTP 服务（随机端口、临时目录）可避免外网波动；脚本放 `.tmp/`，结束后停服务并删掉。
5. **清理**：用 `manage remove deleteFiles` 删掉本次验收建的任务与文件；确认 Motrix 任务列表里没有
   遗留的 `file.bin` 等测试任务，也没有残留的 `motrix watch` / 夹具进程；`.tmp` 删除。
6. **说明**：刚发布完用 `@beta` 可能仍解析到上一版（pnpm `minimumReleaseAge`），此时用精确版本号
   安装；GitHub 文档已更新但 npm 页面（README/CHANGELOG 来自已发布 tarball）未跟属于预期，要同步
   就补发一个 beta/patch。

## 失败与回滚

- npm 版本不可覆盖（72 小时内可 unpublish，之后只能 deprecate）。线上问题发新 patch；确需标记
  废弃用 `npm deprecate dsh-motrix@<version> "<reason>; use <version>"`。
- 发布 workflow 失败先看 `gh run view <run-id> --log`；修好后再推（同版本重跑时 npm 会拒绝已存在
  版本）。不要改已推送的 tag 指向，也不要 force-push。
- 稳定版发现问题：修好后按「版本策略」发下一个 `0.0.x`，不要在已发布版本上改内容。

## 本机环境备注

- 发版验收需要：Motrix 桌面应用已安装并运行、`@motrix/cli` 在 PATH、`gh` 已登录（仅用于查看 run
  与 Release）、当前 DSH profile 可写。
- 推送凭据按全局工作纪律从 Bitwarden 取，通过 `git-push.ps1` 注入子进程；不把 token 写入仓库、
  git config、`.npmrc` 或日志。
- `npm run release:notes -- <version>` 可预览 GitHub Release 正文；
  `node scripts/release-notes.mjs <version>` 同义。
