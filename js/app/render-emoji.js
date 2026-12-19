import { walkEvents } from "../core/grouping.js";

const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}|\u20e3/u;
const clusters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Keep ZWJ, flag, keycap and skin-tone sequences intact. Bare text symbols such as © and
// digits do not opt in to emoji presentation. VS15 explicitly requests a monochrome glyph.
export function collectRenderEmoji(model, kind, options) {
	const sizes = new Map();
	const scale = Math.min(options.width / 250, options.height / 150);
	function collect(text, size) {
		if (!text || !emoji.test(text)) {
			return;
		}
		const pixels = Math.max(64, Math.ceil(size));
		for (const { segment } of clusters.segment(text)) {
			if (!/\p{Emoji_Presentation}|\u20e3|\p{Extended_Pictographic}[\ufe0e\ufe0f]/u.test(segment)) {
				continue;
			}
			if ((sizes.get(segment) ?? 0) < pixels) {
				sizes.set(segment, pixels);
			}
		}
	}
	const metadataSize = options.height / 5;
	for (const text of Object.values(model.metadata)) {
		if (typeof text === "string") {
			collect(text, metadataSize);
		}
	}
	collect(options.nickname, metadataSize);
	if (kind === "video") {
		const active = new Set(model.channels.filter(channel => channel.active !== false).map(channel => channel.id));
		walkEvents(model.events, event => {
			if (event.type !== "comment" && event.active !== false && active.has(event.channel)) {
				// A hit can stretch the note label to three times its resting size.
				collect(event.text, (event.type === "bigText" ? 125 : 37.5) * scale);
			}
		});
	}
	return sizes;
}

