import { i18n, SUPPORTED_LANGUAGES } from "../ui/i18n.js";
import { clamp } from "../core/math-utils.js";
import { DEFAULT_RENDER_FILL, normalizeRenderFill } from "../core/render-defaults.js";
import { walkEvents } from "../core/grouping.js";
import { CommandRegistry } from "./commands.js";
import { DialogManager, MenuBar, ToastManager, Toolbar, TooltipManager } from "../ui/ui.js";
import {
	ChartModel,
	DIFFICULTY_COLORS,
	EVENT_TYPES,
	connectSelectedTipPointChain,
	createEvent,
} from "../core/chart-model.js";
import { History } from "../core/history.js";
import { Rational } from "../core/rational.js";
import { TimingMap } from "../core/timing.js";
import {
	CHART_BOUNDS,
	applyTransform,
	clampPointToChartBounds,
	findNearestSnapPoint,
	invertTransform,
	isPointWithinChartBounds,
	multiplyTransforms,
	penCommandsFromNodes,
	resolveAttachedPosition,
	sampleSnappee,
	transformAngle,
} from "../core/geometry.js";
import { AudioPlayer } from "../audio/player.js";
import { collectHitSchedule, collectHoldReleaseSchedule } from "../audio/scheduler.js";
import { TimelineView } from "../render/timeline.js";
import { StageView } from "../render/stage.js";
import { AutosaveManager, FileManager } from "../platform/platform.js";
import { HistoryPanel, InspectorPanel, SnappeesPanel } from "../ui/panels.js";

export const MOVABLE_TYPES = new Set(["tap", "hold", "drag", "flick", "bgNote", "group"]);
export const DURATION_TYPES = new Set([
	"hold",
	"bgNote",
	"bigText",
	"grid",
	"hexagon",
	"checkerboard",
	"diamondGrid",
	"pentagon",
	"turntable",
	"hexagram",
	"comment",
]);
export const PATTERN_TYPES = new Set([
	"bigText",
	"grid",
	"hexagon",
	"checkerboard",
	"diamondGrid",
	"pentagon",
	"turntable",
	"hexagram",
]);
export const SNAPPEE_COLORS = ["#00e0ad", "#3086ff", "#ff9d3d", "#d567ff", "#ff2e59", "#50a226"];
export const PREFERENCES_KEY = "sviber.preferences";
export const LAST_CHARTER_KEY = "sviber.lastCharter";
export const LAST_OPEN_KEY = "sviber.lastOpen";
export const RECENT_OPEN_KEY = "sviber.recentOpen";
export const DEFAULT_PREFERENCES = Object.freeze({
	theme: "system",
	language: "system",
	backgroundFill: DEFAULT_RENDER_FILL,
	noteSpeed: 2,
	inputOffset: 0,
	visibleChannels: 3,
	eventIconSize: 8,
	seVolume: 1,
	musicVolume: 1,
	autoSaveInterval: 120,
	liveHostingAddress: "0.0.0.0:8011",
	liveReloadPort: 31108,
	lockLayout: false,
	leftPanelWidthFraction: 0.14,
	rightPanelWidthFraction: 0.22,
	statusPanelWidthFraction: 0.22,
	inspectorHeightFraction: 0.58,
	timelineChannelHeight: 48,
	topPanelsHidden: false,
	leftPanelsHidden: false,
	rightPanelsHidden: false,
	readmeSidebarWidthFraction: 0.22,
	readmePreviewWidthFraction: 0.36,
	readmePreviewHidden: false,
	macrosSidebarWidthFraction: 0.2,
	macrosConsoleHeightFraction: 0.28,
	macrosConsoleHidden: false,
});

export function inspectorHistoryFractions(fraction = DEFAULT_PREFERENCES.inspectorHeightFraction) {
	const inspectorFr = Number(fraction);
	return { inspectorFr, historyFr: Math.round((1 - inspectorFr) * 1e6) / 1e6 };
}

function preferenceChoice(value, choices, fallback) {
	return choices.includes(value) ? value : fallback;
}

// Preference clamps share one core implementation; each adds its own fallback semantics.
function clampVolume(value, fallback, maximum) {
	const number = Number(value);
	return Number.isFinite(number) ? clamp(number, 0, maximum) : fallback;
}

