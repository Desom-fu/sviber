import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { spawn, spawnSync } from "node:child_process";
import { installLinuxLauncher } from "../scripts/nw-runtime-natives.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const CHECK_PATTERN = /Check failed: base_url_value->IsString()/;
const STARTUP_MS = 8000;

function findNwBinary() {
	const nwRoot = path.join(root, "node_modules", "nw");
	if (!fs.existsSync(nwRoot)) {
		return null;
	}
	const binaryName = process.platform === "win32" ? "nw.exe" : "nw";
	for (const name of fs.readdirSync(nwRoot)) {
		if (!name.startsWith("nwjs-")) {
			continue;
		}
		const unpacked = path.join(nwRoot, name, binaryName);
		if (fs.existsSync(unpacked)) {
			return unpacked;
		}
		const mac = path.join(nwRoot, name, "nwjs.app", "Contents", "MacOS", "nwjs");
		if (fs.existsSync(mac)) {
			return mac;
		}
	}
	return null;
}

function collect(child) {
	let text = "";
	const append = chunk => {
		text += String(chunk);
	};
	child.stdout.on("data", append);
	child.stderr.on("data", append);
	return {
		get text() {
			return text;
		},
	};
}

function isCrashExit(code, signal) {
	return signal === "SIGSEGV" || signal === "SIGABRT" || code === 139 || code === 134;
}

// A fresh directory per run isolates the launch without deleting an existing one, which
// some sandboxes refuse to do.
function createUserDataDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "sviber-nw-user-data-"));
}

function discardUserDataDir(directory) {
	try {
		fs.rmSync(directory, { recursive: true, force: true });
	} catch {
		// Best effort only: a leftover temporary directory must never fail the launch check.
	}
}

test("Linux launcher filters only known X11 and DevTools messages", { skip: process.platform !== "linux" }, async t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sviber linux-"));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const executable = path.join(directory, "sviber");
	fs.writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\ncat >&2\nexit 17\n', { mode: 0o755 });
	await installLinuxLauncher(directory);
	const prefix = "[2017954:2017954:1216/230841.587051:ERROR:ui/gfx/x/atom_cache.cc:236]";
	const files = `${prefix} Add application/vnd.portal.files to kAtomsToCache`;
	const other = `${prefix} Add application/other to kAtomsToCache`;
	const fatal = files.replace(":ERROR:", ":FATAL:");
	const devtools = '[2085363:2085363:1216/234351.381392:ERROR:CONSOLE:14] ' +
		'"parentId or nodeId could not be resolved to a node", source: devtools://devtools/bundled/core/sdk/sdk.js (14)';
	const appError = devtools.replace("devtools://devtools/bundled/core/sdk/sdk.js", "file:///sviber/js/app.js");
	const otherDevToolsError = devtools.replace("parentId or nodeId", "attribute");
	const retained = [other, fatal, appError, otherDevToolsError, "save failed"];
	const result = spawnSync(executable, ["a b.json", "--help"], {
		encoding: "utf8",
		input: [files, devtools, files.replace(".files", ".filetransfer"), ...retained].join("\n"),
	});
	assert.equal(result.status, 17);
	assert.equal(result.stdout, "a b.json\n--help\n");
	assert.equal(result.stderr, retained.join("\n"));
});

test("nw --headless . starts without the base_url CHECK", async t => {
	const binary = findNwBinary();
	assert.ok(binary);
	const userDataDir = createUserDataDir();
	let child;
	try {
		child = spawn(
			binary,
			[
				root,
				"--user-data-dir=" + userDataDir,
				"--" + "ozone-platform=" + "headless",
			],
			{ cwd: root },
		);
	} catch (error) {
		discardUserDataDir(userDataDir);
		t.skip(`NW.js launch environment unavailable (${error.code || error.message})`);
		return;
	}
	const output = collect(child);
	const result = await new Promise(resolve => {
		const timer = setTimeout(() => resolve({ timedOut: true }), STARTUP_MS);
		child.on("error", error => {
			clearTimeout(timer);
			resolve({ error });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal });
		});
	});
	if (result.error) {
		discardUserDataDir(userDataDir);
		t.skip(`NW.js launch environment unavailable (${result.error.code || result.error.message})`);
		return;
	}
	assert.doesNotMatch(output.text, CHECK_PATTERN);
	assert.equal(result.timedOut, true);
	if (!result.timedOut) {
		assert.equal(isCrashExit(result.code, result.signal), false, output.text);
	}
	if (child.pid && result.timedOut) {
		child.kill();
		await new Promise(resolve => child.once("close", resolve));
	}
	discardUserDataDir(userDataDir);
});
