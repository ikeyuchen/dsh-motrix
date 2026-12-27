/**
 * dsh-motrix / lib/guard.js
 * ================================
 * 内置下载守卫（从独立插件 dsh-plugin-motrix-guard 合并而来，2026-10-19）：
 * 通过 `ctx.tools.guard` 做一次窄口径检查——shell 类工具里出现
 * 「下载器 + 确实落盘 + 大文件证据」就返回拒绝理由，把模型引导到 motrix
 * （action=download）。
 *
 * 为什么合并：守卫没有模型可见工具、没有提示词段，常驻 token 为 0；
 * 合进来后只装一个插件即可同时获得「下载工具 + 使用纪律」。
 *
 * 边界：只拦「大文件」——证据是 URL 后缀或显式输出文件名后缀命中
 * guardLargeExtensions；小文件（.json/.txt/.sh… 或没有后缀）、`curl URL`
 * （写 stdout）、`curl -o /dev/null`、`-o -`、`curl -I`、`wget --spider`、
 * `curl URL | tar xz` 等全部放行（尺寸未知按小文件处理，宁可漏拦不误拦）。
 * `git clone`、`npm install`、`Get-ChildItem` 同样放行；守卫自身异常一律
 * 返回 undefined 放行（不打断调用）。
 */
import Schema from "@deepseek-ai/schemastery";

/** 只对这几类 shell 执行工具生效；其余工具一律放行。 */
const SHELL_TOOLS = new Set(["bash", "pwsh", "cmd", "run_script", "ops_bash"]);

/** shell 工具的命令文本字段：多数用 command，run_script 用 script。 */
const COMMAND_FIELD = {
	bash: "command",
	pwsh: "command",
	cmd: "command",
	run_script: "script",
	ops_bash: "command"
};

/** 「大文件」后缀默认值（Config.guardLargeExtensions 的出厂值）。 */
const DEFAULT_LARGE_EXTENSIONS = [
	".iso",
	".img",
	".zip",
	".7z",
	".rar",
	".dmg",
	".pkg",
	".msi",
	".exe",
	".bin",
	".tar",
	".gz",
	".xz",
	".mp4",
	".mkv"
];

// ── 命令位置识别 ────────────────────────────────────────────────────────
// 不用「单个前导字符集」：先按 shell 运算符把命令文本切成简单命令段，再跳过
// 包装前缀（sudo/env/timeout/xargs…）与变量赋值，只有段的第一个真实命令词是
// 下载器才算命中。这样 `grep -rn aria2c .`、`echo curl` 不会误判，而
// `sudo curl …`、`cd /tmp\ncurl …`、`/usr/bin/curl …` 都能命中。
const SEGMENT_CHAR_RE = /[;&|\n\r{}()]/;
const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPER_ARG_RE = /^(?:-\d+|--?[A-Za-z][\w-]*(?:=\S*)?|\d+(?:\.\d+)?[smhd]?|[A-Za-z_][A-Za-z0-9_]*=\S*)$/;
const WRAPPERS = new Set([
	"sudo",
	"doas",
	"command",
	"env",
	"timeout",
	"nice",
	"nohup",
	"exec",
	"xargs",
	"setsid",
	"stdbuf",
	"ionice",
	"time",
	"builtin",
	"wsl",
	"then",
	"do",
	"else",
	"elif",
	"if",
	"while",
	"until",
	"!"
]);
const SHELL_WORDS = new Set(["sh", "bash", "zsh", "dash", "fish", "pwsh", "powershell", "cmd"]);
const SHELL_COMMAND_FLAGS = new Set(["-c", "/c", "-command", "--command"]);
/** 合并短选项里的 -c：`bash -lc` / `sh -ec`（长度上限避免把 -ExecutionPolicy 之类长选项当内联旗标）。 */
const SHELL_INLINE_CLUSTER_RE = /^-(?!-)[A-Za-z]{1,4}$/;
const COMMAND_EXT_RE = /\.(?:exe|bat|cmd|ps1)$/i;

/** 包装器里需要独立取值的选项：遇到时连同下一个 token 一起跳过。 */
const WRAPPER_VALUE_FLAGS = {
	sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-T", "-r", "-t", "-U", "-D", "-R"]),
	doas: new Set(["-u", "-C"]),
	env: new Set(["-u", "-C", "-S"]),
	timeout: new Set(["-s", "-k"]),
	nice: new Set(["-n"]),
	ionice: new Set(["-c", "-n", "-p", "-P", "-u"]),
	stdbuf: new Set(["-i", "-o", "-e"]),
	xargs: new Set(["-I", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "-e"]),
	wsl: new Set(["-d", "-u", "--distribution", "--user", "--cd"]),
	exec: new Set(["-a"])
};

