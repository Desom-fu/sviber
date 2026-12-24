import { MESSAGES, SUPPORTED_LANGUAGES, normalizeLanguage } from "../ui/i18n.js";
import { loadMonaco } from "../macro/macro-monaco-loader.js";
import { FileManager, needsDisplayTextFile } from "../platform/platform.js";
import { rememberNwWindow } from "../platform/window-bounds.js";
import { DEFAULT_PREFERENCES, loadPreferences, storePreferences } from "../app/app-helpers.js";
import { ReadmeDocument } from "./readme-document.js";
import { appendMnemonic } from "../ui/ui-shared.js";

function preferredLanguage() {
	const query = new URLSearchParams(location.search).get("lang");
	if (SUPPORTED_LANGUAGES.includes(query)) {
		return query;
	}
	try {
		const stored = JSON.parse(localStorage.getItem("sviber.preferences") || "{}").language;
		if (SUPPORTED_LANGUAGES.includes(stored)) {
			return stored;
		}
	} catch {
		/* ignore */
	}
	return normalizeLanguage(navigator.language);
}

const LANGUAGE = preferredLanguage();
const t = key =>
	MESSAGES[LANGUAGE][`readme.${key}`] ?? MESSAGES["en-US"][`readme.${key}`] ?? key;

const files = new Map();
let active = null;
let editor = null;
let previewHidden = loadPreferences().readmePreviewHidden;

function applyLocale() {
	document.documentElement.lang = LANGUAGE;
	document.title = t("page.title");
	for (const element of document.querySelectorAll("[data-i18n]")) {
		const value = t(element.dataset.i18n);
		if (element.dataset.mnemonic) {
			appendMnemonic(document, element, value, element.dataset.mnemonic);
		} else {
			element.textContent = value;
		}
	}
}

const project = new FileManager();
project.restoreLocalSourceContext({ projectPath: decodeURIComponent(location.hash.slice(1)) });

function hasChanges() {
	return [...files.values()].some(record => record.dirty);
}

function guardClose() {
	let closing = false;
	const popup = globalThis.nw?.Window?.get?.();
	rememberNwWindow("readme", popup, { width: 1180, height: 820 }, () => {
		closing = !hasChanges() || window.confirm(t("discard"));
		return closing;
	});
	window.addEventListener("beforeunload", event => {
		if (!closing && hasChanges()) {
			event.preventDefault();
			event.returnValue = true;
		}
	});
}

function applyLayout() {
	const prefs = loadPreferences();
	const workspace = document.querySelector(".readme-workspace");
	workspace.style.setProperty("--readme-sidebar", `${prefs.readmeSidebarWidthFraction * 100}%`);
	workspace.style.setProperty("--readme-preview", `${prefs.readmePreviewWidthFraction * 100}%`);
	workspace.classList.toggle("is-preview-hidden", previewHidden || !isMarkdown(active));
}

function isMarkdown(name) {
	return /\.(md|markdown)$/i.test(name || "");
}

function renderList() {
	const sidebar = document.getElementById("readme-sidebar");
	sidebar.replaceChildren();
	for (const [name, record] of files) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = `file-list-item${name === active ? " is-active" : ""}`;
		button.textContent = `${record.dirty ? "* " : ""}${name}`;
		button.addEventListener("click", () => openFile(name));
		sidebar.append(button);
	}
}

function renderPreview() {
	const pane = document.getElementById("readme-preview");
	if (previewHidden || !isMarkdown(active)) {
		pane.innerHTML = "";
		applyLayout();
		return;
	}
	const text = editor?.getValue?.() ?? files.get(active)?.text ?? "";
	const html = globalThis.marked?.parse?.(text) ?? text;
	pane.innerHTML = globalThis.DOMPurify?.sanitize?.(html) ?? html;
	applyLayout();
}

function openFile(name) {
	// setValue fires the same change notification as an edit.
	active = null;
	editor.setValue(files.get(name).text);
	active = name;
	renderList();
	renderPreview();
}

async function loadFiles() {
	for (const name of await project.listReadmeFiles()) {
		const text = await project.readProjectText(name);
		if (text != null) {
			files.set(name, new ReadmeDocument(name, text));
		}
	}
	if (!files.size) {
		files.set("README.md", new ReadmeDocument("README.md"));
	}
	openFile(files.keys().next().value);
}

function markDirty() {
	const record = files.get(active);
	if (record) {
		record.text = editor.getValue();
		renderList();
		renderPreview();
	}
}

async function saveActive() {
	const record = files.get(active);
	if (!record) {
		return;
	}
	try {
		await record.save(project);
		renderList();
	} catch (error) {
		window.alert(t("saveFailed").replace("{message}", error.message));
	}
}

