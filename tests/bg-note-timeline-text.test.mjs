import assert from "node:assert/strict";
import test from "node:test";
import { drawTimelineEventIcon } from "../js/render/timeline-helpers.js";

function recordingContext() {
	const calls = [];
	return {
		calls,
		save() {},
		restore() {},
		beginPath() {},
		moveTo() {},
		lineTo() {},
		closePath() {},
		fill() {},
		stroke() {},
		arc() {},
		fillRect() {},
		translate() {},
		rotate() {},
		fillText(...args) {
			calls.push(args);
		},
	};
}

test("hexagon pattern icon has horizontal top and bottom edges like the stage", () => {
	const context = recordingContext();
	const points = [];
	context.moveTo = context.lineTo = (x, y) => points.push([x, y]);
	drawTimelineEventIcon(context, { type: "hexagon" }, 0, 0, "#ffffff", 10);
	assert.equal(points.length, 6);
	assert.deepEqual(points[0], [10, 0]);
	assert.ok(Math.abs(points[1][1] - points[2][1]) < 1e-10);
	assert.ok(Math.abs(points[4][1] - points[5][1]) < 1e-10);
});

test("timeline bgNote icons draw their text inside the hexagon", () => {
	const context = recordingContext();
	drawTimelineEventIcon(context, { type: "bgNote", text: "墨点" }, 20, 30, "#ffffff");
	assert.deepEqual(context.calls, [["墨点", 20, 30]]);
});

test("timeline bgNote icons omit text when the event has no text", () => {
	const context = recordingContext();
	drawTimelineEventIcon(context, { type: "bgNote", text: "" }, 20, 30, "#ffffff");
	assert.equal(context.calls.length, 0);
});