/** 下载器命令词 → deny 文案里的展示名。 */
const DOWNLOADERS = new Map([
	["curl", "curl"],
	["wget", "wget"],
	["aria2c", "aria2c"],
	["iwr", "Invoke-WebRequest"],
	["invoke-webrequest", "Invoke-WebRequest"],
	["bitsadmin", "bitsadmin"],
	["start-bitstransfer", "BitsTransfer"],
	["certutil", "certutil"]
]);

/**
 * 默认就写文件的下载器：调用即落盘，不需要额外旗标
 * （wget 同样默认落盘，但 `-O -` / `-qO-` / `--spider` 例外，单独处理）。
 */
const DEFAULT_TO_DISK = new Set(["aria2c", "bitsadmin", "BitsTransfer", "certutil"]);

/** 去掉 token 两端的引号/反引号（保留内部内容）。 */
function cleanToken(raw) {
	return String(raw).replace(/^[`'"]+/, "").replace(/[`'"]+$/, "");
}

/** token 的命令词：去引号、取路径 basename（`/usr/bin/curl`、`.\curl.exe`）、去扩展名、小写。 */
function commandWord(raw) {
	const token = cleanToken(raw);
	const base = token.split(/[\\/]/).pop() || "";
	return base.replace(COMMAND_EXT_RE, "").toLowerCase();
}

/** `bash -c '…'` / `cmd /c …` / `pwsh -Command …`：把内联命令文本再判一遍。 */
function inlineShellCommand(tokens, startIndex) {
	for (let index = startIndex + 1; index < tokens.length; index++) {
		const flag = cleanToken(tokens[index]).toLowerCase();
		const merged = SHELL_INLINE_CLUSTER_RE.test(flag) && flag.includes("c");
		if (!SHELL_COMMAND_FLAGS.has(flag) && !merged) continue;
		const rest = tokens.slice(index + 1).join(" ").trim();
		if (!rest) return null;
		// 内联命令外层的那一对引号由 shell 解释，再判前要去掉；尾随的 `2>/dev/null`、
		// `>log` 等重定向不影响内联文本本身，只取引号内的部分。
		const first = rest[0];
		if (first === "'" || first === '"' || first === "`") {
			const close = rest.indexOf(first, 1);
			if (close > 0) return rest.slice(1, close);
		}
		return rest;
	}
	return null;
}

/**
 * 按 shell 运算符切简单命令段。引号内的运算符不切，
 * 否则 `curl -o 'data(beta).zip'`、`-d '{"a":"b"}'` 会被切成两段而丢掉文件名。
 */
function splitSegments(text) {
	const segments = [];
	let current = "";
	let quote = "";
	let depth = 0;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quote !== "") {
			current += char;
			if (char === quote) quote = "";
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			current += char;
			continue;
		}
		// PowerShell 表达式实参里的括号属于当前命令；命令替换 `$(` 与子 shell `(` 才起新段。
		if (char === "(") {
			if (text[index - 1] === "$") {
				current = current.slice(0, -1);
				segments.push(current);
				current = "";
				continue;
			}
			if (depth > 0 || current.trim() !== "") {
				depth += 1;
				current += char;
				continue;
			}
		} else if (char === ")" && depth > 0) {
			depth -= 1;
			current += char;
			continue;
		}
		if (SEGMENT_CHAR_RE.test(char)) {
			segments.push(current);
			current = "";
			continue;
		}
		current += char;
	}
	segments.push(current);
	return segments;
}

/**
 * 一个简单命令段里的「命令位置」：
 * - `{ display, text }`：该段就是下载器调用，text 供后续证据分析；
 * - `{ inner }`：该段是 shell 包装，需要递归判定内联命令；
 * - `null`：不是下载器。
 */
