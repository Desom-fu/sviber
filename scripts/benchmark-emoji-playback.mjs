// Run with node scripts/benchmark-emoji-playback.mjs. Use the normal JSON importer and audio
// clock in a fresh browser, including the timeline and scroll view in the frame measurements.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserExecutable, startTemporaryServer } from "./verify-browser-host.mjs";
import { waitForEditor } from "./verify-browser-editor-probes.mjs";

function emojiChart() {
	function range(start, length) {
		const result = [];
		for (let code = start; result.length < length; code++) {
			const glyph = String.fromCodePoint(code);
			if (/\p{Emoji_Presentation}/u.test(glyph)) {
				result.push(glyph);
			}
		}
		return result;
	}
	const symbols = [
		...range(0x1f600, 64),
		...range(0x1f400, 64),
		...range(0x1f330, 48),
		...range(0x1f680, 8),
		"\u{1f44d}\u{1f3fd}", "\u{1f469}\u200d\u{1f4bb}", "\u{1f468}\u200d\u{1f680}", "\u2764\ufe0f",
		"\u{1f1ef}\u{1f1f5}", "7\ufe0f\u20e3", "\u{1f338}桜", "星\u{1f31f}",
	];
	const events = [0, 0.5, 13].map(time => ({ type: "tap", time, properties: { x: 0, y: 0 } }));
	// A third row starts beyond the opening ten-second timeline and enters during auto-follow.
	for (const [i, text] of range(0x1f900, 64).entries()) {
		const x = ((i % 16) - 7.5) * 13;
		const y = (Math.floor(i / 16) - 1.5) * 19;
		events.push({ type: "bgNote", time: 10.5, properties: { x, y, text, duration: 0.5 } });
	}
	for (let i = 0; i < symbols.length; i++) {
		const cell = i % 96;
		const time = i < 96 ? 2 : 5.5;
		const x = ((cell % 16) - 7.5) * 13;
		const y = (Math.floor(cell / 16) - 2.5) * 19;
		const text = symbols[i];
		events.push({ type: "bgNote", time, properties: { x, y, text, duration: 1 } });
		if (cell < 48) {
			const type = ["tap", "hold", "flick"][i % 3];
			const properties = { x, y, text };
			if (type === "hold") {
				properties.duration = 0.5;
			} else if (type === "flick") {
				properties.angle = Math.PI / 2;
			}
			events.push({ type, time: time + cell / 32, properties });
		}
	}
	for (let i = 0; i < 24; i++) {
		const text = symbols[i * 7];
		events.push({ type: "bigText", time: 1.5 + i / 4, properties: { text, duration: 0.25 } });
	}
	return { title: "Emoji playback", difficultyName: "Master", events };
}

async function loadChart(page) {
	const chart = emojiChart();
	await page.locator('.menu-root[data-menu-id="file"] .menu-root-button').click();
	const chooser = page.waitForEvent("filechooser");
	await page.locator('.menu-command[data-command="file.importFile"]').click();
	await (await chooser).setFiles({
		name: "emoji.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(chart)),
	});
	await page.locator('.dialog-button[data-dialog-action="ok"]').click();
	await page.waitForFunction(count => {
		const app = globalThis.sviber;
		return app.model.events.length === count && app.stage.renderIndex?.eventSource === app.model.events
			&& document.querySelector("#loading-screen").hidden;
	}, chart.events.length);
}

async function measure() {
	const app = globalThis.sviber;
	const phases = new Set();
	const backgrounds = new Set();
	const symbols = new Set();
	const samples = [];
	let peak = 0;
	const start = performance.now();
	let last = await new Promise(requestAnimationFrame);
	while (app.audio.playing && app.audio.currentTime < 11.5 && performance.now() - start < 16000) {
		const frame = await new Promise(requestAnimationFrame);
		samples.push(frame - last);
		last = frame;
		const visible = new Set();
		for (const { event, visibility } of app.stage.visibleEvents) {
			if (event.type === "bgNote") {
				visible.add(event.text);
				symbols.add(event.text);
			} else if (event.text && visibility.phase === "fadingOut") {
				phases.add(event.type);
			}
		}
		peak = Math.max(peak, visible.size);
		const pattern = app.renderIndex.displayedPattern(app.currentSeconds());
		if (pattern) {
			backgrounds.add(pattern.event.text);
		}
	}
	samples.sort((a, b) => a - b);
	return {
		frames: samples.length,
		p95Ms: Number(samples[Math.floor(samples.length * 0.95)]?.toFixed(2)),
		maxMs: Number(samples.at(-1)?.toFixed(2)),
		over25Ms: samples.filter(ms => ms > 25).length,
		peak,
		symbols: symbols.size,
		backgrounds: backgrounds.size,
		hitEffects: [...phases].sort(),
	};
}

const { server, baseUrl } = await startTemporaryServer("http://127.0.0.1:0/sviber/");
let browser;
try {
	browser = await chromium.launch({ executablePath: await browserExecutable(), headless: true });
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
	await waitForEditor(page);
	await loadChart(page);
	await page.locator('.tool-button[data-command="music.playPause"]').click();
	await page.waitForFunction(() => globalThis.sviber.audio.playing);
	const result = await page.evaluate(measure);
	console.log(result);
	assert.deepEqual(errors, []);
	assert.equal(result.peak, 96);
	assert.equal(result.symbols, 256);
	assert.equal(result.backgrounds, 24);
	assert.deepEqual(result.hitEffects, ["flick", "hold", "tap"]);
	assert.ok(result.p95Ms < 20, `Slow emoji playback: ${result.p95Ms} ms p95`);
	assert.ok(result.maxMs < 100, `Emoji playback stalled for ${result.maxMs} ms`);
} finally {
	await browser?.close();
	server.close();
}