function clampFraction(value, fallback, minimum = 0.06, maximum = 0.55) {
	const number = Number(value);
	return Number.isFinite(number) ? clamp(number, minimum, maximum) : fallback;
}

function clampNumber(value, fallback, minimum, maximum) {
	const number = Number(value);
	return Number.isFinite(number) ? clamp(number, minimum, maximum) : fallback;
}

function normalizePreferences(source = {}) {
	const noteSpeed = Number(source.noteSpeed);
	const autoSaveInterval = Number(source.autoSaveInterval);
	let savedInterval = DEFAULT_PREFERENCES.autoSaveInterval;
	if (Number.isFinite(autoSaveInterval) && autoSaveInterval >= 0) {
		savedInterval = autoSaveInterval;
	}
	return {
		theme: preferenceChoice(source.theme, ["system", "light", "dark"], DEFAULT_PREFERENCES.theme),
		language: preferenceChoice(source.language, ["system", ...SUPPORTED_LANGUAGES], DEFAULT_PREFERENCES.language),
		backgroundFill: normalizeRenderFill(source.backgroundFill) ?? DEFAULT_PREFERENCES.backgroundFill,
		noteSpeed: noteSpeed > 0 ? noteSpeed : DEFAULT_PREFERENCES.noteSpeed,
		inputOffset: clampNumber(source.inputOffset, DEFAULT_PREFERENCES.inputOffset, -2, 2),
		visibleChannels: Math.round(clampNumber(source.visibleChannels, DEFAULT_PREFERENCES.visibleChannels, 1, 16)),
		eventIconSize: clampNumber(source.eventIconSize, DEFAULT_PREFERENCES.eventIconSize, 4, 24),
		seVolume: clampVolume(source.seVolume, DEFAULT_PREFERENCES.seVolume, 2),
		musicVolume: clampVolume(source.musicVolume, DEFAULT_PREFERENCES.musicVolume, 2),
		autoSaveInterval: savedInterval,
		liveHostingAddress: String(source.liveHostingAddress || DEFAULT_PREFERENCES.liveHostingAddress),
		liveReloadPort: Math.max(
			0,
			Math.floor(Number(source.liveReloadPort ?? DEFAULT_PREFERENCES.liveReloadPort) || 0),
		),
		lockLayout: source.lockLayout === true,
		leftPanelWidthFraction: clampFraction(
			source.leftPanelWidthFraction,
			DEFAULT_PREFERENCES.leftPanelWidthFraction,
		),
		rightPanelWidthFraction: clampFraction(
			source.rightPanelWidthFraction,
			DEFAULT_PREFERENCES.rightPanelWidthFraction,
		),
		statusPanelWidthFraction: clampFraction(
			source.statusPanelWidthFraction,
			DEFAULT_PREFERENCES.statusPanelWidthFraction,
		),
		inspectorHeightFraction: clampFraction(
			source.inspectorHeightFraction,
			DEFAULT_PREFERENCES.inspectorHeightFraction,
			0.2,
			0.85,
		),
		timelineChannelHeight: clampNumber(
			source.timelineChannelHeight,
			DEFAULT_PREFERENCES.timelineChannelHeight,
			24,
			160,
		),
		topPanelsHidden: source.topPanelsHidden === true,
		leftPanelsHidden: source.leftPanelsHidden === true,
		rightPanelsHidden: source.rightPanelsHidden === true,
		readmeSidebarWidthFraction: clampFraction(
			source.readmeSidebarWidthFraction,
			DEFAULT_PREFERENCES.readmeSidebarWidthFraction,
		),
		readmePreviewWidthFraction: clampFraction(
			source.readmePreviewWidthFraction,
			DEFAULT_PREFERENCES.readmePreviewWidthFraction,
		),
		readmePreviewHidden: source.readmePreviewHidden === true,
		macrosSidebarWidthFraction: clampFraction(
			source.macrosSidebarWidthFraction,
			DEFAULT_PREFERENCES.macrosSidebarWidthFraction,
		),
		macrosConsoleHeightFraction: clampFraction(
			source.macrosConsoleHeightFraction,
			DEFAULT_PREFERENCES.macrosConsoleHeightFraction,
			0.12,
			0.7,
		),
		macrosConsoleHidden: source.macrosConsoleHidden === true,
	};
}