function promptName(initial) {
	const name = window.prompt(t("form.filename"), initial);
	if (!name || /[\\/]/.test(name) || files.has(name) || !needsDisplayTextFile(name)) {
		return null;
	}
	return name;
}

function closeMenus() {
	document.querySelectorAll(".menu-root").forEach(root => root.classList.remove("is-open"));
}

function openMenuRoot(root) {
	for (const other of document.querySelectorAll(".menu-root")) {
		other.classList.toggle("is-open", other === root);
	}
}

function bindMenus() {
	for (const root of document.querySelectorAll(".menu-root")) {
		root.querySelector("[data-menu]")?.addEventListener("click", event => {
			event.stopPropagation();
			if (root.classList.contains("is-open")) {
				root.classList.remove("is-open");
			} else {
				openMenuRoot(root);
			}
		});
	}
	document.addEventListener("click", event => {
		const action = event.target.closest("[data-action]")?.dataset.action;
		if (!event.target.closest(".menu-root")) {
			closeMenus();
		}
		if (!action) {
			return;
		}
		closeMenus();
		if (action === "new") {
			const name = promptName(files.has("README.md") ? "" : "README.md");
			if (name) {
				const record = new ReadmeDocument(name);
				record.savedName = null;
				files.set(name, record);
				openFile(name);
			}
		} else if (action === "save") {
			void saveActive();
		} else if (action === "rename") {
			const name = promptName(active);
			if (name && name !== active) {
				const record = files.get(active);
				record.name = name;
				files.delete(active);
				files.set(name, record);
				openFile(name);
			}
		} else if (action === "toggle-preview") {
			if (!isMarkdown(active)) {
				return;
			}
			previewHidden = !previewHidden;
			storePreferences({ ...loadPreferences(), readmePreviewHidden: previewHidden });
			applyLayout();
		} else if (action === "reset-layout") {
			storePreferences({
				...loadPreferences(),
				readmeSidebarWidthFraction: DEFAULT_PREFERENCES.readmeSidebarWidthFraction,
				readmePreviewWidthFraction: DEFAULT_PREFERENCES.readmePreviewWidthFraction,
				readmePreviewHidden: false,
			});
			previewHidden = false;
			applyLayout();
		} else if (action === "undo") {
			editor?.trigger?.("readme", "undo");
		} else if (action === "redo") {
			editor?.trigger?.("readme", "redo");
		} else if (action === "cut") {
			editor?.trigger?.("readme", "editor.action.clipboardCutAction");
		} else if (action === "copy") {
			editor?.trigger?.("readme", "editor.action.clipboardCopyAction");
		} else if (action === "paste") {
			editor?.trigger?.("readme", "editor.action.clipboardPasteAction");
		}
	});
	document.addEventListener("keydown", event => {
		if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.length === 1) {
			const root = [...document.querySelectorAll(".menu-root")].find(item => {
				const mnemonic = item.querySelector("[data-menu]")?.dataset.mnemonic || "";
				return mnemonic.toLowerCase() === event.key.toLowerCase();
			});
			if (root) {
				event.preventDefault();
				openMenuRoot(root);
				return;
			}
		}
		if (event.key === "Escape") {
			closeMenus();
		}
		if (event.ctrlKey && event.key.toLowerCase() === "s") {
			event.preventDefault();
			void saveActive();
		}
		if (event.ctrlKey && event.key.toLowerCase() === "n") {
			event.preventDefault();
			document.querySelector("[data-action='new']")?.click();
		}
		if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v") {
			event.preventDefault();
			document.querySelector("[data-action='toggle-preview']")?.click();
		}
	});
}

async function loadPreviewLibraries() {
	const inject = src =>
		new Promise((resolve, reject) => {
			const script = document.createElement("script");
			script.src = src;
			script.onload = resolve;
			script.onerror = reject;
			document.head.append(script);
		});
	try {
		await inject("https://cdn.jsdelivr.net/npm/marked@15.0.7/marked.min.js");
		await inject("https://cdn.jsdelivr.net/npm/dompurify@3.2.4/dist/purify.min.js");
	} catch {
		/* Preview libraries are optional when offline. */
	}
}

window.addEventListener("sviber-theme-change", event => {
	if (editor && globalThis.monaco?.editor) {
		globalThis.monaco.editor.setTheme(event.detail?.dark ? "vs-dark" : "vs");
	}
});

applyLocale();
guardClose();
applyLayout();
await loadPreviewLibraries();
const monaco = await loadMonaco(LANGUAGE);
editor = monaco.editor.create(document.getElementById("readme-editor"), {
	value: "",
	language: "markdown",
	automaticLayout: true,
	theme: globalThis.sviberTheme?.isDark() ? "vs-dark" : "vs",
});
editor.onDidChangeModelContent(markDirty);
await loadFiles();
bindMenus();
