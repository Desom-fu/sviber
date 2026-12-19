// Out-of-process render worker (v0.16.10): sunniesnow-record runs here in a standalone
// Node runtime instead of inside NW.js. Its native dependencies (canvas, gl) hard-crash
// the NW.js process — NW 0.114 embeds a different Node ABI and its realm lacks
// SharedArrayBuffer, which jsdom also needs — so the whole render chain is isolated here.
//
// Protocol: argv[2] is the path to a JSON request file:
//   { kind: "video" | "cover", options: {...}, levelFile: "<path to the level archive>", emoji: [...] }
// Stdout carries one JSON object per line:
//   {"progress": {...}}                — raw sunniesnow-record progress event
//   {"log": "..."}                     — game log line (warnings, errors, loader text)
//   {"done": true}                     — rendering finished, output written
//   {"error": "...", "details": "..."} — fatal error; the process then exits non-zero
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	applyVideoEncoderDefaults,
	installAtomicVideoOutput,
	installRecordEncoderGuards,
} from "./render-encoder.js";
import {
	bundledFfmpegCandidate,
	defaultAvatarCandidate,
	installRecordFetchFallback,
	installRecordFontAliases,
	installRecordTextOutlines,
	prepareAvatarOptions,
	resolveFfmpegForRecord,
	sviberAppRoot,
} from "./render-runtime.js";

const request = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const send = payload => process.stdout.write(`${JSON.stringify(payload)}\n`);

// Give sunniesnow-record a stable font/assets directory (it defaults to os.tmpdir())
// so fonts downloaded for one render are reused by the next one.
request.options.assetsDir ||= path.join(os.tmpdir(), "sviber-render-fonts");

