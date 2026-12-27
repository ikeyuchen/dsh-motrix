import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const plugin = await import("../lib/index.js");
const { createGuardState, decideGuard } = await import("../lib/guard.js");
const { registerMotrixTools, waitBudgetFor } = await import("../lib/tools.js");

/** 最小 ctx：记录注册的工具、提示段、守卫与 effect 清理。 */
function stubCtx({ stripGuidance = false } = {}) {
	const registered = new Map();
	const sections = [];
	const guards = [];
	const disposers = [];
	return {
		registered,
		sections,
		guards,
		disposers,
		ctx: {
			tools: {
				register(def) {
					// 模拟 dsh-tools 0.2.x：defineTool 会丢弃未知的 guidance 字段。
					if (stripGuidance) delete def.guidance;
					registered.set(def.name, def);
					return () => registered.delete(def.name);
				},
				get(name, scope) {
					return scope === undefined || scope === "root" ? registered.get(name) : undefined;
				},
				guard(handler) {
					guards.push(handler);
					return () => {
						const index = guards.indexOf(handler);
						if (index >= 0) guards.splice(index, 1);
					};
				}
			},
			systemPrompt: {
				section(s) {
					sections.push(s);
					return () => {};
				}
			},
			effect(fn) {
				const dispose = fn();
				disposers.push(dispose);
				return dispose;
			},
			logger: { debug() {}, info() {}, warn() {}, error() {} }
		}
	};
}

test("插件导出契约", () => {
	assert.equal(plugin.name, "tool-motrix");
	assert.deepEqual(plugin.inject, ["tools", "systemPrompt"]);
	assert.equal(typeof plugin.apply, "function");
	assert.equal(typeof plugin.Config, "function");
});

test("apply 注册单个网关工具与新宿主 guidance 提示段", async () => {
	const { ctx, registered, sections, guards, disposers } = stubCtx();
	const config = plugin.Config({});
	plugin.apply(ctx, config);
	assert.deepEqual([...registered.keys()], ["motrix"]);
	const tool = registered.get("motrix");
	assert.equal(tool.guidance.order, "TOOL_WEB_FETCH");
	assert.match(tool.guidance.text, /^Motrix for large\/slow links/);
	// 新宿主由 ctx.tools.register 自己注册 guidance 段，插件不能再手工注册一份。
	assert.equal(sections.length, 0);
	assert.equal(guards.length, 1);
	assert.equal(disposers.length, 1);
	for (const dispose of disposers) dispose();
});

test("旧 dsh-tools 不支持 guidance 时回退注册旧提示段", () => {
	const { ctx, registered, sections } = stubCtx({ stripGuidance: true });
	plugin.apply(ctx, plugin.Config({}));
	assert.equal(registered.get("motrix").guidance, undefined);
	assert.equal(sections.length, 1);
	assert.equal(sections[0].name, "tool:motrix");
	assert.equal(sections[0].order, 2050);
	assert.match(sections[0].text({ scope: "root" }), /^Motrix for large\/slow links/);
});

test("工具参数表覆盖三个 action", () => {
	const { ctx, registered } = stubCtx();
	plugin.apply(ctx, plugin.Config({}));
	const tool = registered.get("motrix");
	assert.ok(tool);
	const params = tool.parameters?.properties ?? {};
	assert.ok(params.action, "缺 action");
	assert.deepEqual(params.action.enum, ["download", "tasks", "manage"]);
	for (const key of ["urls", "saveDir", "torrentFile", "taskIds", "op", "deleteFiles", "wait"]) {
		assert.ok(params[key], `缺参数 ${key}`);
	}
	assert.ok(tool.parameters.required.includes("action"));
});

test("配置默认值满足跨字段约束", () => {
	const config = plugin.Config({});
	assert.ok(config.downloadToolTimeoutMs > config.defaultWaitTimeoutMs);
	assert.equal(config.cliCommand, "motrix");
	assert.equal(config.listLimit, 30);
});

test("非法跨字段配置在 apply 时响亮失败", () => {
	const { ctx } = stubCtx();
	const config = plugin.Config({});
	config.downloadToolTimeoutMs = 1000;
	assert.throws(() => plugin.apply(ctx, config), /downloadToolTimeoutMs/);
});

