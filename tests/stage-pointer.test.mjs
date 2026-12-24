import assert from "node:assert/strict";
import test from "node:test";
import { withEventTools } from "../js/app/app-event-tools.js";
import { withEventEditing } from "../js/app/app-event-editing.js";
import { ChartModel } from "../js/core/chart-model.js";
import { EVENT_EDITING_MODULES, STAGE_INTERACTION_MODULES, readSources } from "./module-source.mjs";
import { withStageInteractions } from "../js/render/stage-interactions.js";
import { StageViewCore as StageView } from "../js/render/stage-core.js";
import { StagePointerTrait } from "../js/render/stage-pointer.js";

test("shift-dragging the stage never retargets another event", async () => {
	const interactions = await readSources(STAGE_INTERACTION_MODULES);
	// v17: the governing event is the selected event closest to the pointer, and Shift
	// suppresses every other mouse interaction in the main field.
	assert.match(interactions, /_shiftDragTargets\(event, context\)[\s\S]*?_closestSelectedMovable\(/);
	assert.match(interactions, /event\.shiftKey && !freeTransform \? null : hit/);
	assert.match(interactions, /_closestSelectedMovable\(project, mapping, point, activeChannels\) \{/);
});

test("event-editing layer defines applyFlickAngles for main-field flick drags", async () => {
	const [editing, interactions] = await Promise.all([
		readSources(EVENT_EDITING_MODULES),
		readSources(STAGE_INTERACTION_MODULES),
	]);
	assert.match(editing, /function applyFlickAngles\(/);
	assert.match(editing, /onPreviewFlickAngle[\s\S]*applyFlickAngles/);
	assert.match(editing, /onFlickAngle[\s\S]*applyFlickAngles/);
	assert.match(interactions, /target\?\.type === "flick-handle"[\s\S]*?_flickPressDrag/);
	assert.match(interactions, /flick: "_moveFlick"/);
	assert.match(interactions, /flick: "_commitFlick"/);
});

test("main editor flick-handle drag previews and commits snapped angles", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const flick = { id: 1, type: "flick", selected: true, angle: Math.PI / 2 };
	const tap = { id: 2, type: "tap", selected: true };
	const previewed = [];
	const committed = [];
	stage.callbacks = {
		getFreeTransform: () => null,
		onPreviewFlickAngle: (id, angle, changes) => previewed.push({ id, angle, changes }),
		onFlickAngle: (id, angle, changes) => committed.push({ id, angle, changes }),
		onPreviewPosition: () => {
			throw new Error("flick-handle drag must not move the note");
		},
		onMovePosition: () => {
			throw new Error("flick-handle drag must not move the note");
		},
	};
	stage.renderIndex = {
		stageSelectedEvents: [flick],
		positionFor: () => ({ x: 0, y: 0 }),
		isEventSelected: event => Boolean(event.selected),
		selectionTarget: event => event,
	};
	const context = { point: { x: 40, y: 10 }, project: { events: [flick] } };
	const eventHit = { type: "event", event: tap, position: { x: 0, y: 0 } };
	const eventDrag = stage._selectionDrag({ shiftKey: false }, context, eventHit);
	assert.equal(eventDrag.type, "event");
	const drag = stage._selectionDrag({ shiftKey: false }, context, { type: "flick-handle", event: flick });
	assert.equal(drag.type, "flick");
	assert.equal(drag.primaryId, 1);
	stage._moveFlick({ chart: { x: 10, y: 0 }, drag });
	stage._commitFlick({ chart: { x: 10, y: 0 }, drag });
	assert.equal(previewed.length, 1);
	assert.equal(committed.length, 1);
	assert.equal(previewed[0].id, 1);
	assert.equal(previewed[0].angle, 0);
	assert.equal(committed[0].angle, 0);
	assert.equal(committed[0].changes.get(1), 0);
});

test("main-field flick-angle callbacks write angles without touching other notes", () => {
	const EditingApp = withEventEditing(class {});
	const app = new EditingApp();
	app.lastFlickAngle = Math.PI / 2;
	app.preview = (_label, mutation) => mutation(app.model);
	app.commit = (_label, mutation) => mutation(app.model);
	app.model = ChartModel.createDefault({
		events: [
			{ id: 1, type: "flick", selected: true, channel: 0, time: [0, 0, 1], x: 0, y: 0, angle: Math.PI / 2 },
			{ id: 2, type: "flick", selected: true, channel: 0, time: [1, 0, 1], x: 10, y: 0, angle: Math.PI },
			{ id: 3, type: "tap", selected: true, channel: 0, time: [2, 0, 1], x: 20, y: 0 },
		],
	});
	const callbacks = app._stageCallbacks();
	const changes = new Map([
		[1, 0],
		[2, Math.PI / 2],
	]);
	callbacks.onPreviewFlickAngle(1, 0, changes);
	assert.equal(app.model.findEvent(1).angle, 0);
	assert.equal(app.model.findEvent(2).angle, Math.PI / 2);
	assert.equal(Object.hasOwn(app.model.findEvent(3), "angle"), false);
	callbacks.onFlickAngle(1, 0, changes);
	assert.equal(app.lastFlickAngle, 0);
	assert.equal(app.model.findEvent(1).angle, 0);
	assert.equal(app.model.findEvent(3).type, "tap");
});

test("shift-drag can target selected group events via group-anchor", async () => {
	const interactions = await readSources(STAGE_INTERACTION_MODULES);
	assert.match(interactions, /candidate\.type === "group"/);
	assert.match(
		interactions,
		/_emptyAreaDrag\(event, context, shift\)[\s\S]*?shift\.primary\.type === "group"[\s\S]*?type: "group-anchor"/,
	);
	assert.equal(interactions.includes('candidate.type !== "group"'), false);
});

test("Alt+Shift drag moves the selection exactly like Shift", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const near = { id: 1, type: "tap", selected: true, channel: 0 };
	const far = { id: 2, type: "tap", selected: true, channel: 0 };
	stage.renderIndex = {
		selectedEvents: [near, far],
		activeChannelIds: new Set([0]),
		positionFor: event => (event.id === 1 ? { x: 10, y: 10 } : { x: 300, y: 300 }),
		isEventSelected: event => Boolean(event.selected),
		selectionTarget: event => event,
	};
	stage.callbacks = {};
	const context = {
		point: { x: 12, y: 12 },
		project: { channels: [{ id: 0, active: true }], events: [near, far] },
		mapping: { scale: 1, toScreen: point => point },
	};
	const drag = stage._selectionDrag({ shiftKey: true, altKey: true }, context, null);
	assert.equal(drag.type, "event");
	assert.equal(drag.hit.event.id, 1);
	// A Shift drag moves the selection to the mouse without a minimum distance.
	assert.equal(drag.noThreshold, true);
});

test("a Shift drag applies without the minimum drag distance", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const near = { id: 1, type: "tap", selected: true, channel: 0 };
	stage.renderIndex = {
		selectedEvents: [near],
		activeChannelIds: new Set([0]),
		positionFor: () => ({ x: 10, y: 10 }),
		isEventSelected: event => Boolean(event.selected),
		selectionTarget: event => event,
	};
	stage.requestRender = () => {};
	stage.callbacks = {};
	const mapping = { scale: 1, toScreen: point => point, toChart: point => ({ x: point.x, y: point.y }) };
	const context = {
		point: { x: 12, y: 12 },
		project: { channels: [{ id: 0, active: true }], events: [near], editor: {}, snappees: [] },
		mapping,
	};
	const drag = stage._selectionDrag({ shiftKey: true }, context, null);
	assert.equal(drag.noThreshold, true);
	stage.state = context.project;
	stage.surface = { toLocal: () => ({ x: 12.5, y: 12.5 }) };
	stage._mapping = () => mapping;
	stage.drag = drag;
	stage.pointerMoved = false;
	let previews = 0;
	stage.callbacks = { onPreviewPosition: () => (previews += 1) };
	stage._pointerMove({});
	// A sub-3px movement still marks the drag as moved and previews the position.
	assert.equal(stage.pointerMoved, true);
	assert.equal(previews, 1);
});

