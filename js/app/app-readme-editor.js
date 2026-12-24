import { composeTraits } from "../core/mixin.js";
import { i18n } from "../ui/i18n.js";

const FALLBACK = { width: 1180, height: 820, min_width: 760, min_height: 520 };

class ReadmeEditorTrait {
	openReadmeEditor() {
		if (!globalThis.nw || !this.files.projectPath) {
			this.toast?.show("toast.readmeNeedsProject");
			return;
		}
		const urlObject = new URL("readme.html", location.href);
		urlObject.searchParams.set("lang", i18n.language);
		// The desktop popup owns its project directory even after this window closes.
		urlObject.hash = encodeURIComponent(this.files.projectPath);
		const url = urlObject.href;
		if (this.readmeWindow && !this.readmeWindow.closed && this.readmeWindow.location.hash === urlObject.hash) {
			this.readmeWindow.focus();
			return;
		}
		if (globalThis.nw?.Window?.open) {
			globalThis.nw.Window.open(
				url,
				{
					title: "sviber Readme",
					...FALLBACK,
				},
				popup => {
					this.readmeWindow = popup?.window || popup || null;
				},
			);
			return;
		}
		this.readmeWindow = window.open(url, "sviber-readme", "popup,width=1180,height=820");
	}
}

export const withReadmeEditor = composeTraits("ReadmeEditorLayer", ReadmeEditorTrait);