test("bundle 声明与包名一致", () => {
	assert.equal(pkg.dsh?.manifestVersion, 1);
	assert.equal(pkg.dsh?.bundle?.patch, "./cordis.patch.yml");
	const patch = fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8");
	assert.ok(patch.includes(`name: '${pkg.name}'`));
});

test("内置下载守卫：只拦大文件下载，放行只读与小文件命令", () => {
	const state = createGuardState({ guardEnabled: true, guardAllowPatterns: [], guardLargeExtensions: undefined });
	const ask = (name, args) => decideGuard({ name, arguments: args }, state);
	// 大文件（URL / 输出文件名命中后缀）照旧拦截。
	assert.equal(ask("bash", { command: "curl -o x.iso https://example.com/x.iso" })?.kind, "deny");
	assert.equal(ask("bash", { command: "wget -O out.zip https://example.com/a.zip" })?.kind, "deny");
	assert.equal(ask("pwsh", { command: "Invoke-WebRequest -Uri https://example.com/x.msi -OutFile x.msi" })?.kind, "deny");
	// 小文件下载（此前只要出现 -o / -OutFile 就一律误拦）。
	assert.equal(ask("bash", { command: "curl -o small.json https://api.example.com/v1/small.json" }), null);
	assert.equal(ask("pwsh", { command: "Invoke-WebRequest -Uri https://example.com/x.json -OutFile small.json" }), null);
	// 不落盘：stdout、/dev/null、只取头。
	assert.equal(ask("bash", { command: "curl -o /dev/null -w '%{http_code}' https://example.com/x.iso" }), null);
	assert.equal(ask("bash", { command: "curl https://api.example.com/status" }), null);
	assert.equal(ask("read_file", { path: "x.iso" }), null);
	const off = createGuardState({ guardEnabled: false, guardAllowPatterns: [], guardLargeExtensions: undefined });
	assert.equal(decideGuard({ name: "bash", arguments: { command: "curl -o x.iso https://e/x.iso" } }, off), null);
	// 清空后缀列表 = 关闭大文件判定（全部放行）。
	const noExtensions = createGuardState({ guardEnabled: true, guardAllowPatterns: [], guardLargeExtensions: [] });
	assert.equal(decideGuard({ name: "bash", arguments: { command: "curl -o x.iso https://e/x.iso" } }, noExtensions), null);
});