test("a plain event drag does not preview until the pointer has moved 3px", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const note = { id: 1, type: "tap", selected: true, channel: 0 };
	stage.surface = { toLocal: () => ({ x: 1, y: 0 }) };
	stage.drag = {
		type: "event",
		start: { x: 0, y: 0 },
		hit: { event: note, position: { x: 0, y: 0 } },
	};
	stage.pointerMoved = false;
	stage.state = { editor: {}, snappees: [], channels: [{ id: 0, active: true }], events: [note] };
	let previews = 0;
	stage.callbacks = { onPreviewPosition: () => (previews += 1) };
	stage._pointerMove({});
	assert.equal(stage.pointerMoved, false);
	assert.equal(previews, 0);
});

test("pressing an unselected note defers the selection until the drag listeners are attached", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const note = { id: 4, type: "tap", selected: false, channel: 0 };
	const selections = [];
	const listeners = [];
	stage.renderIndex = {
		selectionTarget: event => event,
		isEventSelected: event => Boolean(event.selected),
	};
	stage.callbacks = { onSelectEvents: (ids, mode) => selections.push([ids, mode, stage._dragListening]) };
	const previousDocument = globalThis.document;
	globalThis.document = {
		addEventListener(type) {
			listeners.push(type);
		},
		removeEventListener() {},
	};
	try {
		const drag = stage._eventPressDrag(
			{ ctrlKey: false, altKey: false },
			{ point: { x: 0, y: 0 }, project: { events: [note] } },
			{ type: "event", event: note, position: { x: 0, y: 0 } },
		);
		assert.deepEqual(selections, []);
		assert.deepEqual(drag.pressSelection, { ids: [4], mode: "replace" });
		stage._startPointerDrag(drag);
		assert.equal(stage._dragListening, true);
		assert.ok(listeners.includes("pointerup"));
		assert.ok(listeners.includes("pointercancel"));
		assert.deepEqual(selections, [[[4], "replace", true]]);
	} finally {
		globalThis.document = previousDocument;
	}
});

