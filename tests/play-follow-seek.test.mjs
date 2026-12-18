import assert from "node:assert/strict";
import test from "node:test";

import { SviberAppCore } from "../js/app/app-core.js";
import { withEventEditing } from "../js/app/app-event-editing.js";
import { withHistoryCommands } from "../js/app/app-history-commands.js";
import { AudioPlayer } from "../js/audio/player.js";
import { ChartModel } from "../js/core/chart-model.js";

function bindAudioListeners(app) {
	const listeners = new Map();
	app.audio.addEventListener = (type, callback) => listeners.set(type, callback);
	SviberAppCore.prototype._bindAudio.call(app);
	return listeners;
}

test("seeking during playback re-arms visible range follow after mid-range", () => {
	const app = {
		stage: { cancelScheduledHits() {} },
		model: {
			editor: {
				lockVisibleRange: false,
				visibleRangeBeginning: 0,
				visibleRangeEnd: 10,
				currentTime: 0,
				timeSnapped: false,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 0,
			rate: 1,
		},
		playbackOrigin: { scheduleStartTime: 5 },
		playFollowOffset: { direction: 1, value: 5 },
		scheduledHitIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		_scheduleHits() {},
		timeBounds() {
			return [0, 100];
		},
		refreshPlaybackFrame() {},
	};

	const listeners = bindAudioListeners(app);
	app.audio.currentTime = 0;
	listeners.get("seek")();
	assert.equal(app.playFollowOffset, null);

	listeners.get("timeupdate")({ detail: 2 });
	assert.equal(app.playFollowOffset, null);
	assert.equal(app.model.editor.visibleRangeBeginning, 0);
	assert.equal(app.model.editor.visibleRangeEnd, 10);

	listeners.get("timeupdate")({ detail: 5 });
	assert.deepEqual(app.playFollowOffset, { direction: 1, value: 5 });

	listeners.get("timeupdate")({ detail: 6 });
	assert.equal(app.model.editor.visibleRangeBeginning, 1);
	assert.equal(app.model.editor.visibleRangeEnd, 11);
});

test("seeking during playback keeps follow disabled when visible range is locked", () => {
	const app = {
		stage: { cancelScheduledHits() {} },
		model: {
			editor: {
				lockVisibleRange: true,
				visibleRangeBeginning: 0,
				visibleRangeEnd: 10,
				currentTime: 0,
				timeSnapped: false,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 0,
			rate: 1,
		},
		playbackOrigin: { scheduleStartTime: 5 },
		playFollowOffset: { direction: 1, value: 5 },
		scheduledHitIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		_scheduleHits() {},
		timeBounds() {
			return [0, 100];
		},
		refreshPlaybackFrame() {},
	};

	const listeners = bindAudioListeners(app);
	listeners.get("seek")();
	assert.equal(app.playFollowOffset, false);
	listeners.get("timeupdate")({ detail: 6 });
	assert.equal(app.model.editor.visibleRangeBeginning, 0);
	assert.equal(app.model.editor.visibleRangeEnd, 10);
});

test("arming follow anchors to the strict chart bound when a paused seek left the range before it", () => {
	// Home snaps the playhead slightly before time zero (negative beats), so the visible
	// range legally starts below the strict bound. Arming must anchor to the bound so the
	// first apply step does not mistake the normalization for a chart-bound hit.
	const app = {
		stage: { cancelScheduledHits() {} },
		model: {
			editor: {
				lockVisibleRange: false,
				visibleRangeBeginning: -0.0108,
				visibleRangeEnd: 3.467,
				currentTime: 0,
				timeSnapped: false,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 0,
			rate: 1,
		},
		playbackOrigin: { scheduleStartTime: 0 },
		playFollowOffset: { direction: 1, value: 5 },
		scheduledHitIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		_scheduleHits() {},
		timeBounds() {
			return [0, 120];
		},
		refreshPlaybackFrame() {},
	};

	const listeners = bindAudioListeners(app);
	app.audio.currentTime = -0.0108;
	listeners.get("seek")();
	assert.equal(app.playFollowOffset, null);

	listeners.get("timeupdate")({ detail: 1.74 });
	assert.deepEqual(app.playFollowOffset, { direction: 1, value: 1.74 });

	listeners.get("timeupdate")({ detail: 2 });
	assert.equal(app.model.editor.visibleRangeBeginning, 0.26);
	assert.equal(app.model.editor.visibleRangeEnd, 3.7378);
	assert.deepEqual(app.playFollowOffset, { direction: 1, value: 1.74 });
});

test("play arms follow anchored to the strict chart bound when the range starts before it", () => {
	const app = {
		stage: { cancelScheduledHits() {} },
		model: {
			editor: {
				lockVisibleRange: false,
				visibleRangeBeginning: -0.0108,
				visibleRangeEnd: 3.467,
				currentTime: 0,
				timeSnapped: true,
			},
		},
		audio: {
			playing: false,
			direction: 1,
			currentTime: 2,
			rate: 1,
			armPlaybackSource() {},
		},
		playbackOrigin: null,
		playFollowOffset: null,
		lastPlaybackTime: null,
		scheduledHitIds: new Set(),
		scheduledBgNoteIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		renderIndex: { hitRecords: [], bgNoteHitRecords: [], holdReleaseRecords: [] },
		_rebuildRenderIndex() {},
		_syncAudioLoop() {},
		currentSeconds() {
			return 2;
		},
		_scheduleHits() {},
		_syncCheckedCommands() {},
		_refreshDifficultyUi() {},
		refreshPlaybackFrame() {},
		timeBounds() {
			return [0, 120];
		},
	};

	const listeners = bindAudioListeners(app);
	listeners.get("play")();
	assert.deepEqual(app.playFollowOffset, { direction: 1, value: 2 });
	assert.equal(app.lastPlaybackTime, 2);
	assert.equal(app.playbackOrigin.time, 2);

	// A correction towards the start must not disable forward follow.
	app.audio.playing = true;
	listeners.get("timeupdate")({ detail: 1.999 });
	assert.equal(app.model.editor.visibleRangeBeginning, 0);
	listeners.get("timeupdate")({ detail: 2.5 });
	assert.equal(app.model.editor.visibleRangeBeginning, 0.5);
	listeners.get("timeupdate")({ detail: 119 });
	assert.equal(app.model.editor.visibleRangeEnd, 120);
	assert.equal(app.playFollowOffset, false);
});

test("Home then a late waveform click follows playback even when the audio clock advances during setup", async t => {
	const App = withHistoryCommands(withEventEditing(SviberAppCore));
	const app = Object.create(App.prototype);
	const clock = { currentTime: 20 };
	const frames = [];
	const previous = globalThis.requestAnimationFrame;
	globalThis.requestAnimationFrame = callback => frames.push(callback);
	t.after(() => {
		if (previous) {
			globalThis.requestAnimationFrame = previous;
		} else {
			delete globalThis.requestAnimationFrame;
		}
	});
	app.model = ChartModel.createDefault({
		timing: { offset: 0.99, initialBpm: 120 },
		editor: { subdivision: 4, visibleRangeBeginning: 5, visibleRangeEnd: 9, lockVisibleRange: false },
	});
	app.audio = new AudioPlayer();
	app.audio.context = clock;
	app.timeline = { requestRender() {} };
	app.stage = { cancelScheduledHits() {} };
	app.scheduledHitIds = new Set();
	app.scheduledHoldReleaseIds = new Set();
	app.scheduledMetronomeBeats = new Set();
	app._rebuildRenderIndex = () => {
		clock.currentTime += 0.03;
		app.renderIndex = { maximumTime: 60, hitRecords: [], bgNoteHitRecords: [], holdReleaseRecords: [] };
	};
	app._refreshLightweight = app.refreshInteractionPreview = app._scheduleHits = () => {};
	app._syncCheckedCommands = app._refreshDifficultyUi = app.refreshPlaybackFrame = () => {};
	app._bindAudio();
	app.seekStart();
	const editor = app.model.editor;
	assert.ok(editor.visibleRangeBeginning < 0);
	app.seekWaveform(3, true);
	const start = app.currentSeconds();
	await app.togglePlayback();
	clock.currentTime += 0.5;
	frames.shift()();
	assert.ok(Math.abs(editor.visibleRangeBeginning - 0.5) < 1e-8);
	assert.ok(Math.abs(editor.visibleRangeEnd - 4.5) < 1e-8);
	assert.equal(app.playbackOrigin.scheduleStartTime, start);
});

test("replaying after a natural end jumps the visible range like Home", () => {
	const app = {
		stage: { cancelScheduledHits() {}, clearHitEffects() {} },
		model: {
			editor: {
				lockVisibleRange: false,
				visibleRangeBeginning: 90,
				visibleRangeEnd: 100,
				currentTime: 100,
				timeSnapped: true,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 0,
			rate: 1,
			armPlaybackSource() {},
		},
		playbackOrigin: null,
		playFollowOffset: null,
		lastPlaybackTime: 100,
		scheduledHitIds: new Set(),
		scheduledBgNoteIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		renderIndex: { hitRecords: [], bgNoteHitRecords: [], holdReleaseRecords: [] },
		_rebuildRenderIndex() {},
		_syncAudioLoop() {},
		currentSeconds() {
			return 100;
		},
		_scheduleHits() {},
		_syncCheckedCommands() {},
		_refreshDifficultyUi() {},
		refreshPlaybackFrame() {},
		timeBounds() {
			return [0, 100];
		},
		setVisibleRange(beginning, end) {
			this.model.editor.visibleRangeBeginning = beginning;
			this.model.editor.visibleRangeEnd = end;
		},
	};

	const listeners = bindAudioListeners(app);
	listeners.get("play")();
	assert.equal(app.model.editor.visibleRangeBeginning, 0);
	assert.equal(app.model.editor.visibleRangeEnd, 10);
	assert.equal(app.model.editor.currentTime, 0);
	assert.equal(app.playFollowOffset, null);

	listeners.get("timeupdate")({ detail: 5 });
	assert.deepEqual(app.playFollowOffset, { direction: 1, value: 5 });
	listeners.get("timeupdate")({ detail: 6 });
	assert.equal(app.model.editor.visibleRangeBeginning, 1);
	assert.equal(app.model.editor.visibleRangeEnd, 11);
});

test("replaying after a natural end keeps a locked visible range in place", () => {
	const app = {
		stage: { cancelScheduledHits() {}, clearHitEffects() {} },
		model: {
			editor: {
				lockVisibleRange: true,
				visibleRangeBeginning: 90,
				visibleRangeEnd: 100,
				currentTime: 100,
				timeSnapped: true,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 0,
			rate: 1,
			armPlaybackSource() {},
		},
		playbackOrigin: null,
		playFollowOffset: null,
		lastPlaybackTime: 100,
		scheduledHitIds: new Set(),
		scheduledBgNoteIds: new Set(),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		renderIndex: { hitRecords: [], bgNoteHitRecords: [], holdReleaseRecords: [] },
		_rebuildRenderIndex() {},
		_syncAudioLoop() {},
		currentSeconds() {
			return 100;
		},
		_scheduleHits() {},
		_syncCheckedCommands() {},
		_refreshDifficultyUi() {},
		refreshPlaybackFrame() {},
		timeBounds() {
			return [0, 100];
		},
		setVisibleRange() {
			assert.fail("locked visible range must not jump");
		},
	};

	const listeners = bindAudioListeners(app);
	listeners.get("play")();
	assert.equal(app.model.editor.visibleRangeBeginning, 90);
	assert.equal(app.model.editor.visibleRangeEnd, 100);
	assert.equal(app.playFollowOffset, false);
});

test("A-B loop reschedules note SE from the wrap time instead of the original epoch", () => {
	const hitCalls = [];
	const app = {
		stage: { cancelScheduledHits() {}, triggerHit() {} },
		model: {
			editor: {
				lockVisibleRange: true,
				visibleRangeBeginning: 0,
				visibleRangeEnd: 10,
				playSe: true,
			},
		},
		audio: {
			playing: true,
			direction: 1,
			currentTime: 2,
			rate: 1,
			loopRange: [2, 8],
			cancelScheduledHitSounds() {},
			playHit: (...args) => hitCalls.push(args),
		},
		playbackOrigin: { scheduleStartTime: 5 },
		lastPlaybackTime: 8,
		scheduledHitIds: new Set([1, 2]),
		scheduledHoldReleaseIds: new Set(),
		scheduledMetronomeBeats: new Set(),
		scheduledBgNoteIds: new Set(),
		playbackScheduleInvalidated: false,
		renderIndex: {
			hitRecords: [
				{ event: { id: 1, type: "tap" }, start: 2.05 },
				{ event: { id: 2, type: "tap" }, start: 6 },
			],
			holdReleaseRecords: [],
		},
		playFollowOffset: false,
		refreshPlaybackFrame() {},
		refreshInteractionPreview() {},
		_syncCheckedCommands() {},
		_refreshDifficultyUi() {},
		_scheduleHits(...args) {
			SviberAppCore.prototype._scheduleHits.call(this, ...args);
		},
	};

	const listeners = bindAudioListeners(app);
	listeners.get("loop")({ detail: { time: 2 } });
	assert.equal(app.playbackOrigin.scheduleStartTime, 2);
	assert.equal(hitCalls.length, 1);
	assert.equal(hitCalls[0][0], "tap");
	assert.ok(Math.abs(hitCalls[0][1] - 0.05) < 1e-12);
	assert.deepEqual([...app.scheduledHitIds], [1]);
});