// Windows font fix (v0.16.14): with the default pango-win32 backend, node-canvas's
// registerFont() is a silent no-op for font resolution, so every game font fell back
// to Sans in rendered videos. Forcing the fontconfig backend with a generated config
// that also scans the assets directory makes the bundled/downloaded fonts resolvable
// by their internal family names — which is exactly what the game requests.
// v0.16.16: the env vars themselves MUST be set by the parent process at spawn time
// (see runRenderWorker in app-render.js): fontconfig/glib read the environment through
// the CRT getenv snapshot taken at process creation, so assignments to process.env
// inside this worker are invisible to it. We only prepare the config file here, before
// sunniesnow-record (and therefore canvas/fontconfig) is imported.
if (process.platform === "win32") {
	try {
		fs.mkdirSync(request.options.assetsDir, { recursive: true });
		const fontDirectory = request.options.assetsDir.replace(/\\/g, "/")
			.replace(/&/g, "&amp;").replace(/</g, "&lt;");
		const confPath = path.join(os.tmpdir(), "sviber-fontconfig.conf");
		fs.writeFileSync(confPath, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
	<dir>WINDOWSFONTDIR</dir>
	<dir>WINDOWSUSERFONTDIR</dir>
	<dir prefix="xdg">fonts</dir>
	<dir>${fontDirectory}</dir>
	<cachedir>LOCAL_APPDATA_FONTCONFIG_CACHE</cachedir>
	<cachedir prefix="xdg">fontconfig</cachedir>
	<match target="pattern">
		<test name="family" compare="eq"><string>YujiBoku</string></test>
		<edit name="family" mode="prepend" binding="strong"><string>Yuji Boku</string></edit>
	</match>
</fontconfig>
`);
	} catch (error) {
		send({ log: `Font config setup failed: ${error.message}` });
	}
}
// Ring of the most recent game log lines, attached to error reports for debugging.
const recentLogs = [];
const rememberLog = message => {
	recentLogs.push(message);
	if (recentLogs.length > 40) {
		recentLogs.shift();
	}
};

const { default: SunniesnowRecord } = await import("sunniesnow-record");
const Sunniesnow = SunniesnowRecord;

// The game reports failures through console.error (Sunniesnow.Logs) and then terminates,
// which would otherwise leave this worker hanging silently. Tee every console line into
// the JSON protocol and turn termination into an explicit error event.
for (const level of ["error", "warn", "info", "log"]) {
	const original = console[level].bind(console);
	console[level] = (...args) => {
		const message = args.map(item => String(item?.stack ?? item?.message ?? item)).join(" ");
		rememberLog(message);
		send({ log: message });
	};
}
const terminate = Sunniesnow.Game.prototype.terminate;
Sunniesnow.Game.prototype.terminate = function (...args) {
	// Flush the error line before exiting: writes to a pipe are asynchronous, so
	// process.exit() immediately after send() could drop the report.
	// The first loader failure is the cause; later "document is not defined" and
	// chart forEach errors are what the game does after Settings already aborted.
	const cause = recentLogs.find(entry =>
		/Failed to load|Failed to fetch|fetch failed|Local file not found/i.test(entry),
	);
	const summary = cause ? cause.split(/\r?\n/)[0].slice(0, 400) : "";
	let error = "Rendering aborted: the game terminated (see log for the reason).";
	if (summary) {
		error = `Rendering aborted: ${summary}`;
	}
	finishWorker({
		error,
		details: recentLogs.join("\n"),
	}, 1);
};

// Give the parent time to taskkill /t (Windows) or signal the process group (POSIX)
// while this PID is still the tree root. Immediate process.exit() orphans FFmpeg
// and the PIXI/GL process after a cover render, which is what then OOMs video.
let workerFinished = false;

function finishWorker(payload, code) {
	if (workerFinished) {
		return;
	}
	workerFinished = true;
	process.stdout.write(`${JSON.stringify(payload)}\n`, () => scheduleWorkerExit(code));
}

function scheduleWorkerExit(code) {
	setTimeout(() => {
		if (process.platform === "win32") {
			spawn("taskkill.exe", ["/pid", String(process.pid), "/t", "/f"], {
				detached: true,
				stdio: "ignore",
				windowsHide: true,
			}).unref();
		}
		process.exit(code);
	}, 3000);
}

await runRequest();

async function runRequest() {
	try {
		await runRequestedRender();
		// v0.16.16: the PIXI ticker keeps the event loop alive after Record/CoverGen
		// finish. Report done and let the parent tree-kill this process (with a delayed
		// self-exit fallback) so FFmpeg grandchildren are not orphaned.
		finishWorker({ done: true }, 0);
	} catch (error) {
		finishWorker({
			error: String(error?.message ?? error),
			details: error?.stack ? String(error.stack) : "",
			stderr: typeof error?.stderr === "string" ? error.stderr : undefined,
			stdout: Array.isArray(error?.stdout) ? error.stdout : undefined,
		}, 1);
	}
}

async function runRequestedRender() {
	// A Windows avatar path is a legal URL to the game (protocol "e:"), and the default
	// avatar is downloaded from the community server. Both make Settings abort before
	// the chart exists. Resolve them to local files, and point video at the bundled
	// FFmpeg executable instead of the bare name "ffmpeg".
	installRecordFetchFallback(Sunniesnow.Utils, fs.promises);
	installRecordFontAliases(Sunniesnow.Assets, request.options.assetsDir);
	installRecordTextOutlines(Sunniesnow, request.kind);
	const exists = target => {
		try {
			return Boolean(target) && fs.existsSync(target);
		} catch {
			return false;
		}
	};
	const appRoot = sviberAppRoot();
	request.options = prepareAvatarOptions(request.options, {
		defaultAvatar: defaultAvatarCandidate(appRoot),
		exists,
	});
	if (request.kind === "video") {
		request.options.ffmpeg = resolveFfmpegForRecord(request.options.ffmpeg, {
			bundled: bundledFfmpegCandidate(appRoot),
			exists,
		});
	}
	// Video rendering hard-requires headless WebGL (Record.screenshot reads frames via
	// gl.readPixels), but machines without usable OpenGL — VMs, remote-desktop sessions,
	// missing GPU drivers — silently fall back to the Canvas renderer and then crash
	// deep inside PIXI or the recorder (the SpinUp "getUniformLocation of null" and
	// "gl.readPixels of undefined" failures seen in the wild). Probe the GL context up
	// front and turn that into a clear report instead. Cover generation tolerates the
	// Canvas fallback, so it is not probed.
	if (request.kind === "video") {
		let glContext = null;
		try {
			glContext = (await import("gl")).default?.(16, 16, {preserveDrawingBuffer: true}) ?? null;
		} catch {}
		if (!glContext) {
			throw new Error(
				"此电脑的 OpenGL 环境不可用，无法渲染视频。视频渲染需要 OpenGL 2.1+"
				+ "（虚拟机、远程桌面会话或缺少显卡驱动时会出现；请更新显卡驱动或在有 GPU 的环境运行）。"
				+ "OpenGL is unavailable on this machine, so video rendering cannot run.",
			);
		}
	}
	const runner = request.kind === "video" ? SunniesnowRecord.Record : SunniesnowRecord.CoverGen;
	// Record and CoverGen convert string option values through toBlob, which reads file
	// paths from disk — so the level archive is handed over as a plain path.
	const { backgroundFill, ...options } = request.options;
	options.levelFileUpload = request.levelFile;
	if (backgroundFill) {
		const { installRenderBackground } = await import("./render-background.js");
		installRenderBackground(Sunniesnow, {
			kind: request.kind,
			hasImage: options.background !== "none",
			fill: backgroundFill,
		});
	}
	if (request.kind === "video") {
		applyVideoEncoderDefaults(options, os.cpus().length);
		installRecordEncoderGuards(SunniesnowRecord.Record);
		// Keep the user's existing file at the output path intact until the muxed video is
		// complete: an interrupted render must not truncate it (see render-encoder.js).
		installAtomicVideoOutput(SunniesnowRecord.Record, fs, { pid: process.pid });
	}
	// CoverGen.run takes no progress callback; only the video renderer reports progress.
	const { runWithRecordText } = await import("./render-emoji-worker.js");
	const progress = request.kind === "video" ? value => send({ progress: value }) : undefined;
	const text = { kind: request.kind, emoji: request.emoji, assetsDir: options.assetsDir };
	await runWithRecordText(Sunniesnow, text, () => runner.run(options, progress));
}