test("ending a pointer gesture twice does not leave document listeners behind", () => {
	const InteractionApp = withStageInteractions(class {});
	const stage = new InteractionApp();
	const remaining = new Set();
	const previousDocument = globalThis.document;
	globalThis.document = {
		addEventListener(type, handler) {
			remaining.add(`${type}:${handler === stage.boundMove ? "move" : "up"}`);
		},
		removeEventListener(type, handler) {
			remaining.delete(`${type}:${handler === stage.boundMove ? "move" : "up"}`);
		},
	};
	try {
		stage.boundMove = () => {};
		stage.boundUp = () => {};
		stage.requestRender = () => {};
		stage.callbacks = { onEndPreview: () => {} };
		stage._listenForDrag();
		stage.drag = { type: "event", start: { x: 0, y: 0 } };
		stage._endPointerGesture();
		stage._endPointerGesture();
		assert.equal(stage.drag, null);
		assert.equal(stage._dragListening, false);
		assert.equal(remaining.size, 0);
	} finally {
		globalThis.document = previousDocument;
	}
});

test("simultaneous notes stack by channel order with the lower channel on top", () => {
	const stage = Object.create(StageView.prototype);
	stage.renderIndex = { channelOrder: new Map([[0, 0], [1, 1]]) };
	const make = (id, channel, sequence) => ({ event: { id, channel }, start: 1, sequence });
	// Same time, different channels: the channel lower in the timeline (id 1) is painted
	// last and therefore covers the upper channel's note.
	const records = [make(1, 1, 2), make(2, 0, 1)];
	stage._sortNoteRecordsForStacking(records, { channels: [] });
	assert.deepEqual(records.map(record => record.event.id), [2, 1]);
	// Same time on the same channel: the later-added note stays on top.
	const sameChannel = [make(5, 0, 1), make(4, 0, 2)];
	stage._sortNoteRecordsForStacking(sameChannel, { channels: [] });
	assert.deepEqual(sameChannel.map(record => record.event.id), [5, 4]);
	// Different times paint in time order.
	const timed = [make(7, 0, 3), make(6, 1, 4)];
	timed[0].start = 2;
	timed[1].start = 1;
	stage._sortNoteRecordsForStacking(timed, { channels: [] });
	assert.deepEqual(timed.map(record => record.event.id), [6, 7]);
});

