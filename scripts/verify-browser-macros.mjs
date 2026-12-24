import assert from "node:assert/strict";

export async function runMacroChecks(browser, baseUrl) {
	const context = await browser.newContext({
		viewport: { width: 1180, height: 820 },
		locale: "zh-CN",
		serviceWorkers: "allow",
	});
	await context.addInitScript(() => {
		try {
			if (location.pathname.endsWith("/sviber/")) {
				localStorage.setItem(
					"sviber.macros",
					JSON.stringify({
						smoke: "new BpmChange(2, 140); t(l(13, 17), 'Macro smoke'); console.log('macro smoke ok');",
						rubySmoke: {
							language: "ruby",
							content: "Chart.bpm_changes.clear\nt(l(1, 2), 'Ruby smoke')\nputs 'hello world'",
						},
					}),
				);
			}
		} catch {
			/* Sandboxed macro frames have no storage origin. */
		}
	});
	const page = await context.newPage();
	const pageErrors = [];
	page.on("pageerror", error => pageErrors.push(`main: ${error.message}`));
	let popup;
	try {
		await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 60_000 });
		await page.waitForFunction(
			() => Boolean(globalThis.sviber) && document.querySelector("#app")?.getAttribute("aria-busy") === "false",
		);
		const popupPromise = page.waitForEvent("popup");
		await page.evaluate(() => globalThis.sviber.openMacros());
		popup = await popupPromise;
		popup.on("pageerror", error => pageErrors.push(`popup: ${error.message}`));
		await popup.waitForSelector("#macro-list .file-list-item");
		assert.equal(await popup.locator("html").getAttribute("lang"), "zh-CN");
		assert.equal((await popup.locator('[data-menu="file"]').textContent()).trim(), "文件 (F)");

		await checkMacroForm(popup);
		await popup.getByRole("button", { name: "smoke", exact: true }).click();
		const historyBefore = await page.evaluate(() => globalThis.sviber.history.length);
		await focusEditor(popup);
		await popup.keyboard.press("F8");
		await page.waitForFunction(() => globalThis.sviber.model.events.some(event => event.text === "Macro smoke"));
		assert.equal(await page.evaluate(() => globalThis.sviber.history.length), historyBefore + 1);
		await popup.waitForFunction(() =>
			document.querySelector("#macro-console-output")?.textContent.includes("macro smoke ok"),
		);
		assert.equal(await page.evaluate(() => globalThis.sviber.model.timing.bpmChanges.length), 1);
		await popup.getByRole("button", { name: "rubySmoke", exact: true }).click();
		await focusEditor(popup);
		await popup.keyboard.press("F8");
		try {
			await popup.waitForFunction(
				() => {
					const text = document.querySelector("#macro-console-output")?.textContent || "";
					return text.includes("hello world") || text.includes("[error]");
				},
				null,
				{ timeout: 30_000 },
			);
			const consoleText = await popup.locator("#macro-console-output").textContent();
			assert.match(consoleText, /hello world/);
		} catch (error) {
			const consoleText = await popup
				.locator("#macro-console-output")
				.textContent()
				.catch(() => "");
			const consoleSummary = consoleText || "(empty)";
			const errorSummary = pageErrors.join(" | ") || "(none)";
			throw new Error(
				`Ruby macro smoke did not finish. Console: ${consoleSummary}. Page errors: ${errorSummary}`,
				{ cause: error },
			);
		}
		await page.waitForFunction(() => globalThis.sviber.model.events.some(event => event.text === "Ruby smoke"));
		assert.equal(await page.evaluate(() => globalThis.sviber.model.timing.bpmChanges.length), 0);
		await checkGlobalDrafts(popup);
		assert.deepEqual(pageErrors, []);
		return { locale: "zh-CN", dialog: true, applied: true, historyDelta: 2, consoleForwarded: true, ruby: true };
	} finally {
		await popup?.close().catch(() => {});
		await context.close();
	}
}

async function checkMacroForm(popup) {
	await popup.locator('[data-menu="file"]').click();
	await popup.locator('[data-action="new"]').click();
	assert.equal(await popup.locator("#macro-form-dialog").evaluate(element => element.open), true);
	assert.equal((await popup.locator("#macro-form-title").textContent()).trim(), "新建宏");
	await popup.locator("[data-macro-cancel]").click();
	assert.equal(await popup.locator("#macro-form-dialog").evaluate(element => element.open), false);

	await popup.locator('[data-menu="file"]').click();
	await popup.locator('[data-action="new"]').click();
	await popup.locator("#macro-form-name").fill("SMOKE");
	await popup.locator("#macro-form").evaluate(form => form.requestSubmit());
	assert.equal(await popup.locator("#macro-form-dialog").evaluate(element => element.open), true);
	assert.equal(await popup.locator("#macro-form-error").isVisible(), true);
	await popup.locator("[data-macro-cancel]").click();
}

async function focusEditor(popup) {
	await popup.locator("#macro-editor textarea.inputarea, #macro-fallback:visible").first().focus();
}

async function checkGlobalDrafts(popup) {
	const text = () => popup.evaluate(() =>
		globalThis.monaco?.editor.getModels()[0]?.getValue() ?? document.querySelector("#macro-fallback").value,
	);
	const activeClose = popup.locator(".editor-tab.is-active .tab-close");
	const tabs = popup.locator(".editor-tab");
	const original = await text();
	await focusEditor(popup);
	await popup.keyboard.press("Control+a");
	await popup.keyboard.insertText("unsaved draft");
	popup.once("dialog", dialog => dialog.dismiss());
	await activeClose.click();
	assert.equal(await tabs.count(), 2);
	assert.equal(await text(), "unsaved draft");
	await tabs.first().click();
	const other = await text();
	assert.match(other, /Macro smoke/);
	await popup.locator('[data-menu="file"]').click();
	await popup.locator('[data-action="save"]').click();
	const stored = await popup.evaluate(() => JSON.parse(localStorage.getItem("sviber.macros")));
	assert.equal(stored.rubySmoke.content, original);
	await tabs.last().click();
	assert.equal(await text(), "unsaved draft");
	popup.once("dialog", dialog => dialog.accept());
	await activeClose.click();
	assert.equal(await tabs.count(), 1);
	assert.equal(await text(), other);
	await popup.getByRole("button", { name: "rubySmoke", exact: true }).click();
	assert.equal(await text(), original);
	await tabs.first().locator(".tab-close").click();
	assert.equal(await tabs.count(), 1);
	assert.equal(await text(), original);
}