test("下载守卫：大文件拦截与误拦/漏拦回归", () => {
	const state = createGuardState({ guardEnabled: true, guardAllowPatterns: [], guardLargeExtensions: undefined });
	const kind = (name, command) => decideGuard({ name, arguments: { command } }, state)?.kind ?? "allow";
	// 必须拦截：确实落盘 + 大文件后缀证据
	for (const command of [
		"curl -o x.zip https://e.com/x.zip",
		"curl -O https://e.com/x.zip",
		"curl -OJ https://e.com/download/x.zip?id=1",
		"curl -sLO https://e.com/x.zip",
		"curl -o big.zip -H 'X-Note: --head' https://example.com/data",
		"wget -O big.zip \"https://example.com/file?x=--spider\"",
		"aria2c https://example.com/big.zip?x=--dry-run",
		"aria2c https://example.com/big.zip?x=-S",
		"curl -O \\" + "\n  https://example.com/big.zip",
		"wget \\" + "\n  https://example.com/big.zip",
		"Invoke-WebRequest `" + "\n  -Uri https://example.com/x.zip -OutFile big.zip",
		"curl --output x.iso https://e.com/d?id=1",
		"curl -o report https://e.com/a.mp4",
		"curl https://e.com/x.iso > x.iso",
		"wget -q https://e.com/bigfile.iso",
		"wget -c https://e.com/x.iso",
		"wget -Ofoo.zip https://e.com/x",
		"wget -O out.zip https://e.com/a.zip",
		"sudo curl -o x.zip https://e.com/x.zip",
		"env FOO=1 curl -o x.zip https://e.com/x.zip",
		"timeout 60 curl -o x.zip https://e.com/x.zip",
		"xargs curl -O https://e.com/x.zip",
		"cd /tmp\ncurl -o x.zip https://e.com/x.zip",
		"/usr/bin/curl -o x.zip https://e.com/x.zip",
		"./curl -o x.zip https://e.com/x.zip",
		"bash -c 'curl -o x.zip https://e.com/x.zip'",
		"iwr https://e.com/x.msi -OutFile x.msi",
		"Invoke-WebRequest -Uri https://e.com/x.iso -OutFile x",
		"bitsadmin /transfer j https://e.com/x.zip C:\\tmp\\x.zip",
		"certutil -urlcache -split -f https://e.com/x.exe x.exe",
		"aria2c https://e.com/x.iso",
		"aria2c -o x.iso https://e.com/d?id=1",
		"curl --output=x.zip https://e.com/x",
		"curl -o x.zip \"$URL\"",
		"wget --output-document=x.iso https://e.com/x",
		"curl -o 'data(beta).zip' https://e.com/x",
		"curl -d '{\"a\":\"b\"}' -o x.zip https://e.com/d",
		"bash -lc 'curl -o x.zip https://e.com/x.zip'",
		"wsl bash -c 'curl -o x.zip https://e.com/x.zip'",
		"Start-BitsTransfer -Source https://e.com/d?id=1 -Destination C:\\tmp\\x.zip",
		"Start-BitsTransfer -Source https://e.com/d?id=1 -Dest x.zip",
		"bitsadmin /transfer j /download /priority high https://e.com/d?id=1 C:\\tmp\\x.zip",
		"certutil -urlcache -f https://e.com/d?id=1 x.exe",
		"bash -c 'curl -o x.zip https://e.com/x.zip' 2>/dev/null",
		"bash -c 'curl -o x.zip https://e.com/x.zip' >/dev/null 2>&1",
		"cmd /c \"curl -o x.zip https://e.com/x.zip\" 2>NUL",
		"iwr https://e.com/d?id=1 -OutFile (Join-Path $env:TEMP 'x.zip')",
		"Invoke-WebRequest -Uri https://e.com/d?id=1 -OutFile ($dir + '\\x.iso')",
		"aria2c --dry-run=false https://e.com/x.iso",
		'curl https://e.com/download > "big file.zip"',
		"wget -qO- https://e.com/x.zip > out.zip",
		'wget -qO- https://e.com/x.zip > "out file.zip"',
		"$r = Invoke-WebRequest -Uri https://e.com/x.zip -OutFile x.zip",
		"sudo -u root curl -o x.zip https://e.com/x.zip",
		"timeout -s KILL 60 curl -o x.zip https://e.com/x.zip",
		"env -u HOME curl -o x.zip https://e.com/x.zip",
		'echo "$(curl -o x.zip https://e.com/x.zip)"',
		'out="$(curl -o x.zip https://e.com/x.zip)"',
		"echo `curl -o x.zip https://e.com/x.zip`",
		"curl -O example.com/x.zip",
		"wget example.com/x.zip",
		"curl -O --url=https://e.com/x.zip",
		'& "C:\\Program Files\\curl\\curl.exe" -o x.zip https://e.com/x.zip',
		"FOO='a b' curl -o x.zip https://e.com/x.zip",
		"Invoke-WebRequest -Uri https://e.com/download -OutFile (Join-Path (Get-Location) 'x.zip')",
		"Start-BitsTransfer -Source https://e.com/download -Destin x.zip",
		"iwr https://e.com/download -OutF x.zip"
	]) {
		assert.equal(kind("bash", command), "deny", `应拦截: ${command}`);
	}
	// 必须放行（此前误拦的写法）：小文件、尺寸未知、stdout/管道/只取头
	for (const command of [
		"grep -rn aria2c .",
		"git commit -m 'fix: aria2c cleanup'",
		"curl https://api.e.com/status",
		"curl -s https://api.e.com/status 2>/dev/null",
		"curl -I https://e.com/a.iso",
		"curl https://e.com/a.zip | tar xz",
		"git clone https://e.com/x.git",
		"npm install",
		"echo hello",
		"curl -o small.json https://api.e.com/v1/small.json",
		"curl -sSL -o install.sh https://get.e.com/install.sh",
		"curl -o /dev/null -w '%{http_code}' https://e.com/probe",
		"curl -o - https://e.com/x.iso",
		"curl -o NUL https://e.com/x.iso",
		"curl https://e.com/x.iso",
		"curl -OJ https://e.com/download?id=1",
		"wget -q https://e.com/file",
		"wget -qO- https://e.com/a.zip | tar xz",
		"wget --spider https://e.com/x.iso",
		"iwr https://e.com/x.iso",
		"aria2c https://e.com/small.txt",
		"curl -fsSL https://get.e.com/install.sh | sh",
		"curl -o 'small file.json' https://api.e.com/x",
		"wget -O - https://e.com/x.iso -o log.txt",
		"iwr https://e.com/x.zip -OutFile $null",
		"curl -o small.json \"https://e.com/x.iso/child.json\"",
		"curl -o small.json \"https://e.com/b.json?a=1#x.iso\"",
		"curl -o small.json \"https://api.e.com/export?filename=backup.zip\"",
		"curl -sL https://e.com/x.zip -o /dev/null",
		"wget --output-document=- https://e.com/x.zip",
		"wget -O /dev/null https://e.com/x.zip",
		"aria2c --dry-run=true https://e.com/x.iso",
		"aria2c -S https://e.com/x.iso",
		"curl -o small.json -e https://e.com/a.zip https://api.e.com/x",
		"curl -o small.json --referer \"https://e.com/x.iso\" https://api.e.com/status",
		"curl -X HEAD -o small.json https://e.com/x.zip",
		"curl -e https://e.com/a.zip https://api.e.com/status",
		"curl -Tmovie.zip https://api.e.com/upload",
		"curl -d@payload.zip https://api.e.com/ingest",
		"curl -bcookies.zip https://api.e.com/json",
		"curl -ehttps://e.com/a.zip https://api.e.com/status",
		"wget -oMyLOG.zip https://api.e.com/small",
		"curl -d 'a > b.zip' https://api.e.com/ingest",
		"curl -o small.json https://api.e.com/status -H 'X: a > b.zip'",
		'curl "https://api.e.com/download?next->x.zip"',
		"Copy-Item a -Destination (Join-Path $d 'x.zip'); iwr https://e.com/small.json",
		"New-Item -Destination (Join-Path $d 'x.zip'); Invoke-WebRequest -Uri https://e.com/download",
		"iwr https://e.com/small.json -OutFile small.json -Headers @{'X'='-Destination (x.zip)'}",
		'curl "https://e.com/x.zip?flag=-O"',
		'curl "https://e.com/x.zip?q=--remote-name"'
	]) {
		assert.equal(kind("bash", command), "allow", `应放行: ${command}`);
	}
	// 当前 profile 的 bash 入口是 ops_bash，同样要覆盖
	assert.equal(kind("ops_bash", "curl -o x.zip https://e.com/x.zip"), "deny");
	assert.equal(kind("ops_bash", "curl -o small.json https://api.e.com/small.json"), "allow");
});