test("main editor progress bar registers a low-priority seek target", async () => {
	const source = await readSources(["../js/render/stage-hud.js", "../js/render/stage-pointer.js"]);
	assert.match(source, /type: "progress"/);
	assert.match(source, /isProgressHit/);
	const stage = {
		hitRegions: [
			{ type: "progress", x: 0, y: 82, width: 100, height: 18 },
			{ type: "event", x: 35, y: 35, width: 30, height: 30, centerX: 50, centerY: 50, radius: 15 },
		],
	};
	assert.equal(StagePointerTrait.prototype._hitTest.call(stage, { x: 50, y: 50 }).type, "event");
	assert.equal(StagePointerTrait.prototype._hitTest.call(stage, { x: 50, y: 90 }).type, "progress");

	const previousDocument = globalThis.document;
	const hadDocument = Object.hasOwn(globalThis, "document");
	globalThis.document = { addEventListener() {} };
	try {
		const seeks = [];
		const pointer = Object.create(StagePointerTrait.prototype);
		pointer.surface = { width: 100, height: 100 };
		pointer.state = { editor: { currentTime: [0, 0, 1] } };
		pointer.timing = { beatToSeconds: () => 4 };
		pointer.callbacks = {
			getTimeBounds: () => [0, 20],
			onProgressSeek: payload => seeks.push(payload),
		};
		const project = {
			editor: {
				currentTime: [0, 0, 1],
				visibleRangeBeginning: 2,
				visibleRangeEnd: 8,
			},
		};
		assert.equal(pointer._handleProgressPress({ point: { x: 25, y: 90 }, project }, { type: "progress" }), true);
		assert.equal(pointer.drag.type, "progress");
		assert.equal(seeks[0].seconds, 5);
	} finally {
		if (hadDocument) {
			globalThis.document = previousDocument;
		} else {
			delete globalThis.document;
		}
	}
});

test("reentering insertion mode resolves the last pointer position against active snappees", () => {
	const App = withEventTools(withEventEditing(class {}));
	const app = new App();
	app.cancelFreeTransform = app.cancelPreview = () => {};
	app.model = ChartModel.createDefault({
		snappees: [{
			id: 1, type: "rectangularMesh", active: true,
			topLeftX: -10, topLeftY: 10, bottomRightX: 10, bottomRightY: -10,
			horizontalTiles: 2, verticalTiles: 2,
		}],
	});
	const stage = new StagePointerTrait();
	app.stage = stage;
	stage.state = app.model;
	stage.callbacks = {};
	stage.surface = { width: 200, height: 100 };
	stage._mapping = () => ({ toChart: point => point });
	app.chooseEventTool("tap");
	stage._previewAt({ x: 2, y: 1 });
	assert.equal(stage.creationPreview.snappeeId, 1);
	app.exitCreationModes();
	app.model.snappees[0].active = false;
	app.chooseEventTool("tap");
	assert.deepEqual(stage.creationPreview, { x: 2, y: 1 });
	app.model.snappees[0].active = true;
	app.chooseEventTool("hold");
	assert.equal(stage.creationPreview.snappeeId, 1);
});
