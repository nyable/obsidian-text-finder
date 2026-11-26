import { test, expect } from "@playwright/test";
import { build } from "vite";
import { resolve } from "node:path";
import { ownerVue } from "../../tools/vue-plugin.mjs";
import { root, embeddedSources } from "../../tools/vite-build.mjs";

test("production Finder focuses hidden navigation so the native selection is visible", async ({
	page,
}) => {
	const result = await build({
		configFile: false,
		root,
		logLevel: "error",
		resolve: { alias: { obsidian: resolve(root, "tests/browser/host-stub.mjs") } },
		plugins: [ownerVue(), embeddedSources()],
		define: {
			"process.env.NODE_ENV": JSON.stringify("production"),
			__VUE_OPTIONS_API__: "false",
			__VUE_PROD_DEVTOOLS__: "false",
			__VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
		},
		build: {
			write: false,
			lib: {
				entry: resolve(root, "tests/browser/production.ts"),
				formats: ["iife"],
				name: "FinderFixture",
			},
			rolldownOptions: { output: { codeSplitting: false } },
		},
	});
	const output = (Array.isArray(result) ? result[0] : result).output;
	await page.setContent(`<style>
		body{margin:0;font:14px Arial;--nya-default-width:448px;--nya-focus-border-color:#2488db;--interactive-accent:#8060dd;--nya-dragger-color:#888;--font-interface:Arial;--font-ui-small:13px;--font-ui-medium:16px;--background-primary:white;--text-normal:#222;--text-muted:#666;--background-modifier-border:#ccc;--modal-border-color:#ccc}
		*{box-sizing:border-box}textarea{border:1px solid #ccc}
		#owner{width:700px;height:420px;overflow:auto;border:1px solid #aaa}
	</style><div id="owner"></div>`);
	for (const asset of output.filter(
		(entry) => entry.type === "asset" && entry.fileName.endsWith(".css"),
	))
		await page.addStyleTag({ content: asset.source });
	await page.addScriptTag({ content: output.find((entry) => entry.type === "chunk").code });

	await page.evaluate(() => {
		window.h = window.FinderFixture.mountFixture(document.querySelector("#owner"), {
			focusable: true,
		});
		const cm = window.h.view.editor.cm;
		cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "cat cat" } });
		window.source = false;
		window.h.view.getState = () => ({ mode: "source", source: window.source });
		window.h.view.setState = (state) => {
			window.source = state.source === true;
			return Promise.resolve();
		};
		window.h.settings.sourceModeWhenSearch = true;
		window.h.settings.moveCursorToMatch = true;
		window.h.finder.setVisible(true, "cat");
	});
	await page.waitForFunction(
		() => {
			const cache = window.h.finder.getSearchCache();
			return cache.matches.length === 2 && window.source === true;
		},
		null,
		{ timeout: 15000 },
	);
	await page.waitForTimeout(120);

	const snapshot = () =>
		page.evaluate(() => {
			const cm = window.h.view.editor.cm;
			const sel = cm.state.selection.main;
			const cache = window.h.finder.getSearchCache();
			return {
				source: window.h.view.getState().source,
				selection: [sel.from, sel.to],
				selected: cm.state.sliceDoc(sel.from, sel.to),
				index: cache.index,
				currentMatch: cache.matches[cache.index],
				active:
					document.activeElement === cm.contentDOM
						? "editor"
						: document.activeElement?.id || document.activeElement?.tagName || null,
				focus: cm.hasFocus,
				native: window.getSelection()?.toString() ?? null,
			};
		});

	// A hidden command from a neutral page (the state after the command
	// palette closes) must publish the match and then focus the editor so the
	// browser paints the native selection.
	await page.evaluate(() => {
		window.h.finder.setVisible(false);
		window.source = false;
		document.body.tabIndex = -1;
		document.body.focus();
		window.getSelection()?.removeAllRanges();
	});
	const before = await snapshot();
	expect(before.source).toBe(false);
	expect(before.active).not.toBe("editor");
	expect(before.native).toBe("");

	await page.evaluate(() => window.h.finder.toNextMatch());
	await page.waitForTimeout(150);
	const hidden = await snapshot();
	expect(hidden.source).toBe(true);
	expect(hidden.selection).toEqual([hidden.currentMatch.from, hidden.currentMatch.to]);
	expect(hidden.selected).toBe("cat");
	expect(hidden.active).toBe("editor");
	expect(hidden.focus).toBe(true);
	expect(hidden.native).toBe("cat");

	// The visible Finder owns focus; navigation must not move it to the editor.
	await page.evaluate(() => window.h.finder.setVisible(true, "cat"));
	await page.waitForFunction(() => window.h.finder.getSearchCache().matches.length === 2, null, {
		timeout: 15000,
	});
	await page.evaluate(() => document.querySelector(".nya-input").focus());
	expect(await page.evaluate(() => document.activeElement?.className)).toContain("nya-input");
	await page.evaluate(() => window.h.finder.toNextMatch());
	await page.waitForTimeout(100);
	const visible = await page.evaluate(() => ({
		active: document.activeElement?.className,
		selection: window.h.view.editor.cm.state.selection.toJSON(),
	}));
	expect(visible.active).toContain("nya-input");
	expect(visible.selection.ranges).toHaveLength(1);

	// A different focused control keeps focus; navigation still updates state.
	await page.evaluate(() => {
		window.h.finder.setVisible(false);
		window.source = false;
		const input = document.createElement("input");
		input.id = "external";
		document.body.append(input);
		input.focus();
		window.getSelection()?.removeAllRanges();
	});
	await page.evaluate(() => window.h.finder.toNextMatch());
	await page.waitForTimeout(150);
	const external = await snapshot();
	expect(external.active).toBe("external");
	expect(external.selection).toEqual([external.currentMatch.from, external.currentMatch.to]);

	// The hotkey path keeps its existing focus while the native selection is
	// synchronized after the forced mode change.
	await page.evaluate(() => {
		window.source = false;
		window.h.view.editor.cm.contentDOM.focus();
	});
	await page.evaluate(() => window.h.finder.toNextMatch());
	await page.waitForTimeout(150);
	const hotkey = await snapshot();
	expect(hotkey.active).toBe("editor");
	expect(hotkey.selected).toBe("cat");
	expect(hotkey.native).toBe("cat");

	await page.evaluate(() => window.h.destroy());
});