export function loadPreferences(storage = globalThis.localStorage) {
	try {
		return normalizePreferences(JSON.parse(storage?.getItem(PREFERENCES_KEY) || "{}"));
	} catch {
		return { ...DEFAULT_PREFERENCES };
	}
}

export function timelineRowHeight(preferences, shownChannels) {
	const visibleLimit = Math.max(1, Number(preferences?.visibleChannels) || 3);
	const visible = Math.max(1, Math.min(visibleLimit, Math.max(1, Number(shownChannels) || 1)));
	const channelHeight = Number(preferences?.timelineChannelHeight) || 48;
	return 25 + channelHeight * (visible + 1);
}

export function storePreferences(preferences, storage = globalThis.localStorage) {
	const normalized = normalizePreferences(preferences);
	try {
		storage?.setItem(PREFERENCES_KEY, JSON.stringify(normalized));
	} catch {
		/* Storage may be unavailable. */
	}
	return normalized;
}

export function resolvePreferenceLanguage(language, systemLanguage = globalThis.navigator?.language) {
	if (SUPPORTED_LANGUAGES.includes(language)) {
		return language;
	}
	const value = String(systemLanguage || "").toLowerCase();
	if (value.startsWith("zh-tw") || value.startsWith("zh-hk") || value.startsWith("zh-mo")) {
		return "zh-TW";
	}
	if (value.startsWith("zh")) {
		return "zh-CN";
	}
	if (value.startsWith("ja")) {
		return "ja-JP";
	}
	return "en-US";
}

export function isScrollableDomTarget(target) {
	if (!target || typeof target.closest !== "function") {
		return false;
	}
	if (target.closest("textarea, select, [contenteditable='true']")) {
		return true;
	}
	let element = target.nodeType === 1 ? target : target.parentElement;
	while (element && element !== element.ownerDocument?.body && element !== element.ownerDocument?.documentElement) {
		const style = element.ownerDocument?.defaultView?.getComputedStyle?.(element);
		const overflowY = style?.overflowY || "";
		const overflowX = style?.overflowX || "";
		const scrollableY =
			(overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight + 1;
		const scrollableX =
			(overflowX === "auto" || overflowX === "scroll") && element.scrollWidth > element.clientWidth + 1;
		if (scrollableY || scrollableX) {
			return true;
		}
		element = element.parentElement;
	}
	return false;
}

export function applyThemePreference(theme, root = globalThis.document?.documentElement) {
	const normalized = preferenceChoice(theme, ["system", "light", "dark"], DEFAULT_PREFERENCES.theme);
	if (root) {
		if (normalized === "system") {
			root.removeAttribute("data-theme");
		} else {
			root.setAttribute("data-theme", normalized);
		}
		const documentRef = root.ownerDocument || globalThis.document;
		const systemDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
		const dark = normalized === "dark" || (normalized === "system" && systemDark);
		root.classList.toggle("theme-dark", dark);
		root.classList.toggle("theme-light", !dark);
		documentRef?.querySelector?.('meta[name="theme-color"]')?.setAttribute("content", dark ? "#292c30" : "#eceeef");
	}
	return normalized;
}

// Groups contribute their leaf events, every other event contributes itself.
export function leafEventsOf(model, event) {
	if (event.type !== "group") {
		return [event];
	}
	return model.groupDescendants(event.id).filter(item => item.type !== "group");
}

export function deepClone(value) {
	return structuredClone(value);
}

export function formatTime(seconds) {
	const sign = seconds < 0 ? "-" : "";
	const absolute = Math.abs(seconds);
	const minutes = Math.floor(absolute / 60);
	return `${sign}${minutes}:${(absolute % 60).toFixed(3).padStart(6, "0")}`;
}

export function formatBeat(value, subdivision) {
	const [whole, numerator, denominator] = Rational.from(value).snap(subdivision).toJSON();
	const expandedNumerator = numerator * (subdivision / denominator);
	return `${whole}${expandedNumerator < 0 ? "" : "+"}${expandedNumerator}/${subdivision}`;
}

export function evaluateExpression(value, fallback = 0) {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : fallback;
	}
	try {
		if (globalThis.math?.evaluate) {
			const result = globalThis.math.evaluate(String(value));
			if (Number.isFinite(Number(result))) {
				return Number(result);
			}
		}
	} catch {
		/* Fall through to direct numeric conversion */
	}
	const result = Number(value);
	return Number.isFinite(result) ? result : fallback;
}

