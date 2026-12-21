import assert from "node:assert/strict";
import test from "node:test";

import { createSunniesnowHitSamples, sunniesnowHitSample } from "../js/audio/player.js";
import { drawNoteText } from "../js/render/note-painting.js";
import { EmojiCache } from "../js/render/emoji-cache.js";
import { drawTimelineEventIcon } from "../js/render/timeline-helpers.js";
import {
	StageView,
	SUNNIESNOW_AUTOPLAY_GRADIENT,
	SUNNIESNOW_SKIN,
	circularArcDraftSpan,
	colorIntegerToCss,
	isSnappeeVisible,
	randomColor,
	sunniesnowDisplayedPattern,
	sunniesnowEventVisualState,
	sunniesnowNoteRadius,
	sunniesnowNoteTextColor,
	sunniesnowPlayfieldScale,
	sunniesnowPatternVisualState,
	sunniesnowRegularPolygonPoints,
	sunniesnowTapDoubleLinePairs,
} from "../js/render/stage.js";

function assertPoint(actual, expectedX, expectedY) {
	assert.ok(Math.abs(actual.x - expectedX) < 1e-12, `expected x=${expectedX}, got ${actual.x}`);
	assert.ok(Math.abs(actual.y - expectedY) < 1e-12, `expected y=${expectedY}, got ${actual.y}`);
}

test("deactivated snappees are hidden from the stage", () => {
	assert.equal(isSnappeeVisible({ active: true }), true);
	assert.equal(isSnappeeVisible({}), true);
	assert.equal(isSnappeeVisible({ active: false }), false);
});

test("Autoplay uses Sunniesnow Lyrica 5 colors and note speed changes approach timing", () => {
	assert.deepEqual(SUNNIESNOW_AUTOPLAY_GRADIENT, { top: "#f3eba2", bottom: "#d2fbfa" });
	const event = { type: "tap" };
	assert.equal(sunniesnowEventVisualState(event, 1, 1, 0.6, 2).phase, "active");
	assert.equal(sunniesnowEventVisualState(event, 1, 1, 0.6, 4).phase, "fadingIn");
});

test("perfect hit effects use valid Sunniesnow gold and orange CSS colors", () => {
	assert.equal(colorIntegerToCss(0xbfaa00), "#bfaa00");
	assert.equal(colorIntegerToCss(0xffff00), "#ffff00");
	assert.equal(colorIntegerToCss(0xff7f00), "#ff7f00");
	assert.equal(randomColor(0xbfaa00, 0xbfaa00), "#bfaa00");
});

test("selected notes keep a contrasting text color", () => {
	assert.equal(sunniesnowNoteTextColor({ type: "tap", selected: true }, { phase: "active" }), "#ffffff");
	assert.equal(sunniesnowNoteTextColor({ type: "tap", selected: true }, { phase: "fadingOut" }), "#ffff55");
	assert.notEqual(
		sunniesnowNoteTextColor({ type: "tap", selected: true }, { phase: "active" }),
		SUNNIESNOW_SKIN.selectionTint,
	);
});

function recordStageText(t) {
	const rasterized = [];
	const draws = [];
	const previousDocument = globalThis.document;
	t.after(() => {
		if (previousDocument === undefined) {
			delete globalThis.document;
		} else {
			globalThis.document = previousDocument;
		}
	});
	globalThis.document = {
		createElement() {
			const bitmap = { getContext: () => glyph };
			const glyph = {
				translate() {},
				save() {},
				restore() {},
				scale() {},
				measureText(text) {
					const size = parseFloat(this.font);
					return {
						width: Array.from(text).length * size,
						actualBoundingBoxAscent: size * 0.9,
						actualBoundingBoxDescent: size * 0.2,
					};
				},
				strokeText: text => (bitmap.outline = text),
				fillText(text) {
					bitmap.text = text;
					bitmap.color = this.fillStyle;
					bitmap.font = this.font;
					bitmap.baseline = this.textBaseline;
					rasterized.push(text);
				},
			};
			return bitmap;
		},
	};
	const stack = [];
	const context = {
		globalAlpha: 1,
		x: 1,
		y: 1,
		save() {
			stack.push({ globalAlpha: this.globalAlpha, x: this.x, y: this.y });
		},
		restore() {
			Object.assign(this, stack.pop());
		},
		translate() {},
		scale(x, y) {
			this.x *= x;
			this.y *= y;
		},
		drawImage(bitmap, ...rect) {
			draws.push({ bitmap, rect, alpha: this.globalAlpha, x: this.x, y: this.y });
		},
	};
	return { context, draws, rasterized };
}

