import { clampDevicePixelRatio } from "./pixi-surface.js";
import { SUNNIESNOW_SKIN, sunniesnowNoteRadius, sunniesnowNoteTextColor } from "./stage-helpers.js";

const EMOJI_TEXT = /[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u20E3]/u;
const SYSTEM_EMOJI = /^[\p{Emoji_Presentation}\u200D\uFE0F]+$/u;
const BIG_TEXT_COLOR = "rgba(255,255,255,0.8)";
const NOTE_TEXT = {
	family: "'Sviber Note', 'Noto Sans Math', sans-serif",
	width: 1.5,
	emoji: new Map(),
	limit: 16,
	maxPixels: 256,
};
const BIG_TEXT = {
	family: "'Sviber Big Text', 'YujiBoku', 'Noto Sans Math', 'Noto Sans CJK TC', sans-serif",
	width: 2,
	emoji: new Map(),
	limit: 2,
	maxPixels: 512,
};

function discardSprite(cache, key) {
	cache.get(key).bitmap.close?.();
	cache.delete(key);
}

globalThis.document?.fonts?.addEventListener("loadingdone", () => {
	for (const { emoji } of [NOTE_TEXT, BIG_TEXT]) {
		for (const [key, sprite] of emoji) {
			if (!sprite.systemEmoji) {
				discardSprite(emoji, key);
			}
		}
	}
});

function paintText(context, text, size, style, color, outline, family = style.family) {
	context.font = `${size}px ${family}`;
	const measured = context.measureText(text).width;
	const fontSize = size * Math.min(1, (size * style.width) / Math.max(measured, 1));
	context.font = `${fontSize}px ${family}`;
	context.textAlign = "center";
	context.textBaseline = "middle";
	if (outline) {
		context.strokeStyle = "rgba(0,0,0,0.82)";
		context.lineWidth = Math.max(1, fontSize / 7);
		context.lineJoin = "round";
		context.strokeText(text, 0, 0);
	}
	context.fillStyle = color;
	context.fillText(text, 0, 0);
}

function spriteCanvas(side) {
	if (typeof OffscreenCanvas === "function") {
		return new OffscreenCanvas(side, side);
	}
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = side;
	return canvas;
}

// Rasterize at a fixed resolution per zoom level, never at the current animation scale.
// Keep the playfield-sized backgrounds separate so they cannot evict the smaller note glyphs.
function emojiSprite(event, size, style, color, outline) {
	const peakScale = style === BIG_TEXT ? 1 : event.type === "bgNote" ? 1.5 : 3;
	const resolution = peakScale * clampDevicePixelRatio(globalThis.devicePixelRatio);
	const pixels = Math.min(style.maxPixels, Math.ceil(size * resolution));
	const text = event.text;
	const key = `${pixels}:${color}:${outline ? 1 : 0}:${text}`;
	const cache = style.emoji;
	const cached = cache.get(key);
	if (cached) {
		return cached;
	}
	// Leave room for glyph overhang and selection outlines beyond the fitted advance.
	const half = Math.ceil(pixels * (style.width + 0.5) / 2);
	const canvas = spriteCanvas(half * 2);
	const glyph = canvas.getContext("2d");
	glyph.translate(half, half);
	// Standalone emoji use the system color font. Mixed lyrics still need the chart fonts.
	const systemEmoji = SYSTEM_EMOJI.test(text);
	paintText(glyph, text, pixels, style, color, outline, systemEmoji ? "sans-serif" : style.family);
	const bitmap = canvas.transferToImageBitmap?.() ?? canvas;
	const sprite = { bitmap, extent: half / pixels, systemEmoji };
	if (cache.size >= style.limit) {
		discardSprite(cache, cache.keys().next().value);
	}
	cache.set(key, sprite);
	return sprite;
}

// Materialize the first glyph of each size class when opening a chart. Otherwise Chromium can
// defer the expensive first large color-font rasterization until the background starts fading in.
export function prepareStageEmoji(index, scale) {
	const pattern = index.patternRecords.find(({ event }) => event.type === "bigText" && EMOJI_TEXT.test(event.text));
	if (pattern) {
		emojiSprite(pattern.event, SUNNIESNOW_SKIN.noteRadius * 10 * scale, BIG_TEXT, BIG_TEXT_COLOR, false);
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

export function drawStageText(context, event, size, color = BIG_TEXT_COLOR, outline = false) {
	const text = String(event.text || "");
	if (!text) {
		return;
	}
	const style = event.type === "bigText" ? BIG_TEXT : NOTE_TEXT;
	if (!EMOJI_TEXT.test(text)) {
		paintText(context, text, size, style, color, outline);
		return;
	}
	const sprite = emojiSprite(event, size, style, color, outline);
	const extent = sprite.extent * size;
	context.drawImage(sprite.bitmap, -extent, -extent, extent * 2, extent * 2);
}