export function selected(model) {
	if (model.allEvents) {
		return model.allEvents().filter(event => event.selected);
	}
	return model.events.filter(event => event.selected);
}

export const groupEventLeaves = leafEventsOf;

export function allowsOutOfBounds(model) {
	return Boolean(model.editor?.allowOutOfBound);
}

export function pointAllowed(model, point) {
	return allowsOutOfBounds(model) || isPointWithinChartBounds(point);
}

export function attachedMoveAllowed(model, snappee, events, snapPoints) {
	if (allowsOutOfBounds(model)) {
		return true;
	}
	return events.every((event, index) => {
		const position = resolveAttachedPosition(
			{ ...event, snappee: snappee.id, snapPoint: snapPoints[index] },
			model.snappees,
		);
		return position && isPointWithinChartBounds(position);
	});
}

function attachedNotesStayWithinBounds(model, snappeeId) {
	if (allowsOutOfBounds(model)) {
		return true;
	}
	return (model.allEvents ? model.allEvents() : model.events).every(event => {
		if (!MOVABLE_TYPES.has(event.type) || !event.attached || event.snappee !== snappeeId) {
			return true;
		}
		try {
			const position = resolveAttachedPosition(event, model.snappees);
			return position && isPointWithinChartBounds(position);
		} catch {
			return false;
		}
	});
}

export function mutateSnappeeWithinBounds(model, id, mutation) {
	const index = model.snappees.findIndex(item => item.id === id);
	if (index < 0) {
		return false;
	}
	const previous = deepClone(model.snappees[index]);
	const result = mutation(model.snappees[index]);
	if (result === false || !attachedNotesStayWithinBounds(model, id)) {
		model.snappees[index] = previous;
		return false;
	}
	return true;
}

// v17: rectangular and parametric meshes move a whole selection by one common
// (delta i, delta j) so that the relative layout of the events is preserved. The
// resulting snap points are clamped to the indices the mesh actually provides.
export function shiftedGridSnapPoints(snappee, points, primary, nearest, movable) {
	const available = points.map(candidate => candidate.snapPoint).filter(Array.isArray);
	if (!available.length || !Array.isArray(primary?.snapPoint) || !Array.isArray(nearest?.snapPoint)) {
		return null;
	}
	const minimumI = Math.min(...available.map(([i]) => i));
	const maximumI = Math.max(...available.map(([i]) => i));
	const minimumJ = Math.min(...available.map(([, j]) => j));
	const maximumJ = Math.max(...available.map(([, j]) => j));
	const indices = movable.map(event => event.snapPoint).filter(Array.isArray);
	if (indices.length !== movable.length) {
		return null;
	}
	const requestedI = nearest.snapPoint[0] - primary.snapPoint[0];
	const requestedJ = nearest.snapPoint[1] - primary.snapPoint[1];
	const deltaI = Math.max(
		minimumI - Math.min(...indices.map(([i]) => i)),
		Math.min(maximumI - Math.max(...indices.map(([i]) => i)), requestedI),
	);
	const deltaJ = Math.max(
		minimumJ - Math.min(...indices.map(([, j]) => j)),
		Math.min(maximumJ - Math.max(...indices.map(([, j]) => j)), requestedJ),
	);
	const known = new Set(available.map(entry => `${entry[0]}:${entry[1]}`));
	const result = indices.map(([i, j]) => [i + deltaI, j + deltaJ]);
	return result.every(([i, j]) => known.has(`${i}:${j}`)) ? result : null;
}