test("ctx.tools.guard 接线：拒绝返回理由，放行或异常返回 undefined", () => {
	const { ctx, guards } = stubCtx();
	plugin.apply(ctx, plugin.Config({}));
	assert.equal(guards.length, 1);
	const guard = guards[0];
	const denied = guard({ name: "bash", arguments: { command: "curl -o x.zip https://e.com/x.zip" } });
	assert.equal(typeof denied, "string");
	assert.match(denied, /^下载守卫拦截：curl/);
	assert.equal(guard({ name: "bash", arguments: { command: "curl https://api.e.com/status" } }), undefined);
	// 守卫自身异常必须 fail-open，不打断其他工具。
	const throwing = { name: "bash", arguments: { get command() { throw new Error("boom"); } } };
	assert.equal(guard(throwing), undefined);
});

test("后台下载：owner 取 Agent.id，rootCallId 取 exec.rootCallId", async () => {
	const { ctx, registered } = stubCtx();
	const specs = [];
	ctx.get = (name) => name === "jobs" ? { start(spec) { specs.push(spec); return "motrix-test-job"; } } : undefined;
	plugin.apply(ctx, plugin.Config({}));
	const result = await registered.get("motrix").execute(
		{ action: "download", urls: ["https://e.com/a.iso"], saveDir: os.tmpdir(), run_in_background: true },
		{ callId: "call-1", rootCallId: "root-1", agent: { id: "session-1" } }
	);
	assert.deepEqual(result, { kind: "background", jobId: "motrix-test-job", label: `motrix download 1 URL(s) -> ${os.tmpdir()}` });
	assert.equal(specs.length, 1);
	assert.equal(specs[0].kind, "motrix");
	assert.equal(specs[0].owner, "session-1");
	assert.deepEqual(specs[0].toolCall, { callId: "call-1", rootCallId: "root-1" });
});

