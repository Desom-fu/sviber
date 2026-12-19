import assert from "node:assert/strict";
import test from "node:test";

import {
	abortRenderSessions,
	bindRenderProcessGuard,
	buildRenderRecordOptions,
	connectRenderSessionAbort,
	parseRenderWorkerEvent,
	renderErrorDetails,
	renderProgressState,
	withRender,
} from "../js/app/app-render.js";
import { clampCoverThemeContained } from "../js/app/app-render-cover-widget.js";
import { RENDER_DEFAULTS_KEY } from "../js/core/render-defaults.js";

function makeRenderApp({ music = "song.mp3", nw = true } = {}) {
	const shellStub = {
		Shell: { openItem: () => true, showItemInFolder: () => true },
		App: { startDir: "/app" },
	};
	globalThis.nw = nw ? shellStub : undefined;
	const RenderApp = withRender(
		class {
			constructor() {
				this.files = {
					bundledFfmpegPath: () => "/app/bin/ffmpeg.exe",
					bundledFontsDir: () => "/app/assets/fonts",
					showItemInFileExplorer: () => true,
					createLevelArchive: async () => new Blob(["level"]),
					backgroundUrl: "blob:background",
				};
				this.model = {
					metadata: { title: "My Chart", charter: "The Charter" },
					music,
					image: "bg.png",
				};
				this.editingProject = false;
				this.activeDifficultyId = "difficulty-0";
			}
		},
	);
	return new RenderApp();
}

test("render commands are grayed out outside NW.js and without music", () => {
	const app = makeRenderApp({ nw: false });
	assert.equal(app.canRenderVideo(), false);
	assert.equal(app.canRenderCover(), false);
	const withMusic = makeRenderApp();
	assert.equal(withMusic.canRenderVideo(), true);
	assert.equal(withMusic.canRenderCover(), true);
	const withoutMusic = makeRenderApp({ music: null });
	assert.equal(withoutMusic.canRenderVideo(), false, "video needs the currently loaded music");
	assert.equal(withoutMusic.canRenderCover(), true);
	globalThis.nw = undefined;
});

test("render dialogs restore the cover crop and keep video and cover paths separate", async t => {
	const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	const nw = globalThis.nw;
	t.after(() => {
		if (storage) {
			Object.defineProperty(globalThis, "localStorage", storage);
		} else {
			delete globalThis.localStorage;
		}
		globalThis.nw = nw;
	});
	const video = { output: "D:/videos/previous.webm" };
	let cover = {};
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: { getItem: key => key === RENDER_DEFAULTS_KEY ? JSON.stringify({ video, cover }) : null },
	});
	const app = makeRenderApp();
	app.files.projectPath = "D:/charts/song";
	app.files.chartFilename = "Hard.json";
	let output, crop;
	app.dialogs = {
		form: async ({ values }) => {
			output = values.output;
			crop = values.coverTheme;
			return null;
		},
	};

	await app.showRenderCoverDialog();
	assert.equal(output, "D:/charts/song/Hard.png");
	cover = { output: "D:/charts/song/Hard.mkv" };
	await app.showRenderCoverDialog();
	assert.equal(output, "D:/charts/song/Hard.png");
	cover = { output: "D:/covers/previous.PNG", coverTheme: { x: 0.25, y: -0.5, width: 0.75, contained: true } };
	await app.showRenderCoverDialog();
	assert.equal(output, cover.output);
	assert.deepEqual(crop, cover.coverTheme);
	await app.showRenderVideoDialog();
	assert.equal(output, video.output);
});