export function constrainSnappeeTranslation(model, id, delta) {
	const requested = { x: Number(delta?.x) || 0, y: Number(delta?.y) || 0 };
	if (allowsOutOfBounds(model)) {
		return requested;
	}
	const limits = { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity };
	const includePoint = position => {
		limits.minX = Math.max(limits.minX, CHART_BOUNDS.minX - position.x);
		limits.maxX = Math.min(limits.maxX, CHART_BOUNDS.maxX - position.x);
		limits.minY = Math.max(limits.minY, CHART_BOUNDS.minY - position.y);
		limits.maxY = Math.min(limits.maxY, CHART_BOUNDS.maxY - position.y);
	};
	const snappee = model.snappees.find(item => item.id === id);
	if (!snappee) {
		return requested;
	}
	try {
		for (const point of sampleSnappee(snappee)) {
			includePoint(point);
		}
	} catch {
		return requested;
	}
	for (const event of model.allEvents ? model.allEvents() : model.events) {
		if (!event.attached || event.snappee !== id || !MOVABLE_TYPES.has(event.type)) {
			continue;
		}
		const position = resolveAttachedPosition(event, model.snappees);
		if (position) {
			includePoint(position);
		}
	}
	return {
		x: Math.max(limits.minX, Math.min(limits.maxX, requested.x)),
		y: Math.max(limits.minY, Math.min(limits.maxY, requested.y)),
	};
}

export function constrainPastedEvent(model, event) {
	if (event.type === "group") {
		for (const child of event.events || []) {
			constrainPastedEvent(model, child);
		}
		return;
	}
	if (!MOVABLE_TYPES.has(event.type)) {
		return;
	}
	let position = event;
	if (event.attached) {
		try {
			position = resolveAttachedPosition(event, model.snappees);
		} catch {
			position = null;
		}
		if (position && (allowsOutOfBounds(model) || isPointWithinChartBounds(position))) {
			return;
		}
	} else if (allowsOutOfBounds(model)) {
		return;
	}
	const bounded = clampPointToChartBounds(position || event);
	event.attached = false;
	event.x = bounded.x;
	event.y = bounded.y;
	delete event.snappee;
	delete event.snapPoint;
}

// Typing Easy/Normal/Hard/Master/Special fills the preset. A color chosen after that is kept
// until the name is typed as one of those words again.
export function difficultyColor(name, current) {
	if (current) {
		return current;
	}
	return DIFFICULTY_COLORS[String(name).toLowerCase()] || DIFFICULTY_COLORS.normal;
}

export function eventTypeLabel(type) {
	return i18n.t(`event.${type}`);
}

export function localizedErrorMessage(error) {
	const message = String(error?.message || error || "");
	if (/Web Audio is not supported/i.test(message)) {
		return i18n.t("error.webAudioUnsupported");
	}
	if (/Unable to decode the selected audio file/i.test(message)) {
		return i18n.t("error.audioDecode");
	}
	if (/Unable to decode the selected image/i.test(message)) {
		return i18n.t("error.imageDecode");
	}
	if (/JSZip is unavailable/i.test(message)) {
		return i18n.t("error.zipUnavailable");
	}
	if (/does not contain a JSON chart/i.test(message)) {
		return i18n.t("error.levelMissingChart");
	}
	if (/selected chart was not found/i.test(message)) {
		return i18n.t("error.levelChartMissing");
	}
	if (/Project folders (?:are unavailable|are available only)/i.test(message)) {
		return i18n.t("error.projectFoldersUnavailable");
	}
	// FFmpeg's spawn ENOENT used to match the project-manifest rule below, so a missing
	// encoder was reported as "no project.sviber". Keep that rule to real manifest text.
	if (/ffmpeg|视频编码失败|影片編碼失敗|video encoding failed/i.test(message)) {
		if (/ENOENT|not found|找不到/i.test(message)) {
			return i18n.t("error.ffmpegMissing");
		}
		return i18n.t("error.ffmpegFailed");
	}
	if (/Local file not found:|Avatar file not found:/i.test(message)) {
		return i18n.t("error.avatarFileMissing");
	}
	if (/Failed to fetch|fetch failed/i.test(message)) {
		return i18n.t("error.onlineFetchFailed");
	}
	if (/already contains (?:project\.sviber|sviber-project\.json)/i.test(message)) {
		return i18n.t("error.projectManifestExists");
	}
	if (/^Save the project as project\.sviber/i.test(message)) {
		return i18n.t("error.projectManifestSaveName");
	}
	if (/^Select a Sviber project manifest/i.test(message)) {
		return i18n.t("error.projectManifestOpenName");
	}
	const missingProjectChart = message.match(/^Project chart file missing: (.+)$/);
	if (missingProjectChart) {
		return i18n.t("error.projectChartMissing", { file: missingProjectChart[1] });
	}
	if (/project\.sviber|sviber-project\.json|project manifest/i.test(message)) {
		return i18n.t("error.projectManifestMissing");
	}
	if (/must contain a music file/i.test(message)) {
		return i18n.t("error.levelMusicRequired");
	}
	if (/Clipboard access is unavailable/i.test(message)) {
		return i18n.t("error.clipboardUnavailable");
	}
	if (error instanceof SyntaxError) {
		return i18n.t("error.invalidJson");
	}
	return i18n.t("error.unknown");
}

