#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 提取指定版本的发行说明，供 GitHub Release 正文使用。
 *
 * 用法：node scripts/release-notes.mjs <version|vX.Y.Z> [--changelog <path>]
 * 输出：CHANGELOG 对应小节正文（不含版本标题）+ 安装命令。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 提取 `## <version>（日期）` 到下一个 `## ` 之间的正文；版本不存在或正文为空时抛错。 */
export function extractReleaseNotes(changelog, version) {
	const normalized = String(version ?? "").trim().replace(/^v/, "");
	if (normalized === "") throw new Error("version is required");
	const lines = String(changelog).split(/\r?\n/);
	const heading = new RegExp(`^##\\s+${escapeRegExp(normalized)}(?=\\s|$|[（(])`);
	const start = lines.findIndex((line) => heading.test(line));
	if (start < 0) throw new Error(`CHANGELOG.md has no section for ${normalized}`);
	let end = lines.length;
	for (let index = start + 1; index < lines.length; index += 1) {
		if (/^##\s+/.test(lines[index])) {
			end = index;
			break;
		}
	}
	const body = lines.slice(start + 1, end).join("\n").trim();
	if (body === "") throw new Error(`CHANGELOG.md section for ${normalized} is empty`);
	return body;
}

/** 渲染 GitHub Release 正文：CHANGELOG 小节 + 安装命令。 */
export function renderReleaseNotes(changelog, version) {
	const normalized = String(version ?? "").trim().replace(/^v/, "");
	const body = extractReleaseNotes(changelog, normalized);
	return `${body}\n\n---\n\n安装：\`dsh plugin add dsh-motrix@${normalized}\`（或在 DSH 的插件页输入 \`dsh-motrix\`）。\n`;
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	const args = process.argv.slice(2);
	let version;
	let changelogPath;
	for (let index = 0; index < args.length; index += 1) {
		if (args[index] === "--changelog") {
			changelogPath = args[index + 1];
			index += 1;
			continue;
		}
		if (!args[index].startsWith("--") && version === undefined) version = args[index];
	}
	if (version === undefined) {
		console.error("usage: node scripts/release-notes.mjs <version> [--changelog <path>]");
		process.exit(1);
	}
	try {
		const file = changelogPath === undefined ? path.join(ROOT, "CHANGELOG.md") : path.resolve(changelogPath);
		process.stdout.write(renderReleaseNotes(fs.readFileSync(file, "utf8"), version));
	} catch (error) {
		console.error(`release-notes: ${error.message}`);
		process.exit(1);
	}
}