test("video options map dialog values onto sunniesnow-record settings", () => {
	const options = buildRenderRecordOptions(
		"video",
		"C:/out/video.mkv",
		{
			nickname: "",
			avatar: "gravatar",
			avatarOnline: "default.svg",
			avatarUpload: "",
			avatarGravatar: "me@example.com",
			useBundledFfmpeg: true,
			speed: "2",
			width: "1280",
			height: "720",
			fps: "30",
			resultsDuration: "2",
			waitForMusic: true,
		},
		"/app/bin/ffmpeg.exe",
		"/app/assets/fonts",
		null,
	);
	assert.equal(options.output, "C:/out/video.mkv");
	assert.equal(options.speed, 2, "the video speed defaults to 2 regardless of editor preferences");
	assert.equal(options.fps, 30);
	assert.equal(options.width, 1280);
	assert.equal(options.height, 720);
	assert.equal(options.resultsDuration, 2);
	assert.equal(options.waitForMusic, true);
	assert.equal(options.ffmpeg, "/app/bin/ffmpeg.exe", "the bundled FFmpeg is used when available");
	assert.equal(options.assetsDir, "/app/assets/fonts", "bundled fonts are reused instead of downloaded");
	assert.equal(options.avatar, "gravatar");
	assert.equal(options.avatarGravatar, "me@example.com");
	assert.equal(options.avatarOnline, undefined, "unused avatar sources are dropped");
	assert.match(
		options.ffmpegOutputOptions,
		/-pix_fmt yuv420p/,
		"RGBA must not be encoded as yuv444p High 4:4:4, which OOMs x264",
	);
	assert.match(options.ffmpegOutputOptions, /-threads \d+/);
});

test("cover options carry the theme area and drop FFmpeg settings", () => {
	const theme = { x: -0.25, y: 0.5, width: 1.5 };
	const options = buildRenderRecordOptions(
		"cover",
		"C:/out/cover.png",
		{
			nickname: "Poet",
			avatar: "upload",
			avatarUpload: "me.png",
			useBundledFfmpeg: true,
			width: "1920",
			height: "1080",
		},
		null,
		"/app/assets/fonts",
		theme,
	);
	assert.deepEqual(
		[options.coverThemeImageX, options.coverThemeImageY, options.coverThemeImageWidth],
		[-0.25, 0.5, 1.5],
	);
	assert.equal(options.ffmpeg, undefined, "covers never need FFmpeg");
	assert.equal(options.ffmpegOutputOptions, undefined, "covers do not spawn a video encoder");
	assert.equal(options.nickname, "Poet");
});

test("weavatar maps like gravatar: the email only passes through for its own kind", () => {
	const options = buildRenderRecordOptions(
		"video",
		"C:/out/video.mkv",
		{
			avatar: "weavatar",
			avatarWeavatar: "me@example.com",
			avatarGravatar: "other@example.com",
			width: "1920",
			height: "1080",
		},
		null,
		null,
		null,
	);
	assert.equal(options.avatar, "weavatar");
	assert.equal(options.avatarWeavatar, "me@example.com");
	assert.equal(options.avatarGravatar, undefined, "the unselected online source is dropped");
	const other = buildRenderRecordOptions(
		"cover",
		"C:/out/cover.png",
		{ avatar: "gravatar", avatarWeavatar: "me@example.com", width: "1920", height: "1080" },
		null,
		null,
		null,
	);
	assert.equal(other.avatarWeavatar, undefined, "the unselected online source is dropped");
});

test("contained diamonds are clamped fully inside the canvas; free diamonds are not", () => {
	// A 16:9 canvas caps the diamond width at 2 * 270 / 480 = 1.125.
	const contained = clampCoverThemeContained({ x: 0.8, y: -0.9, width: 2 }, 480, 270);
	assert.equal(contained.width, 1.125, "the zoom caps so the diamond can fit vertically");
	assert.ok(contained.x <= 2 - contained.width && contained.x >= contained.width - 2);
	const diamond = { centerX: 240 + contained.x * 480 * 0.25, centerY: 135 + contained.y * 270 * 0.25 };
	const radius = (0.5 * contained.width * 480) / 2;
	assert.ok(diamond.centerX - radius >= 0, "the diamond stays inside the left edge");
	assert.ok(diamond.centerX + radius <= 480, "the diamond stays inside the right edge");
	assert.ok(diamond.centerY - radius >= 0, "the diamond stays inside the top edge");
	assert.ok(diamond.centerY + radius <= 270, "the diamond stays inside the bottom edge");
	// A centered diamond that already fits is left alone.
	const centered = clampCoverThemeContained({ x: 0, y: 0, width: 1 }, 480, 270);
	assert.deepEqual([centered.x, centered.y, centered.width], [0, 0, 1]);
});