export function localizedImportWarning(warning) {
	const message = String(warning);
	let match;
	if (message === "Chart filters are not editable in sviber and were omitted") {
		return i18n.t("warning.filtersOmitted");
	}
	if ((match = message.match(/^Ignored malformed event at index (\d+)$/))) {
		return i18n.t("warning.malformedEvent", { index: match[1] });
	}
	if ((match = message.match(/^Ignored unsupported event type (.+) at index (\d+)$/))) {
		return i18n.t("warning.unsupportedEvent", { type: match[1], index: match[2] });
	}
	if ((match = message.match(/^Only the first flick angle was imported at index (\d+)$/))) {
		return i18n.t("warning.flickAngle", { index: match[1] });
	}
	if ((match = message.match(/^The bgNote tip point was omitted at index (\d+)$/))) {
		return i18n.t("warning.bgNoteTipPoint", { index: match[1] });
	}
	if ((match = message.match(/^Visual-only data was omitted from event at index (\d+)$/))) {
		return i18n.t("warning.visualData", { index: match[1] });
	}
	if ((match = message.match(/^Tip point (.+) has no placeholder; default spawn settings were used$/))) {
		return i18n.t("warning.missingPlaceholder", { id: match[1] });
	}
	return i18n.t("warning.generic");
}

export function metadataFields() {
	return [
		{ id: "title", type: "text", labelKey: "field.title" },
		{ id: "artist", type: "text", labelKey: "field.artist" },
		{ id: "charter", type: "text", labelKey: "field.charter" },
		{ id: "difficultyName", type: "text", labelKey: "field.difficultyName" },
		{ id: "difficultyColor", type: "color", labelKey: "field.difficultyColor", required: true },
		{ id: "difficulty", type: "text", labelKey: "field.difficulty" },
		{ id: "difficultySup", type: "text", labelKey: "field.difficultySup" },
		{ id: "offset", type: "number", labelKey: "field.offset", step: "any" },
		{ id: "initialBpm", type: "number", labelKey: "field.initialBpm", min: 0.001, positive: true, step: "any" },
	];
}

function dialogControlElement(entry) {
	return entry?.control?.element;
}

function dialogEventTargetsField(dialogState, fieldId) {
	const entry = dialogState?.entries?.find(item => item.field.id === fieldId);
	const element = dialogControlElement(entry);
	const target = dialogState?.event?.target;
	return Boolean(element && (element === target || element.contains?.(target)));
}

// Opening a form can fire `input` as the browser populates or autofills fields. Those events
// have no `inputType`, or use `insertReplacementText`. Charter memory and the difficulty
// color listener must wait for a real edit in the matching field.
export function isUserFieldEdit(dialogState, fieldId) {
	const event = dialogState?.event;
	if (event?.type !== "input" || !event.inputType || event.inputType === "insertReplacementText") {
		return false;
	}
	return dialogEventTargetsField(dialogState, fieldId);
}

export function trackDialogFieldEdits(fieldIds, onChange) {
	const edited = new Set();
	return {
		onChange(values, dialogState) {
			for (const id of fieldIds) {
				if (isUserFieldEdit(dialogState, id)) {
					edited.add(id);
				}
			}
			return onChange?.(values, dialogState);
		},
		userEdited(id) {
			return edited.has(id);
		},
	};
}

export function applyPresetDifficultyColor(values, dialogState) {
	if (!isUserFieldEdit(dialogState, "difficultyName")) {
		return;
	}
	const preset = DIFFICULTY_COLORS[String(values.difficultyName || "").toLowerCase()];
	if (!preset) {
		return;
	}
	const entry = dialogState.entries.find(item => item.field.id === "difficultyColor");
	const element = entry?.control?.element;
	let input = element?.querySelector?.('input[type="color"]');
	if (element?.matches?.('input[type="color"]')) {
		input = element;
	}
	if (input && input.value !== preset) {
		input.value = preset;
		dialogState.refresh();
	}
}
