// Reserve room for the playback window before starting any background work. Retain other
// sprites in last-used order so short loops and backwards seeks can still hit the cache.
export class EmojiCache {
	constructor(byteLimit) {
		this.byteLimit = byteLimit;
		this.bytes = 0;
		this.entries = new Map();
		this.window = new Map();
	}

	get(key) {
		const sprite = this.entries.get(key);
		if (sprite) {
			this.entries.delete(key);
			this.entries.set(key, sprite);
		}
		return sprite;
	}

	discard(key) {
		const sprite = this.entries.get(key);
		this.bytes -= sprite.bytes;
		sprite.bitmap.close?.();
		this.entries.delete(key);
	}

	invalidateFonts() {
		for (const [key, sprite] of this.entries) {
			if (!sprite.systemEmoji) {
				this.discard(key);
			}
		}
	}

	shrink(request) {
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = request.side;
		canvas.getContext("2d").drawImage(this.entries.get(request.key).bitmap, 0, 0, request.side, request.side);
		this.discard(request.key);
		this.put(request, canvas);
	}

	plan(requests) {
		this.window.clear();
		let remaining = this.byteLimit;
		for (const request of requests) {
			const bytes = this.entries.get(request.key)?.bytes ?? request.side ** 2 * 4;
			if (bytes <= remaining) {
				remaining -= bytes;
				this.window.set(request.key, request);
			}
		}
	}

	put(request, bitmap) {
		const bytes = bitmap.width * bitmap.height * 4;
		const extent = bitmap.width / (2 * request.pixels);
		const sprite = { bitmap, bytes, extent, systemEmoji: request.systemEmoji };
		if (this.bytes + bytes > this.byteLimit) {
			for (const key of this.entries.keys()) {
				if (!this.window.has(key)) {
					this.discard(key);
					if (this.bytes + bytes <= this.byteLimit) {
						break;
					}
				}
			}
		}
		// A live edit or a seek can demand an unplanned sprite before the next window update.
		while (this.bytes + bytes > this.byteLimit) {
			this.discard(this.entries.keys().next().value);
		}
		this.entries.set(request.key, sprite);
		this.bytes += bytes;
		return sprite;
	}
}