function inspectSegment(segment) {
	const tokens = tokenize(segment);
	let index = 0;
	while (index < tokens.length) {
		const token = cleanToken(tokens[index]);
		if (token === "=" || /^\$[A-Za-z_]\w*$/.test(token)) {
			index++;
			continue;
		}
		const psAssignment = /^\$[A-Za-z_]\w*=(.+)$/.exec(token);
		if (psAssignment) {
			tokens[index] = psAssignment[1];
			continue;
		}
		if (ASSIGNMENT_RE.test(token)) {
			index++;
			continue;
		}
		const word = commandWord(tokens[index]);
		if (SHELL_WORDS.has(word)) {
			const inline = inlineShellCommand(tokens, index);
			return inline === null ? null : { inner: inline };
		}
		if (WRAPPERS.has(word)) {
			// `command -v curl` / `builtin -p curl` 只是查询，不是执行下载器
			if ((word === "command" || word === "builtin") && tokens[index + 1] && cleanToken(tokens[index + 1]).startsWith("-")) {
				return null;
			}
			const valueFlags = WRAPPER_VALUE_FLAGS[word];
			index++;
			while (index < tokens.length) {
				const argument = cleanToken(tokens[index]);
				if (!argument) {
					index++;
					continue;
				}
				if (ASSIGNMENT_RE.test(argument) || WRAPPER_ARG_RE.test(argument)) {
					index++;
					if (valueFlags?.has(argument.toLowerCase()) && !argument.includes("=")) index++;
					continue;
				}
				break;
			}
			continue;
		}
		const display = DOWNLOADERS.get(word);
		if (display === undefined) return null;
		if (display === "certutil" && !tokens.some((item) => /^-{1,2}urlcache\b/i.test(cleanToken(item)))) return null;
		return { display, text: segment };
	}
	return null;
}

// ── 「落盘 + 大文件」证据 ──────────────────────────────────────────────
/** curl 短选项里需要取值的字母；解析到它们后，剩余字符是参数值而不是旗标。 */
const CURL_SHORT_ARG_OPTIONS = new Set("AbcCdDeEFHKmoPQrTtUuwxXyYz".split(""));

/** aria2c 短选项里需要取值的字母；解析到它们后，剩余字符是参数值而不是旗标。 */
const ARIA2C_SHORT_ARG_OPTIONS = new Set("dolsjxkmtupir".split(""));

/** 不是「本地真实文件」的落盘目标：stdout / 空设备。 */
const NON_FILE_TARGETS = new Set(["-", "/dev/null", "/dev/stdout", "/dev/stderr", "nul", "$null"]);

const TOKEN_BOUNDARY_RE = /[\s;&|(){}<>]/;

/** 命令段分词：引号内整体保留并去掉成对引号，shell 运算符与重定向符视作分隔。 */
function tokenize(text) {
	const tokens = [];
	let current = "";
	let quote = "";
	const flush = () => {
		if (current) {
			tokens.push(current);
			current = "";
		}
	};
	for (const char of text) {
		if (quote) {
			if (char === quote) quote = "";
			else current += char;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			continue;
		}
		if (TOKEN_BOUNDARY_RE.test(char)) {
			flush();
			continue;
		}
		current += char;
	}
	flush();
	return tokens;
}