test("without bundled FFmpeg the renderer falls back to PATH", () => {
	const options = buildRenderRecordOptions(
		"video",
		"out.mkv",
		{ avatar: "online", useBundledFfmpeg: true, waitForMusic: true },
		null,
		null,
		null,
	);
	assert.equal(options.ffmpeg, "ffmpeg");
	assert.equal(options.assetsDir, undefined);
});

test("render progress states map to a ratio and a status text", () => {
	const loading = renderProgressState({ status: "loading", modulesCount: 2, totalModules: 4 });
	assert.ok(loading.ratio > 0 && loading.ratio <= 0.1);
	const rendering = renderProgressState({ status: "renderingGame", framesCount: 120, currentTime: 2, endTime: 10 });
	assert.equal(rendering.ratio > 0.1, true);
	const combining = renderProgressState({ status: "done" });
	assert.equal(combining.ratio, 1);
});

test("renderErrorDetails keeps the message, stderr, and stack for copying", () => {
	// A plain error renders as its message (the stack is omitted when it only repeats it).
	const plain = renderErrorDetails(new Error("boom"));
	assert.match(plain, /boom/);
	// FFmpeg stderr sections are appended when attached to the error.
	const detailed = renderErrorDetails(
		Object.assign(new Error("ffmpeg exited"), {
			stderr: ["line one", "line two"],
		}),
	);
	assert.match(detailed, /--- FFmpeg stderr ---/);
	assert.match(detailed, /line one\nline two/);
	// A stack that carries the message replaces the bare message so frames stay visible.
	const withStack = renderErrorDetails({ message: "only", stack: "Error: only\n    at run" });
	assert.equal(withStack, "Error: only\n    at run");
	// A stack that does not contain the message is appended after it.
	const split = renderErrorDetails({ message: "reason", stack: "at somewhere" });
	assert.match(split, /reason[\s\S]+at somewhere/);
	// Nothing to show renders as an empty string.
	assert.equal(renderErrorDetails(null), "");
});

test("render worker protocol lines parse into events", () => {
	// Progress events pass through untouched for the dialog state mapping.
	assert.deepEqual(
		parseRenderWorkerEvent('{"progress":{"status":"renderingGame","currentTime":1,"endTime":2}}'),
		{ progress: { status: "renderingGame", currentTime: 1, endTime: 2 } },
	);
	// Done and error events are recognized as-is.
	assert.deepEqual(parseRenderWorkerEvent('{"done":true}'), { done: true });
	const failure = parseRenderWorkerEvent(
		'{"error":"ffmpeg failed","details":"Error: ffmpeg failed\\n    at run","stderr":"x"}',
	);
	assert.equal(failure.error, "ffmpeg failed");
	assert.match(failure.details, /at run/);
	// Blank and non-JSON lines are ignored instead of crashing the listener.
	assert.equal(parseRenderWorkerEvent(""), null);
	assert.equal(parseRenderWorkerEvent("   "), null);
	assert.equal(parseRenderWorkerEvent("not json"), null);
});

test("stop before the worker starts is honored when abort is connected", () => {
	const session = { canceled: true, abort: null };
	let killed = 0;
	connectRenderSessionAbort(session, () => {
		killed += 1;
	});
	assert.equal(killed, 1);
});

test("stop after the worker is connected kills immediately", () => {
	const session = { canceled: false, abort: null };
	let killed = 0;
	connectRenderSessionAbort(session, () => {
		killed += 1;
	});
	session.abort();
	assert.equal(session.canceled, true);
	assert.equal(killed, 1);
});

test("abortRenderSessions stops every live video and cover job", () => {
	const sessions = new Map([
		["video", { canceled: false, abort() { this.killed = true; } }],
		["cover", { canceled: false, abort() { this.killed = true; } }],
	]);
	abortRenderSessions(sessions);
	assert.equal(sessions.get("video").canceled, true);
	assert.equal(sessions.get("video").killed, true);
	assert.equal(sessions.get("cover").killed, true);
});

test("bindRenderProcessGuard listens for pagehide and unload", () => {
	const types = [];
	bindRenderProcessGuard({
		addEventListener(type) {
			types.push(type);
		},
	});
	assert.deepEqual(types.sort(), ["pagehide", "unload"]);
});