test("后台下载：结果只经 JobOutcome.result 交付一次，不重复写入 output 环", async () => {
	const { ctx, registered } = stubCtx();
	const specs = [];
	ctx.get = (name) => (name === "jobs" ? { start(spec) { specs.push(spec); return "motrix-test-job"; } } : undefined);
	const runner = createFakeRunner({
		async callJson(argv) {
			if (argv[0] === "add") return { id: "bg-1", type: "url", status: "queued" };
			throw new Error(`unexpected command ${argv[0]}`);
		}
	});
	const config = plugin.Config({});
	Object.assign(config, { useWatch: false, idempotent: false });
	registerMotrixTools(ctx, config, { runner });
	const result = await registered.get("motrix").execute(
		{ action: "download", urls: ["https://example.com/a.iso"], saveDir: os.tmpdir(), wait: false, run_in_background: true },
		{ callId: "call-bg", rootCallId: "root-bg", agent: { id: "session-bg" }, signal: new AbortController().signal }
	);
	assert.equal(result.kind, "background");
	const appended = [];
	const hooks = specs[0].run({
		id: "motrix-test-job",
		append(text) { appended.push(text); },
		updateProgress() {}
	});
	const outcome = await hooks.done;
	assert.equal(outcome.status, "completed");
	assert.equal(JSON.parse(outcome.result).added, 1);
	assert.equal(JSON.parse(outcome.result).tasks[0].id, "bg-1");
	// 宿主 readBody 会把 output 环与 result 拼接后交付；两边都写会让同一份结果出现两遍。
	assert.deepEqual(appended, []);
});