/** 按 shell 规则去掉续行（bash `\\`+换行、PowerShell 反引号+换行），避免切成两段。 */
function joinLineContinuations(text) {
	return text.replace(/\\\r?\n/g, "").replace(/`\r?\n/g, "");
}

/** 只在选项位置识别 curl 的只取头旗标；请求头值或 URL 里的同名文本不算。 */
function hasCurlHeadOnly(text) {
	const tokens = tokenize(text);
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token === "--head" || token === "--spider") return true;
		if (token === "--request" || token.startsWith("--request=")) {
			const value = token === "--request" ? tokens[index + 1] ?? "" : token.slice(token.indexOf("=") + 1);
			if (value.toUpperCase() === "HEAD") return true;
			continue;
		}
		if (!/^-[A-Za-z]+$/.test(token)) continue;
		const body = token.slice(1);
		for (let position = 0; position < body.length; position++) {
			const letter = body[position];
			if (letter === "I") return true;
			if (letter === "X") {
				const inline = body.slice(position + 1).replace(/^[=:]/, "");
				const value = inline !== "" ? inline : tokens[index + 1] ?? "";
				if (value.toUpperCase() === "HEAD") return true;
				break;
			}
			if (CURL_SHORT_ARG_OPTIONS.has(letter)) break;
		}
	}
	return false;
}

/** curl 按远端文件名落盘：`-O`（含 -OJ、-sLO 之类的字符簇）、`--remote-name`，只认选项位置。 */
function hasCurlRemoteName(text) {
	for (const token of tokenize(text)) {
		if (token === "--remote-name" || token === "--remote-name-all") return true;
		if (token.length < 2 || token.startsWith("--") || !token.startsWith("-")) continue;
		const body = token.slice(1);
		const name = body.split("=", 1)[0];
		for (const char of name) {
			if (char === "O") return true;
			if (CURL_SHORT_ARG_OPTIONS.has(char)) break;
		}
	}
	return false;
}

/** wget 的 `--spider` 必须本身就是参数 token，不能来自 URL 查询串或请求头值。 */
function hasWgetSpider(text) {
	return tokenize(text).some((token) => token === "--spider");
}

/** aria2c 的探测旗标必须是真正的选项 token，不能来自 URL 查询串或请求头值。 */
function hasAria2Probe(text) {
	const probeLong = new Set(["--dry-run", "--dry-run=true", "--dry-run=1", "--show-files", "--show-files=true", "--show-files=1"]);
	for (const token of tokenize(text)) {
		if (probeLong.has(token)) return true;
		if (!/^-[A-Za-z]+$/.test(token)) continue;
		for (const letter of token.slice(1)) {
			if (letter === "S") return true;
			if (ARIA2C_SHORT_ARG_OPTIONS.has(letter)) break;
		}
	}
	return false;
}

/** 短选项取值（区分大小写）：`-o x` / `-ofoo` / `-sLo x` / `-o=x`。
 *  遇到更早的取值选项后剩余字符是它的参数（如 `curl -do URL`），不能再当输出旗标。 */
function collectShortOutputTargets(tokens, chars, argOptions) {
	const targets = [];
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.length < 2 || !token.startsWith("-") || token.startsWith("--")) continue;
		const body = token.slice(1);
		const equals = body.indexOf("=");
		const name = equals === -1 ? body : body.slice(0, equals);
		const equalsValue = equals === -1 ? "" : body.slice(equals + 1);
		for (let position = 0; position < name.length; position++) {
			const char = name[position];
			if (argOptions.has(char) && !chars.includes(char)) break;
			if (!chars.includes(char)) continue;
			const inline = equalsValue || name.slice(position + 1);
			const next = tokens[index + 1];
			if (inline) targets.push(inline);
			else if (next !== undefined && !next.startsWith("--")) targets.push(next);
			break;
		}
	}
	return targets;
}

/** 长选项取值：`--out file` / `--out=file`（名字区分大小写，与真实 CLI 一致）。 */
function collectLongOutputTargets(tokens, names) {
	const targets = [];
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (!token.startsWith("--")) continue;
		const body = token.slice(2);
		const equals = body.indexOf("=");
		const name = `--${equals === -1 ? body : body.slice(0, equals)}`;
		if (!names.includes(name)) continue;
		const inline = equals === -1 ? "" : body.slice(equals + 1);
		const next = tokens[index + 1];
		if (inline) targets.push(inline);
		else if (next !== undefined) targets.push(next);
	}
	return targets;
}

/** wget 短选项里需要取值的字母；解析到它们后，剩余字符是参数值而不是旗标。 */
const WGET_SHORT_ARG_OPTIONS = new Set("OoaltTwQUeARDIXBPi".split(""));

/** 下载器的显式「输出到文件」旗标语义（短选项区分大小写）。 */
const OUTPUT_FLAG_SPECS = {
	curl: { short: ["o"], long: ["--output"], shortArgs: CURL_SHORT_ARG_OPTIONS },
	wget: { short: ["O"], long: ["--output-document"], shortArgs: WGET_SHORT_ARG_OPTIONS },
	aria2c: { short: ["o"], long: ["--out"], shortArgs: ARIA2C_SHORT_ARG_OPTIONS }
};

/** PowerShell 风格的长参数取值（`-Destination x` / `-Destination:x`，不区分大小写）；
 *  接受无歧义前缀（最少 minFlagLength 个字符）与 `:` / `=` 分隔的紧贴取值。 */
function collectPowerShellTargets(tokens, name, minFlagLength) {
	const targets = [];
	const lower = name.toLowerCase();
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		const lowerToken = token.toLowerCase();
		if (!lowerToken.startsWith("-") || lowerToken.startsWith("--")) continue;
		const separator = lowerToken.search(/[:=]/);
		const flag = separator === -1 ? lowerToken : lowerToken.slice(0, separator);
		if (flag.length < minFlagLength || !lower.startsWith(flag)) continue;
		const inline = separator === -1 ? "" : token.slice(separator + 1);
		const next = tokens[index + 1];
		if (inline) targets.push(inline);
		else if (next !== undefined) targets.push(next);
	}
	return targets;
}

/** 收集命令里「显式写出的文件目标」（尚未判断是否真文件）。 */
function collectOutputTargets(text, downloader) {
	const tokens = tokenize(text);
	if (downloader === "Invoke-WebRequest") return collectPowerShellTargets(tokens, "-OutFile", 5);
	if (downloader === "BitsTransfer") return collectPowerShellTargets(tokens, "-Destination", 5);
	if (downloader === "bitsadmin" || downloader === "certutil") {
		// 两者的目标文件都是最后一个位置参数（bitsadmin /transfer <name> <url> <file>；
		// certutil -urlcache -f <url> [file]）；没有目标时最后一个 token 是 URL，不算。
		const last = tokens[tokens.length - 1];
		if (last === undefined || URL_PREFIX_RE.test(last)) return [];
		return [last];
	}
	const spec = OUTPUT_FLAG_SPECS[downloader];
	if (spec === undefined) return [];
	return [...collectShortOutputTargets(tokens, spec.short, spec.shortArgs), ...collectLongOutputTargets(tokens, spec.long)];
}

/** 收集重定向目标（引号感知）：排除 `2>&1` / `>&2`、`->` / `=>` 与 fd 前缀 `2>` / `*>`。 */
function collectRedirectTargets(text) {
	const targets = [];
	let quote = "";
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quote !== "") {
			if (char === quote) quote = "";
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			continue;
		}
		if (char !== ">") continue;
		const previous = index > 0 ? text[index - 1] : "";
		if (previous === "=" || previous === "-" || previous === "*" || /[0-9]/.test(previous)) continue;
		let cursor = index + 1;
		if (text[cursor] === ">") cursor += 1;
		if (text[cursor] === "&") {
			index = cursor;
			continue;
		}
		while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
		if (cursor >= text.length) continue;
		let target = "";
		const opener = text[cursor];
		if (opener === '"' || opener === "'" || opener === "`") {
			cursor += 1;
			while (cursor < text.length && text[cursor] !== opener) {
				if (opener === '"' && text[cursor] === "\\" && cursor + 1 < text.length) {
					target += text[cursor + 1];
					cursor += 2;
					continue;
				}
				target += text[cursor++];
			}
			index = cursor;
		} else {
			while (cursor < text.length && !/[\s;&|<>]/.test(text[cursor])) target += text[cursor++];
			index = cursor - 1;
		}
		if (target) targets.push(cleanToken(target));
	}
	return targets;
}

