export function paintText(context, text, size, width, family, color, outline, bold = false) {
	const weight = bold ? "bold " : "";
	context.font = `${weight}${size}px ${family}`;
	const measured = context.measureText(text).width;
	const fontSize = size * Math.min(1, (size * width) / Math.max(measured, 1));
	context.font = `${weight}${fontSize}px ${family}`;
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

export function rasterize({ side, pixels, text, width, family, color, outline, bold, fit }) {
	let canvas;
	if (typeof OffscreenCanvas === "function") {
		canvas = new OffscreenCanvas(side, side);
	} else {
		canvas = document.createElement("canvas");
		canvas.width = canvas.height = side;
	}
	// Keep cold glyph rasterization off the GPU queue that presents the stage.
	const glyph = canvas.getContext("2d", { willReadFrequently: true });
	glyph.translate(side / 2, side / 2);
	if (fit !== undefined) {
		// Already fitted by the stage using the same font metrics as the other lines.
		glyph.font = `${pixels * fit}px ${family}`;
		glyph.textAlign = "center";
		glyph.textBaseline = "alphabetic";
		glyph.fillStyle = color;
		glyph.fillText(text, 0, 0);
	} else {
		paintText(glyph, text, pixels, width, family, color, outline, bold);
	}
	return canvas.transferToImageBitmap?.() ?? canvas;
}

function paintInWorker({ data }) {
	const bitmap = rasterize(data);
	self.postMessage(bitmap, [bitmap]);
}

function startWorker() {
	// NW.js opens the editor on file:, where module workers cannot fetch their entry file.
	// Only these static, self-contained functions go into the Blob; chart text is sent as data.
	const source = `${paintText}\n${rasterize}\nself.onmessage = ${paintInWorker};`;
	const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
	try {
		return new Worker(url, { name: "sviber-emoji" });
	} finally {
		URL.revokeObjectURL(url);
	}
}

// Keep at most one transferred bitmap in flight. Seeking replaces the queue rather than
// making the next section wait behind every glyph in the abandoned one.
let worker;
let busy = false;
let idlePending = false;
const background = [];
const local = [];

function takeNext(queue) {
	while (queue.length) {
		const job = queue.pop();
		if (!job.cache.entries.has(job.request.key)) {
			return job;
		}
	}
	return null;
}

function scheduleLocal() {
	if (idlePending || !local.length) {
		return;
	}
	idlePending = true;
	const paint = () => {
		idlePending = false;
		const job = takeNext(local);
		if (job) {
			job.cache.put(job.request, rasterize(job.request));
			scheduleLocal();
		}
	};
	if (globalThis.requestIdleCallback) {
		globalThis.requestIdleCallback(paint, { timeout: 100 });
	} else {
		setTimeout(paint, 16);
	}
}

function sendNext() {
	if (busy) {
		return;
	}
	const job = takeNext(background);
	if (!job) {
		return;
	}
	const { request, cache } = job;
	busy = true;
	worker.onmessage = ({ data: bitmap }) => {
		busy = false;
		if (cache.window.get(request.key)?.side === request.side && !cache.entries.has(request.key)) {
			cache.put(request, bitmap);
		} else {
			bitmap.close();
		}
		sendNext();
	};
	worker.onerror = event => {
		event.preventDefault();
		worker.terminate();
		worker = null;
		busy = false;
		for (const pending of background) {
			local.push(pending);
		}
		background.length = 0;
		const current = cache.window.get(request.key);
		if (current) {
			local.push({ cache, request: current });
		}
		scheduleLocal();
	};
	worker.postMessage(request);
}

export function prefetchEmoji(jobs) {
	local.length = 0;
	background.length = 0;
	for (let i = jobs.length - 1; i >= 0; i--) {
		const job = jobs[i];
		// Worker font sets do not inherit the page's @font-face rules for mixed lyrics.
		if (job.request.systemEmoji && worker === undefined) {
			worker = null;
			if (typeof Worker === "function" && typeof OffscreenCanvas === "function") {
				try {
					worker = startWorker();
				} catch (error) {
					console.warn("Preparing emoji on the main thread instead.", error);
				}
			}
		}
		const queue = job.request.systemEmoji && worker ? background : local;
		queue.push(job);
	}
	sendNext();
	scheduleLocal();
}