test("删除保护：链接/目录/大小未知时只删任务记录", async () => {
	const { checkFileForDelete } = await import("../lib/inspect.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-motrix-delete-"));
	try {
		const file = path.join(dir, "a.bin");
		fs.writeFileSync(file, "abc");
		const task = (over = {}) => ({ status: "completed", finalPath: file, bytesTotal: 3, ...over });
		assert.deepEqual(await checkFileForDelete(task()), { refuse: false });
		assert.equal((await checkFileForDelete(task({ bytesTotal: 4 }))).reason, "size-changed");
		assert.equal((await checkFileForDelete(task({ bytesTotal: undefined }))).reason, "size-unknown");
		assert.equal((await checkFileForDelete(task({ finalPath: path.join(dir, "missing.bin") }))).reason, "file-missing");
		assert.equal((await checkFileForDelete(task({ finalPath: undefined }))).reason, "path-unknown");
		assert.equal((await checkFileForDelete(task({ finalPath: dir }))).reason, "not-a-regular-file");
		assert.equal((await checkFileForDelete(undefined)).reason, "task-not-in-list-window");
		assert.deepEqual(await checkFileForDelete(task({ status: "downloading" })), { refuse: false });
		const link = path.join(dir, "link.bin");
		try {
			fs.symlinkSync(file, link);
			assert.equal((await checkFileForDelete(task({ finalPath: link }))).reason, "symlink");
		} catch {
			/* Windows 无权限建符号链接时跳过该断言 */
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("stale 标记：queued 不算 stale，下载中无进展会标 stale", async () => {
	const { noteTasks, staleOf } = await import("../lib/inspect.js");
	const id = `test-stale-${Date.now()}-${Math.random()}`;
	noteTasks([{ id, status: "queued", bytesDone: 0 }]);
	assert.equal(staleOf({ id, status: "queued" }, 0), false);
	for (const status of ["fetching_metadata", "downloading", "finalizing"]) {
		noteTasks([{ id, status, bytesDone: 1 }]);
		assert.equal(staleOf({ id, status }, 0), true, `${status} 无进展应 stale`);
	}
	// 字节数变化刷新进展时间。
	noteTasks([{ id, status: "downloading", bytesDone: 2 }]);
	assert.equal(staleOf({ id, status: "downloading" }, 1000), false);
	assert.equal(staleOf({ id, status: "completed" }, 0), false);
});

test("兼容性声明覆盖 DSH 0.4 测试基线", () => {
	assert.equal(pkg.engines.dsh, ">=0.2.0-rc.2 <0.5.0-0");
	assert.equal(pkg.peerDependencies["@deepseek-ai/dsh-tools"], ">=0.2.0-rc.2 <0.5.0-0");
	assert.equal(pkg.peerDependencies["@deepseek-ai/schemastery"], ">=3.18.4 <3.22.0-0 || >=3.20.2-alpha.3 <3.22.0-0");
	assert.equal(pkg.devDependencies["@deepseek-ai/dsh-tools"], "0.4.0-rc.1");
	assert.equal(pkg.devDependencies["@deepseek-ai/schemastery"], "~3.21.0");
});

test("sha256 显式校验：未完成/路径缺失/远端如实报告，未请求时不占字段", async () => {
	const { verifyTask } = await import("../lib/inspect.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-motrix-verify-"));
	try {
		const file = path.join(dir, "a.bin");
		fs.writeFileSync(file, "abc");
		const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
		const task = (over = {}) => ({ status: "completed", finalPath: file, bytesTotal: 3, ...over });
		assert.deepEqual(await verifyTask(task(), sha), { ok: true, sha256: "match" });
		assert.equal(await verifyTask(task()), undefined);
		assert.deepEqual(await verifyTask(task({ status: "paused" }), sha), { ok: false, reason: "not-settled" });
		assert.deepEqual(await verifyTask(task({ finalPath: undefined }), sha), { ok: false, reason: "path-unknown" });
		assert.deepEqual(await verifyTask(task(), sha, undefined, { remote: true }), { ok: false, reason: "remote" });
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("远端 endpoint 删除不凭本机文件放行 --delete-files", async () => {
	const { checkFileForDelete } = await import("../lib/inspect.js");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-motrix-remote-"));
	try {
		const file = path.join(dir, "a.bin");
		fs.writeFileSync(file, "abc");
		const task = { status: "completed", finalPath: file, bytesTotal: 3 };
		assert.deepEqual(await checkFileForDelete(task, { remote: true }), { refuse: true, reason: "remote" });
		assert.deepEqual(await checkFileForDelete({ status: "downloading" }, { remote: true }), { refuse: false });
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("等待预算扣除已耗时与收尾余量", () => {
	const config = { downloadToolTimeoutMs: 100000, defaultWaitTimeoutMs: 60000 };
	assert.equal(waitBudgetFor(config, 30000, 5000), 30000);
	assert.equal(waitBudgetFor(config, 90000, 10000), 60000);
	assert.equal(waitBudgetFor(config, undefined, 80000), 0);
});

/** 用于直接测 registerMotrixTools 的假 runner；未用方法抛错以免静默走错分支。 */
function createFakeRunner(overrides = {}) {
	return {
		async callJson() { throw new Error("unexpected runner.callJson"); },
		async call() { throw new Error("unexpected runner.call"); },
		async openStream() { throw new Error("unexpected runner.openStream"); },
		async addViaBridge() { return undefined; },
		async bridgeTaskExists() { return true; },
		dispose() {},
		...overrides
	};
}

function createRegisteredTool(runner, overrides = {}) {
	const { ctx, registered } = stubCtx();
	const config = plugin.Config({});
	Object.assign(config, { useWatch: false, idempotent: false, ...overrides });
	registerMotrixTools(ctx, config, { runner });
	return registered.get("motrix");
}

function testExecution() {
	return { callId: "call-test", rootCallId: "call-test", signal: new AbortController().signal };
}

test("queued 转 downloading 时重置停滞计时，不沿用排队耗时", async () => {
	let listCalls = 0;
	const task = (status, bytesDone) => ({
		id: "t1",
		type: "url",
		name: "x.zip",
		status,
		bytesDone,
		bytesTotal: 100,
		createdAt: 1,
		saveDir: os.tmpdir()
	});
	const runner = createFakeRunner({
		async callJson(argv) {
			if (argv[0] === "add") return task("queued", 0);
			if (argv[0] !== "list") throw new Error(`unexpected command ${argv[0]}`);
			listCalls += 1;
			if (listCalls === 1) return { tasks: [task("queued", 0)], total: 1 };
			if (listCalls === 2) return { tasks: [task("downloading", 0)], total: 1 };
			return { tasks: [task("completed", 100)], total: 1 };
		}
	});
	const tool = createRegisteredTool(runner, { pollIntervalMs: 50, stallWindowMs: 20 });
	const result = await tool.execute(
		{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), waitTimeoutMs: 500 },
		testExecution()
	);
	assert.equal(listCalls, 3);
	assert.equal(result.settled, true);
	assert.equal(result.tasks[0].status, "completed");
	assert.equal(result.hint, undefined);
});

test("桥接提交结果不确定时重试同 key，不再回落到 CLI", async () => {
	let bridgeAttempts = 0;
	let cliAdds = 0;
	const runner = createFakeRunner({
		async addViaBridge() {
			bridgeAttempts += 1;
			throw new Error("socket closed");
		},
		async callJson(argv) {
			if (argv[0] === "add") cliAdds += 1;
			return { id: "should-not-add", type: "url", status: "queued" };
		}
	});
	const tool = createRegisteredTool(runner, { idempotent: true });
	await assert.rejects(
		tool.execute(
			{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), wait: false },
			testExecution()
		),
		/may already exist/
	);
	assert.equal(bridgeAttempts, 2);
	assert.equal(cliAdds, 0);
});

test("桥接在提交前就不可用（返回 undefined）时仍回落 CLI", async () => {
	let cliAdds = 0;
	const runner = createFakeRunner({
		async addViaBridge() { return undefined; },
		async callJson(argv) {
			if (argv[0] === "add") {
				cliAdds += 1;
				return { id: "cli-1", type: "url", status: "queued" };
			}
			throw new Error(`unexpected command ${argv[0]}`);
		}
	});
	const tool = createRegisteredTool(runner, { idempotent: true });
	const result = await tool.execute(
		{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), wait: false },
		testExecution()
	);
	assert.equal(cliAdds, 1);
	assert.equal(result.added, 1);
	assert.equal(result.tasks[0].id, "cli-1");
});

test("torrent 同路径内容改变时派生不同的幂等键", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-motrix-torrent-"));
	try {
		const file = path.join(dir, "same.torrent");
		fs.writeFileSync(file, "torrent-one");
		const bridgeParams = [];
		const runner = createFakeRunner({
			async addViaBridge(params) {
				bridgeParams.push(params);
				return { id: `task-${bridgeParams.length}`, type: "bt", status: "queued", name: "same.torrent" };
			}
		});
		const tool = createRegisteredTool(runner, { idempotent: true });
		await tool.execute(
			{ action: "download", torrentFile: file, saveDir: dir, wait: false },
			testExecution()
		);
		fs.writeFileSync(file, "torrent-two");
		await tool.execute(
			{ action: "download", torrentFile: file, saveDir: dir, wait: false },
			testExecution()
		);
		assert.equal(bridgeParams.length, 2);
		assert.notEqual(bridgeParams[0].base64, bridgeParams[1].base64);
		assert.notEqual(bridgeParams[0].idempotencyKey, bridgeParams[1].idempotencyKey);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("非法 waitTimeoutMs 在创建任务前失败", async () => {
	let calls = 0;
	const runner = createFakeRunner({
		async callJson() {
			calls += 1;
			return { id: "x", type: "url", status: "queued" };
		}
	});
	const tool = createRegisteredTool(runner, {});
	for (const waitTimeoutMs of [0, -5, Number.NaN]) {
		await assert.rejects(
			tool.execute({ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), waitTimeoutMs }, testExecution()),
			/waitTimeoutMs/
		);
	}
	assert.equal(calls, 0);
});

test("等待预算截断轮询间隔，不超预算等待", async () => {
	const task = { id: "t-budget", type: "url", name: "x.zip", status: "queued", bytesDone: 0, bytesTotal: 100, createdAt: 1, saveDir: os.tmpdir() };
	let listCalls = 0;
	const runner = createFakeRunner({
		async callJson(argv) {
			if (argv[0] === "add") return task;
			if (argv[0] === "list") {
				listCalls += 1;
				return { tasks: [task], total: 1 };
			}
			throw new Error(`unexpected command ${argv[0]}`);
		}
	});
	const tool = createRegisteredTool(runner, { pollIntervalMs: 2000, stallWindowMs: 0 });
	const started = Date.now();
	const result = await tool.execute(
		{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), waitTimeoutMs: 30 },
		testExecution()
	);
	const elapsed = Date.now() - started;
	assert.equal(result.settled, false);
	assert.equal(listCalls, 2);
	assert.ok(elapsed < 500, `等待 ${elapsed}ms 超过预算容差`);
	assert.match(result.hint, /Wait budget of 30 ms exhausted/);
});

test("取消发生在轮询等待前会立即结束，不等待完整轮询间隔", async () => {
	const task = { id: "t-cancel", type: "url", name: "x.zip", status: "queued", bytesDone: 0, bytesTotal: 100, createdAt: 1, saveDir: os.tmpdir() };
	const controller = new AbortController();
	const runner = createFakeRunner({
		async callJson(argv) {
			if (argv[0] === "add") return task;
			if (argv[0] === "list") {
				controller.abort(new Error("cancelled by test"));
				return { tasks: [task], total: 1 };
			}
			throw new Error(`unexpected command ${argv[0]}`);
		}
	});
	const tool = createRegisteredTool(runner, { pollIntervalMs: 10000, stallWindowMs: 0 });
	const started = Date.now();
	await assert.rejects(
		tool.execute(
			{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), waitTimeoutMs: 60000 },
			{ callId: "c", rootCallId: "c", signal: controller.signal }
		),
		/cancelled by test/
	);
	assert.ok(Date.now() - started < 1500);
});

test("桥接存在性校验期间取消会立即上抛，不回退 CLI", async () => {
	const controller = new AbortController();
	let existsCalls = 0;
	let cliAdds = 0;
	const runner = createFakeRunner({
		async addViaBridge() {
			return { id: "bridge-1", type: "url", name: "x.zip", status: "queued" };
		},
		async bridgeTaskExists() {
			existsCalls += 1;
			controller.abort(new Error("cancel-exists"));
			return false;
		},
		async callJson(argv) {
			if (argv[0] === "add") cliAdds += 1;
			return { id: "cli-1", type: "url", status: "queued" };
		}
	});
	const tool = createRegisteredTool(runner, { idempotent: true });
	await assert.rejects(
		tool.execute(
			{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), wait: false },
			{ callId: "c", rootCallId: "c", signal: controller.signal }
		),
		/cancel-exists/
	);
	assert.equal(existsCalls, 1);
	assert.equal(cliAdds, 0);
});

test("桥接明确拒绝不重试也不报结果未知", async () => {
	let attempts = 0;
	let cliAdds = 0;
	const rejected = new Error("motrix bridge download/add failed: invalid uris");
	rejected.rejected = true;
	const runner = createFakeRunner({
		async addViaBridge() {
			attempts += 1;
			throw rejected;
		},
		async callJson(argv) {
			if (argv[0] === "add") cliAdds += 1;
			return { id: "cli-1", type: "url", status: "queued" };
		}
	});
	const tool = createRegisteredTool(runner, { idempotent: true });
	await assert.rejects(
		tool.execute(
			{ action: "download", urls: ["https://example.com/x.zip"], saveDir: os.tmpdir(), wait: false },
			testExecution()
		),
		/bridge download\/add failed/
	);
	assert.equal(attempts, 1);
	assert.equal(cliAdds, 0);
});

test("select 超出安全整数时响亮失败", async () => {
	const runner = createFakeRunner({
		async callJson() {
			throw new Error("应当先拒绝参数，不应调用 runner");
		}
	});
	const tool = createRegisteredTool(runner, {});
	await assert.rejects(
		tool.execute(
			{ action: "download", urls: ["magnet:?xt=urn:btih:example"], saveDir: os.tmpdir(), select: "9007199254740993" },
			testExecution()
		),
		/select index is too large/
	);
});

test("发行说明：从 CHANGELOG 提取当前版本小节并附安装命令", async () => {
	const { extractReleaseNotes, renderReleaseNotes } = await import("../scripts/release-notes.mjs");
	const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
	const notes = extractReleaseNotes(changelog, pkg.version);
	assert.ok(notes.length > 0);
	assert.match(notes, /^-\s+/m);
	assert.ok(!/^##\s/m.test(notes), "小节不应混入下一个版本标题");
	assert.ok(!/\b(?:ctx|exec|handle)\.[A-Za-z]|JobOutcome|JobHandle|JobSpec|tools\/pre-execute|codereview\b/i.test(notes));
	const rendered = renderReleaseNotes(changelog, `v${pkg.version}`);
	assert.ok(rendered.includes(notes));
	assert.ok(rendered.includes(`dsh plugin add dsh-motrix@${pkg.version}`));
	assert.throws(() => extractReleaseNotes(changelog, "9.9.9"), /no section/);
	assert.throws(() => extractReleaseNotes(changelog, pkg.version.replace(/^0\.0\./, "9.9.")), /no section/);
});
