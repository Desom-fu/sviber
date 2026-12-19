import assert from "node:assert/strict";
import test from "node:test";
import { collectRenderEmoji } from "../js/app/render-emoji.js";
import { runWithRecordText } from "../js/app/render-emoji-worker.js";
import { CanvasTextGenerator, CanvasTextMetrics } from "@pixi/node";
import { createCanvas } from "canvas";

const options = { width: 1920, height: 1080 };
const flower = "\u{1f338}";
const coder = "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}";
const keycap = "7\ufe0f\u20e3";
const flag = "\u{1f1ef}\u{1f1f5}";

function chart(events) {
	return { metadata: {}, channels: [{ id: 0 }, { id: 1, active: false }], events };
}

test("video prepares each cluster once at the largest size used by an active event", () => {
	const model = chart([
		{ type: "tap", text: flower, channel: 0 },
		{ type: "group", events: [
			{ type: "bigText", text: `A${flower}${flower}桜`, channel: 0 },
			{ type: "hold", text: `${coder}${keycap}${flag}`, channel: 0 },
		] },
		{ type: "comment", text: "\u{1f680}", channel: 0 },
		{ type: "bgNote", text: "\u{1f600}", channel: 1 },
		{ type: "flick", text: "\u{1f601}", channel: 0, active: false },
	]);
	assert.deepEqual([...collectRenderEmoji(model, "video", options)], [
		[flower, 900], [coder, 270], [keycap, 270], [flag, 270],
	]);
});

test("covers use metadata and nickname, preserving text and color variants without chart event assets", () => {
	const model = chart([{ type: "tap", text: flower, channel: 0 }]);
	model.metadata.title = "© 2026 \u2764\ufe0e / \u2764\ufe0f";
	const sizes = collectRenderEmoji(model, "cover", { ...options, nickname: coder });
	assert.deepEqual([...sizes.keys()], ["\u2764\ufe0e", "\u2764\ufe0f", coder]);
});

test("plain lyrics and digits do not request emoji assets", () => {
	const model = chart([{ type: "bigText", channel: 0, text: "1234 © 千本桜" }]);
	const sizes = collectRenderEmoji(model, "video", options);
	assert.deepEqual([...sizes], []);
});

test("mixed cover labels share one baseline and preserve Latin kerning without emoji", async () => {
	const actual = createCanvas(620, 90).getContext("2d");
	const expected = createCanvas(620, 90).getContext("2d");
	actual.font = expected.font = '44px "Noto Sans Math", "Noto Sans CJK TC", sans-serif';
	const runs = ["黒うさ", "P feat.", "初音ミク"];
	let x = 0;
	for (const part of runs) {
		expected.fillText(part, x, 55);
		x += expected.measureText(part).width;
	}
	await runWithRecordText({}, { kind: "cover", emoji: [] }, () => {
		const text = runs.join("");
		const width = CanvasTextMetrics._measureText(text, 0, actual);
		assert.ok(width >= x, `the artist label must fit its ${x}px advance`);
		CanvasTextGenerator._drawLetterSpacing(text, { letterSpacing: 0 }, { context: actual }, 0, 55, false);
	});
	const pixels = context => Buffer.from(context.getImageData(0, 0, 620, 90).data.buffer);
	assert.ok(pixels(actual).equals(pixels(expected)), "the fallback must not raise P feat. above the baseline");
});
