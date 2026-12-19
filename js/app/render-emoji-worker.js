import { createCanvas, createImageData } from "canvas";
import { CanvasTextGenerator, CanvasTextMetrics } from "@pixi/node";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sviberAppRoot } from "./render-runtime.js";

// Pango may select a low-resolution system bitmap, or lose color even with a COLRv1
// font registered. Shape the complete cluster with Skia, including ZWJ and modifiers.
function shape(kit, fonts, text, pixels) {
	const mono = text.includes("\ufe0e");
	const family = mono ? "Noto Emoji" : "Noto Color Emoji";
	const style = new kit.ParagraphStyle({ textStyle: {
		fontFamilies: [family], fontSize: pixels, color: kit.WHITE,
	} });
	const builder = kit.ParagraphBuilder.MakeFromFontProvider(style, fonts);
	try {
		builder.addText(mono ? text.replaceAll("\ufe0e", "") : text);
		const paragraph = builder.build();
		paragraph.layout(pixels * 4);
		return paragraph;
	} finally {
		builder.delete();
	}
}

function rasterize(kit, paragraph) {
	const width = Math.ceil(paragraph.getLongestLine());
	const height = Math.ceil(paragraph.getHeight());
	const surface = kit.MakeSurface(width, height);
	if (!surface) {
		throw new Error(`Unable to allocate ${width}x${height} emoji texture`);
	}
	try {
		const canvas = surface.getCanvas();
		canvas.clear(kit.TRANSPARENT);
		canvas.drawParagraph(paragraph, 0, 0);
		const pixels = canvas.readPixels(0, 0, {
			width, height, colorType: kit.ColorType.RGBA_8888,
			alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,
		});
		const image = createCanvas(width, height);
		const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength);
		image.getContext("2d").putImageData(createImageData(data, width, height), 0, 0);
		return image;
	} finally {
		surface.dispose();
	}
}

function loadFont(fonts, directory, file, family) {
	const bundled = directory ? path.join(directory, file) : "";
	const cached = path.join(sviberAppRoot(), "node_modules", ".cache", "sviber", "fonts", file);
	fonts.registerFont(readFileSync(bundled && existsSync(bundled) ? bundled : cached), family);
}

function shapeGlyphs(kit, fonts, entries, directory) {
	if (entries.some(([text]) => !text.includes("\ufe0e"))) {
		loadFont(fonts, directory, "NotoColorEmoji-Regular.ttf", "Noto Color Emoji");
	}
	if (entries.some(([text]) => text.includes("\ufe0e"))) {
		loadFont(fonts, directory, "NotoEmoji-Variable.ttf", "Noto Emoji");
	}
	const glyphs = new Map();
	for (const [text, size] of entries) {
		const paragraph = shape(kit, fonts, text, size);
		try {
			// Preserve the native fallback for glyphs newer than the bundled font.
			if (!paragraph.unresolvedCodepoints().length && paragraph.getLongestLine() > 0) {
				glyphs.set(text, { text, size, advance: paragraph.getLongestLine() / size });
			}
		} finally {
			paragraph.delete();
		}
	}
	return glyphs;
}

// Pixi retains finished text textures. Bound the extra working set of decoded glyphs.
function imageLoader(kit, fonts) {
	const images = new Map();
	let bytes = 0;
	return glyph => {
		if (images.has(glyph)) {
			return images.get(glyph);
		}
		const paragraph = shape(kit, fonts, glyph.text, glyph.size);
		try {
			const image = rasterize(kit, paragraph);
			bytes += image.width * image.height * 4;
			for (const [key, old] of images) {
				if (bytes <= 32 * 1024 * 1024) {
					break;
				}
				bytes -= old.width * old.height * 4;
				images.delete(key);
			}
			images.set(glyph, image);
			return image;
		} finally {
			paragraph.delete();
		}
	};
}

function splitRuns(text, glyphs, segmenter) {
	if (!/\p{Emoji_Presentation}|\p{Extended_Pictographic}|\u20e3/u.test(text)) {
		return null;
	}
	const runs = [];
	let from = 0;
	for (const { index, segment } of segmenter.segment(text)) {
		const glyph = glyphs.get(segment);
		if (!glyph) {
			continue;
		}
		if (from < index) {
			runs.push(text.slice(from, index));
		}
		runs.push(glyph);
		from = index + segment.length;
	}
	if (!runs.length) {
		return null;
	}
	if (from < text.length) {
		runs.push(text.slice(from));
	}
	return runs;
}

// Keep Pixi's normal layout, line boxes, anchors and animation. Its measurement and draw
// passes must use the same advance for a substituted cluster, including mixed lyrics.
function installEmojiRuns(game, glyphs, imageFor) {
	const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
	const measure = CanvasTextMetrics._measureText;
	const draw = CanvasTextGenerator._drawLetterSpacing;
	CanvasTextMetrics._measureText = function (text, spacing, context) {
		const runs = splitRuns(text, glyphs, segmenter);
		if (!runs) {
			return measure.call(this, text, spacing, context);
		}
		const size = Number.parseFloat(context.font.match(/[\d.]+px/)[0]);
		let width = 0;
		for (const run of runs) {
			width += typeof run === "string" ? measure.call(this, run, spacing, context) : run.advance * size;
		}
		return width;
	};
	CanvasTextGenerator._drawLetterSpacing = function (text, style, surface, x, y, stroke, wordSpacing) {
		const runs = splitRuns(text, glyphs, segmenter);
		if (!runs) {
			return draw.call(this, text, style, surface, x, y, stroke, wordSpacing);
		}
		const { context } = surface;
		const { ascent, descent } = CanvasTextMetrics.measureFont(context.font);
		for (const run of runs) {
			if (typeof run === "string") {
				draw.call(this, run, style, surface, x, y, stroke, wordSpacing);
				x += measure.call(CanvasTextMetrics, run, style.letterSpacing, context);
				continue;
			}
			const advance = run.advance * style.fontSize;
			if (!stroke) {
				const image = imageFor(run);
				const scale = Math.min(advance / image.width, (ascent + descent) / image.height);
				const width = image.width * scale;
				const height = image.height * scale;
				context.drawImage(image, x + (advance - width) / 2, y + (descent - ascent - height) / 2, width, height);
			}
			x += advance;
		}
	};
	const originals = new Map();
	for (const type of [game.UiTap, game.UiFlick, game.UiHold, game.UiBgNote]) {
		const create = type.prototype.createText;
		originals.set(type, create);
		type.prototype.createText = function () {
			const label = create.call(this);
			if (splitRuns(label.text, glyphs, segmenter)) {
				label.resolution = type === game.UiBgNote ? 1.5 : 3;
			}
			return label;
		};
	}
	return () => {
		CanvasTextMetrics._measureText = measure;
		CanvasTextGenerator._drawLetterSpacing = draw;
		for (const [type, create] of originals) {
			type.prototype.createText = create;
		}
	};
}

export async function runWithRecordEmoji(game, entries, directory, render) {
	if (!entries?.length) {
		return render();
	}
	const { default: init } = await import("canvaskit-wasm");
	const kit = await init();
	const fonts = kit.TypefaceFontProvider.Make();
	let restore;
	try {
		const glyphs = shapeGlyphs(kit, fonts, entries, directory);
		restore = installEmojiRuns(game, glyphs, imageLoader(kit, fonts));
		return await render();
	} finally {
		restore?.();
		fonts.delete();
	}
}