test("bg emoji reuse one raster across fades without mixing glyphs, zoom levels or selection outlines", t => {
	const { context, draws, rasterized } = recordStageText(t);
	const flower = "\u{1F338}";
	const event = { type: "bgNote", text: flower };
	drawNoteText(context, event, 24, { phase: "active" }, false);
	context.globalAlpha = 0.35;
	drawNoteText(context, { ...event }, 24, { phase: "fadingOut", progress: 0.65 }, false);
	drawNoteText(context, event, 24, { phase: "active" }, true);
	drawNoteText(context, event, 48, { phase: "active" }, false);
	drawNoteText(context, { ...event, text: flower + "A" }, 24, { phase: "active" }, false);
	assert.deepEqual(rasterized, [flower, flower, flower, flower + "A"]);
	assert.equal(draws[1].bitmap, draws[0].bitmap);
	assert.equal(draws[1].alpha, 0.35);
	assert.equal(draws[0].bitmap.outline, undefined);
	assert.equal(draws[2].bitmap.outline, flower);
	assert.ok(draws[3].bitmap.width > draws[0].bitmap.width);
	assert.deepEqual(draws[3].rect, [-48, -48, 96, 96]);
	assert.equal(draws[4].bitmap.text, flower + "A");
});

test("emoji hit text reuses the raster while changing stretch, alpha and lyric color", t => {
	const { context, draws, rasterized } = recordStageText(t);
	for (const type of ["tap", "hold", "flick"]) {
		const event = { type, text: `\u{1F338}${type}` };
		drawNoteText(context, event, 32, { phase: "active" }, false);
		drawNoteText(context, event, 32, { phase: "fadingOut", progress: 0.25 }, false);
		drawNoteText(context, event, 32, { phase: "fadingOut", progress: 0.75 }, false);
		const [active, early, late] = draws.slice(-3);
		assert.equal(active.bitmap.color, "#ffffff");
		assert.equal(early.bitmap.color, "#ffff55");
		assert.equal(late.bitmap, early.bitmap);
		assert.deepEqual([early.x, early.y, early.alpha], [2, 1.5, 1]);
		assert.deepEqual([late.x, late.alpha], [2.25, 0.5]);
		assert.equal(context.globalAlpha, 1);
	}
	assert.equal(rasterized.length, 6);
});

test("big text uses the fitted font's alphabetic baseline, including the cached line of a multiline lyric", t => {
	const { context, draws } = recordStageText(t);
	const stage = Object.create(StageView.prototype);
	const lines = [];
	context.fillText = function (text, x, y) {
		lines.push({ text, x, y, baseline: this.textBaseline, size: parseFloat(this.font) });
	};
	const mapping = { scale: 4, toScreen: () => ({ x: 0, y: 0 }) };
	stage._drawPattern(context, { type: "bigText", text: "字" }, mapping);
	stage._drawPattern(context, { type: "bigText", text: "文字对齐" }, mapping);
	stage._drawPattern(context, { type: "bigText", text: "文字对齐\r\n\u{1F338}" }, mapping);
	assert.deepEqual(lines, [
		{ text: "字", x: 0, y: 175, baseline: "alphabetic", size: 500 },
		{ text: "文字对齐", x: 0, y: 87.5, baseline: "alphabetic", size: 250 },
		{ text: "文字对齐", x: 0, y: -50, baseline: "alphabetic", size: 250 },
	]);
	const { bitmap, rect } = draws[0];
	assert.equal(bitmap.baseline, "alphabetic");
	assert.equal(rect[1] + rect[3] / 2, 225);
	assert.equal(parseFloat(bitmap.font), 250);
	assert.ok(rect[2] >= 1000, "the sprite must fit the full line, not just two scaled glyphs");
});