/** 落盘目标是不是本地真实文件（stdout、/dev/null、NUL、$null 都不算）。 */
function isRealFileTarget(raw) {
	const target = cleanToken(String(raw)).toLowerCase();
	if (!target) return false;
	return !NON_FILE_TARGETS.has(target);
}

const URL_PREFIX_RE = /^(?:https?|ftp):\/\/\S+/i;
/** curl/wget 也接受不带 scheme 的主机路径（如 `example.com/x.zip`，按 http 处理）。 */
const SCHEMELESS_URL_RE = /^(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?\/\S+$/;

/**
 * 取值是「元数据」而不是下载源的参数：其后的 URL 只算引用/头信息，不算大文件证据
 * （如 `curl -e https://…/a.zip`、`-H '…'`、`--data …`）。
 * 只收「取值可能是一个裸 URL」的参数；短选项区分大小写，`-O`（curl 按远端名落盘、
 * wget 写文件）与 `-c`（wget 续传）都不能算，否则会漏掉真正的下载 URL。
 */
const NON_SOURCE_URL_FLAGS = new Set([
	"-e",
	"-H",
	"-b",
	"-d",
	"-F",
	"-T",
	"-x",
	"-A",
	"-u",
	"-o",
	"-D",
	"-U",
	"-X",
	"-w",
	"-r",
	"-K",
	"-E",
	"-m",
	"-P",
	"-a",
	"--referer",
	"--header",
	"--cookie",
	"--cookie-jar",
	"--data",
	"--data-raw",
	"--data-binary",
	"--data-urlencode",
	"--data-ascii",
	"--form",
	"--upload-file",
	"--proxy",
	"--preproxy",
	"--user-agent",
	"--user",
	"--request",
	"--write-out",
	"--range",
	"--limit-rate",
	"--max-filesize",
	"--config",
	"--interface",
	"--output",
	"--output-document",
	"--out",
	"--directory-prefix",
	"--append-output",
	"--post-data",
	"--body-data",
	"--method",
	"--load-cookies",
	"--save-cookies",
	"--ca-certificate",
	"--certificate",
	"--private-key",
	"--password",
	"--dump-header"
]);

/** 该 token 是否是「其值是元数据、不是下载源」的参数。 */
function isNonSourceFlag(token) {
	return NON_SOURCE_URL_FLAGS.has(token.startsWith("--") ? token.toLowerCase() : token);
}

/**
 * 收集命令里的下载源 URL：token 以 http(s)/ftp 开头或是不带 scheme 的主机路径，
 * 且前一个 token 不是元数据参数（`-e`/`-H`/`--data` 等）；支持 `--url=…`。
 */
function collectUrlTokens(text) {
	const tokens = tokenize(text);
	const urls = [];
	for (let index = 0; index < tokens.length; index++) {
		let token = tokens[index];
		const inlineUrl = /^--url=/i.test(token);
		if (inlineUrl) token = token.slice("--url=".length);
		if (!URL_PREFIX_RE.test(token) && !SCHEMELESS_URL_RE.test(token)) continue;
		if (!inlineUrl && index > 0 && isNonSourceFlag(tokens[index - 1])) continue;
		urls.push(token);
	}
	return urls;
}

/** 转义一段文本里的正则元字符。 */
function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 把后缀列表编译成正则：后缀后不能紧跟字母数字或点（避免 `iso.example.com` 误伤）。
 * @param {string[]} extensions
 * @returns {RegExp | null}
 */
function compileExtensionMatcher(extensions) {
	const alternatives = [];
	for (const raw of extensions) {
		if (typeof raw !== "string") continue;
		const trimmed = raw.trim().toLowerCase();
		if (!trimmed) continue;
		const withDot = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
		alternatives.push(escapeRegExp(withDot));
	}
	if (alternatives.length === 0) return null;
	return new RegExp(`(?:${alternatives.join("|")})(?![A-Za-z0-9.])`, "i");
}

/**
 * URL 的最后一个路径段（去掉查询串/锚点）。后缀证据只看文件名，
 * 避免 `x.iso/child.json`、`export?filename=backup.zip` 这类路径/参数误判。
 */
function urlFileName(url) {
	const withoutQuery = url.split(/[?#]/)[0];
	const slash = withoutQuery.lastIndexOf("/");
	return slash === -1 ? withoutQuery : withoutQuery.slice(slash + 1);
}

/** 命令里是否有「URL 以大文件后缀结尾」。 */
function hasLargeExtensionUrl(text, matcher) {
	for (const url of collectUrlTokens(text)) {
		if (matcher.test(urlFileName(url))) return true;
	}
	return false;
}

/** 显式输出目标（-o/-O/-OutFile/重定向）里是否有大文件后缀。 */
/**
 * PowerShell 的 `-OutFile` / `-Destination` 可以接表达式：
 * `-OutFile (Join-Path $env:TEMP 'x.zip')` / `-Destination ($dir + '\x.zip')`。
 * 表达式里的后缀同样算大文件证据；按括号配平提取完整实参。
 */
function psExpressionTargets(text) {
	const targets = [];
	const startPattern = /-([A-Za-z]+)\s*(?::|=)?\s*\(/g;
	let match;
	while ((match = startPattern.exec(text)) !== null) {
		const flag = `-${match[1].toLowerCase()}`;
		if (flag.length < 5 || !("-outfile".startsWith(flag) || "-destination".startsWith(flag))) continue;
		let depth = 1;
		let cursor = match.index + match[0].length;
		let quote = "";
		while (cursor < text.length && depth > 0) {
			const char = text[cursor++];
			if (quote !== "") {
				if (char === quote) quote = "";
				continue;
			}
			if (char === '"' || char === "'") {
				quote = char;
				continue;
			}
			if (char === "(") depth += 1;
			else if (char === ")") depth -= 1;
		}
		targets.push(text.slice(match.index + match[0].length - 1, cursor));
		startPattern.lastIndex = cursor;
	}
	return targets;
}

/** 显式输出目标（-o/-O/-OutFile/重定向/表达式）里是否有大文件后缀。 */
function hasLargeTarget(text, downloader, matcher) {
	const targets = [...collectOutputTargets(text, downloader), ...collectRedirectTargets(text)];
	if (targets.some((target) => isRealFileTarget(target) && matcher.test(target))) return true;
	if (downloader === "Invoke-WebRequest" || downloader === "BitsTransfer") {
		return psExpressionTargets(text).some((expression) => matcher.test(expression));
	}
	return false;
}

/** 这次调用是否真的把内容写到本地文件（stdout、/dev/null、只取头都不算）。 */
function writesToFile(text, downloader) {
	if (downloader === "curl") {
		if (hasCurlHeadOnly(text)) return false;
		if (collectOutputTargets(text, downloader).some(isRealFileTarget)) return true;
		if (hasCurlRemoteName(text)) return true;
		return collectRedirectTargets(text).some(isRealFileTarget);
	}
	if (downloader === "wget") {
		// wget 默认写当前目录；`--spider` 只取头，`-O -` / `--output-document=-` 写 stdout。
		if (hasWgetSpider(text)) return false;
		const targets = collectOutputTargets(text, downloader);
		if (targets.length === 0 || targets.some(isRealFileTarget)) return true;
		const writesStdout = targets.some((target) => cleanToken(String(target)) === "-");
		return writesStdout && collectRedirectTargets(text).some(isRealFileTarget);
	}
	if (downloader === "Invoke-WebRequest") {
		// iwr 不带 -OutFile 只把响应读进内存；表达式目标（`-OutFile (Join-Path …)`）也算落盘。
		if (collectOutputTargets(text, downloader).some(isRealFileTarget)) return true;
		return psExpressionTargets(text).length > 0;
	}
	if (downloader === "aria2c" && hasAria2Probe(text)) return false;
	return DEFAULT_TO_DISK.has(downloader);
}

/**
 * 这段命令是否是「下载器下载大文件到本地」。
 * 只有落盘且 URL/输出名命中大文件后缀才成立：小文件与尺寸未知一律放行，
 * 不因为出现 -o/-O 之类的旗标就拦截。
 */
function downloadsLargeFile(text, downloader, matcher) {
	if (matcher === null) return false;
	if (!writesToFile(text, downloader)) return false;
	if (hasLargeTarget(text, downloader, matcher)) return true;
	return hasLargeExtensionUrl(text, matcher);
}

/** 读 `$(` 起的括号内容（尊重引号），返回内容与结束位置；不配平返回 null。 */
function readParenthesized(text, openIndex) {
	let depth = 0;
	let quote = "";
	for (let index = openIndex; index < text.length; index++) {
		const char = text[index];
		if (quote !== "") {
			if (quote === '"' && char === "\\" && index + 1 < text.length) {
				index += 1;
				continue;
			}
			if (char === quote) quote = "";
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			continue;
		}
		if (char === "(") depth += 1;
		else if (char === ")") {
			depth -= 1;
			if (depth === 0) return { content: text.slice(openIndex + 1, index), end: index };
		}
	}
	return null;
}

/** 提取命令替换内容：`$(…)` 与反引号（单引号内不算）。 */
function commandSubstitutions(text) {
	const found = [];
	let quote = "";
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quote === "'") {
			if (char === "'") quote = "";
			continue;
		}
		if (char === "\\") {
			index += 1;
			continue;
		}
		if (char === '"') {
			quote = quote === '"' ? "" : '"';
			continue;
		}
		if (char === "'" && quote === "") {
			quote = "'";
			continue;
		}
		if (char === "$" && text[index + 1] === "(") {
			const parsed = readParenthesized(text, index + 1);
			if (parsed !== null) {
				found.push(parsed.content);
				index = parsed.end;
				continue;
			}
		}
		if (char === "`") {
			let end = index + 1;
			while (end < text.length && text[end] !== "`") {
				if (text[end] === "\\") end += 1;
				end += 1;
			}
			if (end < text.length) {
				found.push(text.slice(index + 1, end));
				index = end;
			}
		}
	}
	return found;
}

/** 命令段是否命中「下载大文件」；命中返回下载器展示名。 */
function findLargeDownload(text, matcher) {
	for (const inner of commandSubstitutions(text)) {
		const hit = findLargeDownload(inner, matcher);
		if (hit !== null) return hit;
	}
	for (const segment of splitSegments(text)) {
		const hit = inspectSegment(segment);
		if (hit === null) continue;
		if (hit.inner !== undefined) {
			const inner = findLargeDownload(hit.inner, matcher);
			if (inner !== null) return inner;
			continue;
		}
		if (downloadsLargeFile(hit.text, hit.display, matcher)) return hit.display;
	}
	return null;
}

/** 编译 allowPatterns；非法正则记一次警告后忽略（配置小毛病不影响插件加载）。 */
function compileAllowPatterns(patterns, logger) {
	const compiled = [];
	for (const raw of patterns) {
		if (typeof raw !== "string" || !raw.trim()) continue;
		try {
			compiled.push(new RegExp(raw, "i"));
		} catch (error) {
			try {
				logger?.warn?.(`[motrix-guard] guardAllowPatterns 里的正则无法编译，已忽略: ${raw} (${error?.message ?? error})`);
			} catch {}
		}
	}
	return compiled;
}

/** deny 文案：短、可执行，只在拦截时进入模型上下文一次。 */
function denyReason(downloader) {
	return `下载守卫拦截：${downloader} 下载的是大文件（URL/输出文件名命中 guardLargeExtensions），改用 motrix（action=download，多线程/断点续传/磁力）更快更稳；小文件可直接下载，确需 shell 拉大文件可在 guardAllowPatterns 加白名单正则。`;
}

/** 看起来像 shell 执行器、但不在 SHELL_TOOLS 里的工具名（G8 兜底提示，每个名字只警告一次）。 */
const SHELLISH_TOOL_RE = /(?:^|[_-])(?:bash|sh|shell|pwsh|powershell|cmd|exec|script|terminal|command)(?:$|[_-])/i;

/** 对未覆盖的 shell 类工具名 warn 一次，方便发现守卫静默失效。 */
function warnUnmatchedShellTool(state, toolName) {
	if (!toolName || !SHELLISH_TOOL_RE.test(toolName)) return;
	const warned = state.warnedToolNames ?? (state.warnedToolNames = new Set());
	if (warned.has(toolName)) return;
	warned.add(toolName);
	try {
		state.logger?.warn?.(
			`[motrix-guard] 工具名 "${toolName}" 看起来是 shell 执行器，但不在守卫覆盖列表内（${[...SHELL_TOOLS].join("/")}），该工具不会被下载守卫拦截；如属新 shell 工具请更新 lib/guard.js 的 SHELL_TOOLS。`
		);
	} catch {}
}

/**
 * 由插件 Config 构造一次判定状态（apply 时构造一次，热路径只读）。
 * @param {object} config
 * @param {object} [logger]
 */
function createGuardState(config, logger) {
	return {
		enabled: config?.guardEnabled !== false,
		allowPatterns: compileAllowPatterns(Array.isArray(config?.guardAllowPatterns) ? config.guardAllowPatterns : [], logger),
		extensionMatcher: compileExtensionMatcher(
			Array.isArray(config?.guardLargeExtensions) ? config.guardLargeExtensions : DEFAULT_LARGE_EXTENSIONS
		),
		logger,
		warnedToolNames: new Set()
	};
}

/**
 * 判定一次工具调用。
 * @param {unknown} exec ToolExecution：{ name, arguments, signal, ... }
 * @param {{ enabled: boolean, allowPatterns: RegExp[], extensionMatcher: RegExp | null }} state
 * @returns {{ kind: "deny", reason: string } | null} null = 放行
 */
function decideGuard(exec, state) {
	if (!state.enabled) return null;
	const toolName = exec && typeof exec.name === "string" ? exec.name : "";
	if (!SHELL_TOOLS.has(toolName)) {
		warnUnmatchedShellTool(state, toolName);
		return null;
	}

	const args = exec.arguments;
	if (!args || typeof args !== "object") return null;
	const text = args[COMMAND_FIELD[toolName]];
	if (typeof text !== "string" || !text.trim()) return null;
	const effectiveText = joinLineContinuations(text);

	// 白名单最优先：用户显式放行的模式永远放行。
	if (state.allowPatterns.some((pattern) => pattern.test(text) || pattern.test(effectiveText))) return null;

	const downloader = findLargeDownload(effectiveText, state.extensionMatcher);
	return downloader === null ? null : { kind: "deny", reason: denyReason(downloader) };
}

/** Config 片段：内置守卫的三个字段（由 index.js 并入主 Config）。 */
const guardConfigSchema = {
	guardEnabled: Schema.boolean()
		.default(true)
		.description("内置下载守卫：拦截 shell 里下载器下载大文件（URL/输出文件名命中 guardLargeExtensions），引导改用 motrix（默认 true）"),
	guardAllowPatterns: Schema.array(Schema.string())
		.default([])
		.description("下载守卫的正则白名单：命令文本命中任一即放行（大小写不敏感；非法正则被忽略）（默认 []）"),
	guardLargeExtensions: Schema.array(Schema.string())
		.default(DEFAULT_LARGE_EXTENSIONS)
		.description("下载守卫视为大文件的后缀列表（默认 .iso/.img/.zip 等 15 项；匹配 URL 与输出文件名）")
};

export { createGuardState, decideGuard, DEFAULT_LARGE_EXTENSIONS, guardConfigSchema };
