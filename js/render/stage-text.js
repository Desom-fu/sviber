import { clampDevicePixelRatio } from "./pixi-surface.js";
import { lowerBound } from "./interval-index.js";
import { HUD_FONT_FAMILY } from "./stage-hud.js";
import { SUNNIESNOW_SKIN, selectionTintFor, sunniesnowNoteRadius, sunniesnowNoteTextColor } from "./stage-helpers.js";
import { EmojiCache } from "./emoji-cache.js";
import { paintText, prefetchEmoji, rasterize } from "./emoji-raster.js";

const EMOJI_TEXT = /[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u20E3]/u;
const SYSTEM_EMOJI = /^(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|[0-9#*]\uFE0F?\u20E3|[\u200D\uFE0F\u{E0020}-\u{E007F}])+$/u;
const BIG_TEXT_COLOR = "rgba(255,255,255,0.8)";
const NOTE_TEXT = {
	family: "'Sviber Note', 'Noto Sans Math', sans-serif",
	width: 1.5,
	cache: new EmojiCache(64 * 1024 * 1024),
	maxPixels: 256,
};
const BIG_TEXT = {
	family: "'Sviber Big Text', 'YujiBoku', 'Noto Sans Math', 'Noto Sans CJK TC', sans-serif",
	width: 2,
	cache: new EmojiCache(32 * 1024 * 1024),
	maxPixels: 512,
};
const ICON_TEXT = { family: HUD_FONT_FAMILY, width: 3, cache: new EmojiCache(8 * 1024 * 1024) };
const HIT = { phase: "fadingOut" };
const LOOKAHEAD = 3;
const bigTextLayouts = new Map();
let bigTextMeasure;

globalThis.document?.fonts?.addEventListener("loadingdone", () => {
	bigTextLayouts.clear();
	NOTE_TEXT.cache.invalidateFonts();
	BIG_TEXT.cache.invalidateFonts();
	ICON_TEXT.cache.invalidateFonts();
});

function iconPixels(size) {
	return Math.min(32, Math.ceil(size * clampDevicePixelRatio(globalThis.devicePixelRatio)));
}

function iconRequest(key, pixels, text) {
	const request = spriteRequest(key, pixels, ICON_TEXT, iconLabel(text), "#111417", false);
	request.bold = true;
	return request;
}

// The timeline and scroll view show the same small labels at different times. Share the
// raster rather than running font fallback again when a dense row scrolls into view.
export function drawIconEmoji(context, text, size, x, y) {
	if (!EMOJI_TEXT.test(text)) {
		return false;
	}
	const pixels = iconPixels(size);
	const key = `${pixels}:${text}`;
	const cache = ICON_TEXT.cache;
	let sprite = cache.get(key);
	if (!sprite) {
		const request = iconRequest(key, pixels, text);
		sprite = cache.put(request, rasterize(request));
	}
	const extent = sprite.extent * size;
	context.drawImage(sprite.bitmap, x - extent, y - extent, extent * 2, extent * 2);
	return true;
}

// Preserve the three-code-unit preview without cutting through a skin tone or ZWJ sequence.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function iconLabel(text) {
	if (text.length <= 3) {
		return text;
	}
	const { index, segment } = graphemes.segment(text).containing(2);
	return text.slice(0, index + segment.length);
}

function pixelSize(event, size, style) {
	const peakScale = style === BIG_TEXT ? 1 : event.type === "bgNote" ? 1.5 : 3;
	const resolution = peakScale * clampDevicePixelRatio(globalThis.devicePixelRatio);
	return Math.min(style.maxPixels, Math.ceil(size * resolution));
}

function spriteKey(pixels, color, outline, event) {
	return `${pixels}:${color}:${outline ? 1 : 0}:${event.fit ?? 1}:${event.text}`;
}

function spriteRequest(key, pixels, style, text, color, outline, fit) {
	const systemEmoji = SYSTEM_EMOJI.test(text);
	const family = systemEmoji ? "sans-serif" : style.family;
	const width = style.width;
	const side = Math.ceil(pixels * (width + 0.5) / 2) * 2;
	return { key, pixels, text, color, outline, systemEmoji, family, width, side, fit };
}

function emojiSprite(event, size, style, color, outline) {
	const pixels = pixelSize(event, size, style);
	const key = spriteKey(pixels, color, outline, event);
	const cache = style.cache;
	const cached = cache.get(key);
	if (cached) {
		return cached;
	}
	// A direct seek or live edit may arrive before the worker. Never skip a visible glyph.
	const request = cache.window.get(key) ?? spriteRequest(key, pixels, style, event.text, color, outline, event.fit);
	return cache.put(request, rasterize(request));
}

// UiBigText anchors a Pixi.Text at (0.5, 0.5). Pixi fits the widest line first, then
// centers the font's line box, not the em box used by Canvas textBaseline = "middle".
function bigTextLayout(text, size) {
	const key = `${size}:${text}`;
	const cached = bigTextLayouts.get(key);
	if (cached) {
		return cached;
	}
	bigTextMeasure ??= document.createElement("canvas").getContext("2d");
	const context = bigTextMeasure;
	context.font = `${size}px ${BIG_TEXT.family}`;
	const lines = text.split(/\r\n?|\n/).map(value => ({ type: "bigText", text: value }));
	let width = 0;
	for (const line of lines) {
		width = Math.max(width, measureLine(context, line));
	}
	const fit = Math.min(1, (size * BIG_TEXT.width) / Math.max(width, 1));
	const fontSize = size * fit;
	context.font = `${fontSize}px ${BIG_TEXT.family}`;
	for (const line of lines) {
		// Fit the glyphs, not the bitmap: long lines still occupy the entire playfield width.
		line.fit = fit;
		if (fit !== 1) {
			measureLine(context, line);
		}
	}
	// CanvasTextMetrics.measureFont uses this fixed probe, even for emoji or CJK-only text.
	const probe = context.measureText("|ÉqÅM");
	const ascent = probe.actualBoundingBoxAscent ?? 0;
	const height = ascent + (probe.actualBoundingBoxDescent ?? 0);
	const lineHeight = height || fontSize;
	const baseline = (height ? ascent : fontSize) - lines.length * lineHeight / 2;
	const layout = { lines, fontSize, lineHeight, baseline };
	if (bigTextLayouts.size >= 32) {
		bigTextLayouts.delete(bigTextLayouts.keys().next().value);
	}
	bigTextLayouts.set(key, layout);
	return layout;
}

function measureLine(context, line) {
	const metrics = context.measureText(line.text);
	const ink = (metrics.actualBoundingBoxLeft ?? 0) + (metrics.actualBoundingBoxRight ?? 0);
	const width = Math.max(metrics.width, ink);
	line.x = (metrics.width - width) / 2;
	return width;
}

function drawBigText(context, text, size, color) {
	const { lines, fontSize, lineHeight, baseline } = bigTextLayout(text, size);
	context.textAlign = "center";
	context.textBaseline = "alphabetic";
	context.fillStyle = color;
	context.font = `${fontSize}px ${BIG_TEXT.family}`;
	let y = baseline;
	for (const line of lines) {
		if (EMOJI_TEXT.test(line.text)) {
			// The worker does not have the chart fonts. Its bitmap origin is the alphabetic
			// baseline; positioning stays here so font loads and zoom affect both paths alike.
			const sprite = emojiSprite(line, size, BIG_TEXT, color, false);
			const extent = sprite.extent * size;
			context.drawImage(sprite.bitmap, line.x - extent, y - extent, extent * 2, extent * 2);
		} else {
			context.fillText(line.text, line.x, y);
		}
		y += lineHeight;
	}
}

// Warm the first color-font raster of each size class on chart load, even for a distant event.
export function prepareStageEmoji(index, scale) {
	const pattern = index.patternRecords.find(({ event }) => event.type === "bigText" && EMOJI_TEXT.test(event.text));
	if (pattern) {
		const size = SUNNIESNOW_SKIN.noteRadius * 10 * scale;
		const layout = bigTextLayout(pattern.event.text, size);
		const line = layout.lines.find(item => EMOJI_TEXT.test(item.text));
		emojiSprite(line, size, BIG_TEXT, BIG_TEXT_COLOR, false);
	}
	const pending = new Set(["note", "bgNote"]);
	for (const { event } of index.scrollRecords) {
		if (!event.text || !EMOJI_TEXT.test(event.text)) {
			continue;
		}
		if (pending.delete(event.type === "bgNote" ? "bgNote" : "note")) {
			const size = sunniesnowNoteRadius(event.type) * scale;
			emojiSprite(event, size, NOTE_TEXT, sunniesnowNoteTextColor(event), false);
			if (!pending.size) {
				break;
			}
		}
	}
}

function want(requests, distance, event, size, style, color, outline) {
	const pixels = pixelSize(event, size, style);
	const key = spriteKey(pixels, color, outline, event);
	const existing = requests.get(key);
	if (existing) {
		existing.distance = Math.min(distance, existing.distance);
	} else {
		const request = spriteRequest(key, pixels, style, event.text, color, outline, event.fit);
		request.distance = distance;
		requests.set(key, request);
	}
}

function planNotes(index, scale, now, showBackground) {
	const requests = new Map();
	const records = index.movableIndex.query(now - LOOKAHEAD, now + LOOKAHEAD);
	for (const { event, visibleStart, visibleEnd, end } of records) {
		if (!event.text || !EMOJI_TEXT.test(event.text) || (!showBackground && event.type === "bgNote")) {
			continue;
		}
		const size = sunniesnowNoteRadius(event.type) * scale;
		const selected = index.isEventSelected(event);
		const distance = Math.max(0, visibleStart - now, now - end);
		want(requests, distance, event, size, NOTE_TEXT, sunniesnowNoteTextColor(event), selected);
		if (event.type !== "bgNote" && Math.abs(end - now) <= LOOKAHEAD + SUNNIESNOW_SKIN.noteFadeOutDuration) {
			const hitDistance = Math.max(0, end - now, now - visibleEnd);
			want(requests, hitDistance, event, size, NOTE_TEXT, sunniesnowNoteTextColor(event, HIT), selected);
		}
	}
	// Many simultaneous notes can need more memory at peak zoom than the entire cache.
	// Fit new rasters to the available area, keeping the logical size and cache key stable.
	const cache = NOTE_TEXT.cache;
	if (!requests.size) {
		return requests;
	}
	const pixels = Math.max(1, Math.floor(Math.sqrt(cache.byteLimit / requests.size) / 4));
	let bytes = 0;
	for (const request of requests.values()) {
		if (request.pixels > pixels) {
			request.pixels = pixels;
			request.side = pixels * 2;
		}
		bytes += cache.entries.get(request.key)?.bytes ?? request.side ** 2 * 4;
	}
	// An earlier, sparser window may already have warmed some larger textures. Shrink only
	// as many as needed, before they could evict the rest of the currently visible notes.
	if (bytes > cache.byteLimit) {
		for (const request of requests.values()) {
			const sprite = cache.entries.get(request.key);
			if (sprite && sprite.bitmap.width > request.side) {
				bytes -= sprite.bytes - request.side ** 2 * 4;
				cache.shrink(request);
				if (bytes <= cache.byteLimit) {
					break;
				}
			}
		}
	}
	return requests;
}

function planPatterns(index, scale, now, showBackground) {
	const requests = new Map();
	if (!showBackground) {
		return requests;
	}
	const records = index.patternRecords;
	const fade = SUNNIESNOW_SKIN.patternFadeDuration;
	const first = Math.max(0, lowerBound(records, now - LOOKAHEAD - fade, "start") - 1);
	for (let i = first; i < records.length && records[i].start <= now + LOOKAHEAD + fade; i++) {
		const { event, start, end } = records[i];
		if (event.type !== "bigText" || !EMOJI_TEXT.test(event.text) || end + fade < now - LOOKAHEAD) {
			continue;
		}
		const color = event.selected ? selectionTintFor(event) : BIG_TEXT_COLOR;
		const until = Math.min(end + fade, (records[i + 1]?.start ?? Infinity) - fade);
		const distance = Math.max(0, start - fade - now, now - until);
		const size = SUNNIESNOW_SKIN.noteRadius * 10 * scale;
		const layout = bigTextLayout(event.text, size);
		for (const line of layout.lines) {
			if (EMOJI_TEXT.test(line.text)) {
				want(requests, distance, line, size, BIG_TEXT, color, false);
			}
		}
	}
	return requests;
}

// Timeline follow can reveal a whole row well before the stage needs it. Visit the margins
// of the visible range, not the full timeline (which may be zoomed out to the entire song).
function planIcons(index, now, iconSize) {
	const requests = new Map();
	const editor = index.project.editor;
	const records = index.scrollRecords;
	const pixels = iconPixels(Math.max(6, iconSize));
	for (const edge of [editor.visibleRangeBeginning, now, editor.visibleRangeEnd]) {
		const first = lowerBound(records, edge - LOOKAHEAD, "start");
		for (let i = first; i < records.length && records[i].start <= edge + LOOKAHEAD; i++) {
			const { event, start } = records[i];
			if (!event.text || !EMOJI_TEXT.test(event.text)) {
				continue;
			}
			if (editor.showBgEventsInTimeline === false && event.type === "bgNote") {
				continue;
			}
			const key = `${pixels}:${event.text}`;
			const distance = Math.abs(start - edge);
			const existing = requests.get(key);
			if (existing) {
				existing.distance = Math.min(existing.distance, distance);
			} else {
				const request = iconRequest(key, pixels, event.text);
				request.distance = distance;
				requests.set(key, request);
			}
		}
	}
	return requests;
}

function nearest(a, b) {
	return a.distance - b.distance;
}

// Only inspect the time index on a window shift, zoom, or edit. Looking in both directions
// also warms reverse playback, loop returns and small backwards seeks.
export function updateStageEmoji(index, scale, now, showBackground, iconSize) {
	const jobs = [];
	function enqueue({ cache }, requests) {
		cache.plan([...requests.values()].sort(nearest));
		for (const request of cache.window.values()) {
			if (!cache.entries.has(request.key)) {
				jobs.push({ cache, request });
			}
		}
	}
	enqueue(NOTE_TEXT, planNotes(index, scale, now, showBackground));
	enqueue(BIG_TEXT, planPatterns(index, scale, now, showBackground));
	enqueue(ICON_TEXT, planIcons(index, now, iconSize));
	jobs.sort((a, b) => nearest(a.request, b.request));
	prefetchEmoji(jobs);
}

export function drawStageText(context, event, size, color = BIG_TEXT_COLOR, outline = false) {
	const text = String(event.text || "");
	if (!text) {
		return;
	}
	if (event.type === "bigText") {
		drawBigText(context, text, size, color);
		return;
	}
	if (!EMOJI_TEXT.test(text)) {
		paintText(context, text, size, NOTE_TEXT.width, NOTE_TEXT.family, color, outline);
		return;
	}
	const sprite = emojiSprite(event, size, NOTE_TEXT, color, outline);
	const extent = sprite.extent * size;
	context.drawImage(sprite.bitmap, -extent, -extent, extent * 2, extent * 2);
}