test("big emoji keep their own font and selection tint while scaling and fading a cached image", t => {
	const { context, draws, rasterized } = recordStageText(t);
	const stage = Object.create(StageView.prototype);
	const event = { type: "bigText", text: "\u{1F338}桜" };
	const mapping = { scale: 3, toScreen: () => ({ x: 250, y: 150 }) };
	function draw(phase, progress) {
		stage.renderIndex = { displayedPattern: () => ({ event, visual: { phase, progress } }) };
		stage._drawBackgroundPatterns(context, {}, mapping, 0);
	}
	draw("fadingIn", 0.25);
	draw("fadingIn", 0.75);
	draw("fadingOut", 0.75);
	assert.equal(rasterized.length, 1);
	assert.match(draws[0].bitmap.font, /Sviber Big Text/);
	assert.deepEqual(draws.map(d => [d.x, d.alpha]), [[0.25, 0.25], [0.75, 0.75], [1, 0.25]]);
	event.selected = true;
	draw("holding", 1);
	assert.equal(draws[3].bitmap.color, SUNNIESNOW_SKIN.selectionTint);
	event.locked = true;
	draw("holding", 1);
	assert.equal(draws[4].bitmap.color, SUNNIESNOW_SKIN.selectionLockedTint);
});

test("opening a chart prepares the first emoji at each stage size before the first playback frame", t => {
	const { context, draws, rasterized } = recordStageText(t);
	const stage = Object.create(StageView.prototype);
	stage.surface = { width: 1000, height: 600 };
	const text = "\u{1F680}";
	const pattern = { type: "bigText", text };
	const note = { type: "tap", text };
	const bg = { type: "bgNote", text };
	const renderIndex = {
		project: {},
		patternRecords: [{ event: pattern }],
		scrollRecords: [{ event: { ...note, text: "歌" } }, { event: note }, { event: bg }],
	};
	stage.setState({ renderIndex }, { render: false });
	assert.deepEqual(rasterized, [text, text, text]);
	const mapping = stage._mapping(stage.surface.width, stage.surface.height);
	stage._drawPattern(context, pattern, mapping);
	for (const event of [note, bg]) {
		drawNoteText(context, event, sunniesnowNoteRadius(event.type) * mapping.scale, { phase: "active" }, false);
	}
	assert.equal(rasterized.length, 3);
	assert.deepEqual(draws.map(draw => draw.bitmap.text), [text, text, text]);
});

test("dense distinct emoji on sustained notes remain resident across frames", t => {
	const { context, draws, rasterized } = recordStageText(t);
	const events = Array.from({ length: 96 }, (_, index) => ({
		type: "bgNote",
		text: String.fromCodePoint(index < 64 ? 0x1f600 + index : 0x1f400 + index - 64),
	}));
	for (const phase of ["fadingIn", "holding", "fadingOut"]) {
		for (const event of events) {
			drawNoteText(context, event, 40, { phase, progress: 0.25 }, false);
		}
		assert.deepEqual(draws.slice(-96).map(draw => draw.bitmap.text), events.map(event => event.text));
	}
	assert.deepEqual(rasterized, events.map(event => event.text));
});

test("lookahead protects visible glyphs, discards cold bitmaps and respects the byte budget", () => {
	const cache = new EmojiCache(4 * (16 ** 2 + 2 * 8 ** 2));
	const closed = [];
	function add(key, side) {
		const request = { key, side, pixels: side / 2, systemEmoji: key !== "lyric" };
		cache.put(request, { width: side, height: side, close: () => closed.push(key) });
		return request;
	}
	const visible = add("visible", 16);
	add("loop", 8);
	add("old", 8);
	cache.get("loop");
	cache.plan([visible, { key: "next", side: 8 }, { key: "later", side: 16 }]);
	assert.deepEqual([...cache.window.keys()], ["visible", "next"]);
	add("next", 8);
	assert.deepEqual(closed, ["old"]);
	add("lyric", 8);
	assert.deepEqual(closed, ["old", "loop"]);
	assert.equal(cache.bytes, cache.byteLimit);
	cache.invalidateFonts();
	assert.deepEqual(closed, ["old", "loop", "lyric"]);
	assert.equal(cache.bytes, 4 * (16 ** 2 + 8 ** 2));
});

test("timeline and scroll icons share complete emoji clusters without truncating the skin tone", t => {
	const { context, draws, rasterized } = recordStageText(t);
	context.beginPath = context.moveTo = context.lineTo = context.closePath = context.fill = () => {};
	const text = "\u{1F44D}\u{1F3FD}";
	const event = { type: "bgNote", text };
	drawTimelineEventIcon(context, event, 10, 20, "#fff");
	drawTimelineEventIcon(context, event, 30, 40, "#aaa");
	assert.deepEqual(rasterized, [text]);
	assert.equal(draws[0].bitmap, draws[1].bitmap);
	assert.equal(draws[1].rect[0] - draws[0].rect[0], 20);
});

test("a seek discards a late worker result instead of replacing the displayed emoji", async t => {
	const { prefetchEmoji } = await import("../js/render/emoji-raster.js?seek-test");
	let worker;
	const originals = { Worker: globalThis.Worker, OffscreenCanvas: globalThis.OffscreenCanvas };
	t.after(() => {
		for (const [name, original] of Object.entries(originals)) {
			if (original === undefined) {
				delete globalThis[name];
			} else {
				globalThis[name] = original;
			}
		}
	});
	globalThis.OffscreenCanvas = class {};
	globalThis.Worker = class {
		constructor() {
			worker = this;
		}

		postMessage(request) {
			this.sent = request.key;
		}
	};
	const cache = new EmojiCache(1024);
	function seek(key) {
		const request = { key, pixels: 8, side: 16, systemEmoji: true };
		cache.plan([request]);
		prefetchEmoji([{ cache, request }]);
	}
	seek("a");
	seek("b");
	seek("c");
	let closed = false;
	worker.onmessage({ data: { close: () => (closed = true) } });
	assert.equal(closed, true);
	assert.equal(worker.sent, "c");
	const visible = { width: 16, height: 16 };
	cache.put(cache.window.get("c"), visible);
	worker.onmessage({ data: { close() {} } });
	assert.equal(cache.get("c").bitmap, visible);
	assert.equal(cache.bytes, 1024);
});

test("idle fallback renders the latest window even without a worker", async t => {
	const { prefetchEmoji } = await import("../js/render/emoji-raster.js?idle-test");
	const { rasterized } = recordStageText(t);
	const cache = new EmojiCache(4096);
	const jobs = [];
	const oldIdle = globalThis.requestIdleCallback;
	globalThis.requestIdleCallback = callback => jobs.push(callback);
	t.after(() => {
		if (oldIdle === undefined) {
			delete globalThis.requestIdleCallback;
		} else {
			globalThis.requestIdleCallback = oldIdle;
		}
	});
	for (const text of ["a", "b"]) {
		const request = {
			text, key: text, pixels: 12, side: 24, family: "sans-serif", width: 1.5, systemEmoji: true,
		};
		cache.plan([request]);
		prefetchEmoji([{ cache, request }]);
	}
	while (jobs.length) {
		jobs.shift()();
	}
	assert.deepEqual(rasterized, ["b"]);
	assert.equal(cache.get("b").bitmap.text, "b");
});

test("pausing cancels only future hit effects while active effects finish", () => {
	const now = performance.now();
	const target = {
		particles: [{ started: now - 20 }, { started: now + 1000 }],
		rendered: false,
		particleAnimationFrame: 0,
		render() {
			this.rendered = true;
		},
	};
	StageView.prototype.cancelScheduledHits.call(target);
	assert.equal(target.particles.length, 1);
	assert.ok(target.particles[0].started <= now);
	assert.equal(target.rendered, true);
});

test("music stop clears in-flight hit effects immediately", () => {
	const now = performance.now();
	const target = {
		particles: [{ started: now - 20 }, { started: now + 1000 }],
		rendered: false,
		particleAnimationFrame: 0,
		render() {
			this.rendered = true;
		},
	};
	StageView.prototype.clearHitEffects.call(target);
	assert.equal(target.particles.length, 0);
	assert.equal(target.rendered, true);
});

test("circular-arc drafting stays continuous through pi and wraps only at a full turn", () => {
	const epsilon = 1e-6;
	assert.ok(Math.abs(circularArcDraftSpan(0, Math.PI - epsilon) - (Math.PI - epsilon)) < 1e-12);
	assert.ok(Math.abs(circularArcDraftSpan(0, Math.PI + epsilon) - (Math.PI + epsilon)) < 1e-12);
	assert.ok(circularArcDraftSpan(0, epsilon) < 2 * epsilon);
	assert.ok(circularArcDraftSpan(0, -epsilon) > Math.PI * 2 - 2 * epsilon);
	assert.equal(circularArcDraftSpan(0, Math.PI * 2), Math.PI * 2);
});

test("default note radii match the Sunniesnow skin settings", () => {
	assert.equal(sunniesnowNoteRadius("tap"), 11.875);
	assert.equal(sunniesnowNoteRadius("hold"), 11.875);
	assert.equal(sunniesnowNoteRadius("flick"), 11.875);
	assert.equal(sunniesnowNoteRadius("bgNote"), 11.875);
	assert.equal(sunniesnowNoteRadius("drag"), 8.125);
	assert.equal(SUNNIESNOW_SKIN.approachSpeed, 2);
});

test("playfield scaling matches Sunniesnow and responds to both stage dimensions", () => {
	assert.equal(sunniesnowPlayfieldScale(250, 150), 1);
	assert.equal(sunniesnowPlayfieldScale(500, 150), 1);
	assert.equal(sunniesnowPlayfieldScale(500, 300), 2);
	assert.equal(sunniesnowNoteRadius("tap") * sunniesnowPlayfieldScale(500, 300), 23.75);
});

test("background polygon vertices match PIXI regularPoly used by Sunniesnow", () => {
	const outerHexagon = sunniesnowRegularPolygonPoints(0, 0, 4 / Math.sqrt(3), 6, Math.PI / 2);
	assertPoint(outerHexagon[0], 4 / Math.sqrt(3), 0);
	assertPoint(outerHexagon[1], 2 / Math.sqrt(3), -2);

	const middleHexagon = sunniesnowRegularPolygonPoints(0, 0, 2, 6);
	assertPoint(middleHexagon[0], 0, -2);
	assertPoint(middleHexagon[1], -Math.sqrt(3), -1);

	const pentagonRadius = 4 / (1 + Math.cos(Math.PI / 5));
	const pentagonCenterY = -2 + pentagonRadius;
	const pentagon = sunniesnowRegularPolygonPoints(0, pentagonCenterY, pentagonRadius, 5);
	assertPoint(pentagon[0], 0, -2);
	assert.ok(pentagon[1].x < 0);

	const upwardTriangle = sunniesnowRegularPolygonPoints(0, 0, 2, 3);
	const downwardTriangle = sunniesnowRegularPolygonPoints(0, 0, 2, 3, Math.PI);
	assertPoint(upwardTriangle[0], 0, -2);
	assertPoint(downwardTriangle[0], 0, 2);
});

test("simultaneous taps form one adjacent double-line chain in drawing order", () => {
	const events = [
		{ id: "a", type: "tap", time: [1, 0, 1], channel: 0 },
		{ id: "inactive", type: "tap", time: [1, 0, 1], channel: 0, active: false },
		{ id: "other", type: "hold", time: [1, 0, 1], channel: 0 },
		{ id: "b", type: "tap", time: [1, 0, 1], channel: 0 },
		{ id: "c", type: "tap", time: [1, 0, 1], channel: 0 },
		{ id: "later-a", type: "tap", time: [2, 0, 1], channel: 0 },
		{ id: "d", type: "tap", time: [1, 0, 1], channel: 0 },
		{ id: "later-b", type: "tap", time: [2, 0, 1], channel: 0 },
	];
	const pairs = sunniesnowTapDoubleLinePairs(events).map(pair => pair.map(event => event.id));

	assert.deepEqual(pairs, [
		["a", "b"],
		["b", "c"],
		["c", "d"],
		["later-a", "later-b"],
	]);

	// v17: the chain follows the drawing order, so upper channels come first even when
	// their events appear later in the event list.
	const channels = [{ id: 7 }, { id: 3 }];
	const crossChannel = [
		{ id: "lower", type: "tap", time: [1, 0, 1], channel: 3 },
		{ id: "upper", type: "tap", time: [1, 0, 1], channel: 7 },
		{ id: "lower-2", type: "tap", time: [1, 0, 1], channel: 3 },
	];
	assert.deepEqual(
		sunniesnowTapDoubleLinePairs(crossChannel, channels).map(pair => pair.map(event => event.id)),
		[
			["upper", "lower"],
			["lower", "lower-2"],
		],
	);
});

test("note phases reproduce shrinking-circle and exact-hit boundaries", () => {
	const tap = { type: "tap", text: "" };
	assert.equal(sunniesnowEventVisualState(tap, 1, 1, 0.249), null);
	const fadingIn = sunniesnowEventVisualState(tap, 1, 1, 0.375);
	assert.equal(fadingIn.phase, "fadingIn");
	assert.ok(Math.abs(fadingIn.progress - 0.5) < 1e-12);
	assert.equal(fadingIn.alpha, 1);
	assert.ok(Math.abs(sunniesnowEventVisualState({ type: "bgNote" }, 1, 1, 0.375).alpha - 0.5) < 1e-12);
	const approaching = sunniesnowEventVisualState(tap, 1, 1, 0.75);
	assert.equal(approaching.phase, "active");
	assert.equal(approaching.progress, 0.5);
	assert.deepEqual(sunniesnowEventVisualState(tap, 1, 1, 1).phase, "active");
	assert.equal(sunniesnowEventVisualState(tap, 1, 1, 1.0001), null);

	const textTap = { type: "tap", text: "A" };
	assert.equal(sunniesnowEventVisualState(textTap, 1, 1, 1.2).phase, "fadingOut");
	assert.equal(sunniesnowEventVisualState(textTap, 1, 1, 1 + 2 / 3 + 1e-6), null);
});

test("duration events hold at their event time and use game fade durations", () => {
	const hold = { type: "hold", text: "" };
	const atStart = sunniesnowEventVisualState(hold, 2, 3, 2);
	assert.equal(atStart.phase, "holding");
	assert.equal(atStart.progress, 0);
	assert.equal(sunniesnowEventVisualState(hold, 2, 3, 2.5).progress, 0.5);
	assert.equal(sunniesnowEventVisualState(hold, 2, 3, 3).phase, "fadingOut");
	assert.equal(sunniesnowEventVisualState(hold, 2, 3, 3 + 2 / 3), null);

	const zeroDurationBgNote = { type: "bgNote", text: "" };
	assert.equal(sunniesnowEventVisualState(zeroDurationBgNote, 4, 4, 4).phase, "active");
	assert.equal(sunniesnowEventVisualState(zeroDurationBgNote, 4, 4, 4.125).phase, "fadingOut");
	assert.equal(sunniesnowEventVisualState(zeroDurationBgNote, 4, 4, 4.25), null);
});

test("background patterns use Sunniesnow's one-sixth-second transitions", () => {
	assert.equal(sunniesnowPatternVisualState(1, 2, 1 - 1 / 6 - 0.001), null);
	assert.ok(Math.abs(sunniesnowPatternVisualState(1, 2, 1 - 1 / 12).progress - 0.5) < 1e-12);
	assert.equal(sunniesnowPatternVisualState(1, 2, 1).phase, "holding");
	assert.equal(sunniesnowPatternVisualState(1, 2, 2).phase, "fadingOut");
	assert.equal(sunniesnowPatternVisualState(1, 2, 2 + 1 / 6), null);
});

test("only the latest started background pattern remains displayed", () => {
	const timing = { beatToSeconds: value => Number(Array.isArray(value) ? value[0] + value[1] / value[2] : value) };
	const grid = { type: "grid", time: [0, 0, 1], duration: [0, 4, 1] };
	const turntable = { type: "turntable", time: [0, 1, 1], duration: [0, 1, 1] };
	assert.equal(sunniesnowDisplayedPattern([grid, turntable], timing, 0.5).event, grid);
	assert.equal(sunniesnowDisplayedPattern([grid, turntable], timing, 1.5).event, turntable);
	assert.equal(sunniesnowDisplayedPattern([grid, turntable], timing, 3), null);
});

test("hit sound samples match Sunniesnow's procedural default sound effects", () => {
	assert.ok(Math.abs(sunniesnowHitSample("tap", 0.01) - -0.23220567541312792) < 1e-12);
	assert.ok(Math.abs(sunniesnowHitSample("drag", 0.01) - 0.2242303770876735) < 1e-12);
	assert.ok(Math.abs(sunniesnowHitSample("flick", 0.01) - 0.4739878501170808) < 1e-12);
	assert.equal(sunniesnowHitSample("hold", 0.01), sunniesnowHitSample("tap", 0.01));

	const samples = createSunniesnowHitSamples("tap", 1000);
	assert.equal(samples.length, 300);
	assert.ok(Math.abs(samples[10] - sunniesnowHitSample("tap", 0.01)) < 1e-7);
});
