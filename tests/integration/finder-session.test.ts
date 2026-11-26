import { describe, expect, it, vi } from "vitest";
import { createFinderSession } from "../../src/features/finder/application/finder-session";
import { silentPresentation } from "../../src/features/finder/application/presentation-port";
import type {
	EditorPort,
	EditingSnapshot,
} from "../../src/features/finder/application/editor-port";
import type { FinderHost } from "../../src/features/finder/application/finder-host";
import { defaultSettings } from "../../src/features/settings/model/settings";
import { HistoryController } from "../../src/features/history";
import type { ReplacementChange } from "../../src/core/search/text-matching";
import { synchronousMatcher } from "../support/synchronous-matcher";

function environment() {
	const preferences = defaultSettings();
	preferences.sourceModeWhenSearch = false;
	preferences.moveCursorToMatch = false;
	let source = "cat cat",
		available = true;
	const file = { path: "same.md" },
		view = {},
		editorIdentity = {};
	let editorView = {};
	const document = (text: string) => ({ length: text.length, toString: () => text });
	let doc = document(source);
	const snapshot = (): EditingSnapshot | null =>
		available ? { file, view, editor: editorIdentity, editorView, doc } : null;
	const writes: ReplacementChange[][] = [];
	const editor: EditorPort = {
		ownerFile: () => file,
		current: snapshot,
		scope: () => undefined,
		documentLength: () => doc.length,
		setScope: vi.fn(),
		publish: vi.fn(),
		sameDocument: (left, right) =>
			left.doc === right.doc || left.doc.toString() === right.doc.toString(),
		prepareSource: vi.fn(),
		reveal: vi.fn(),
		focus: vi.fn(),
		restoreMode: vi.fn(),
		commitResult: (captured) => ({
			changed: doc !== captured.doc,
			complete: doc !== captured.doc,
			changeCount: writes.at(-1)?.length ?? 0,
		}),
		commit(_captured, changes) {
			writes.push([...changes]);
			for (const change of [...changes].reverse())
				source = source.slice(0, change.from) + change.insert + source.slice(change.to);
			doc = document(source);
		},
	};
	const host: FinderHost = {
		preferences: () => preferences,
		history: new HistoryController(
			() => preferences,
			async () => {},
		),
		reportError: vi.fn(),
		mode: () => "source",
		environment: () => null,
		environmentClosed: () => false,
		canRead: () => false,
		matcher: synchronousMatcher,
		clearReading: vi.fn(),
		activate: () => true,
		selection: () => null,
		reading: () => {
			throw new Error("Reading must not be used");
		},
		openHistory: vi.fn(),
		openNativeSearch: vi.fn(),
		prepareCloseFocus: vi.fn(() => null),
	};
	let cleanup: (() => void) | void;
	const session = createFinderSession(host, {
		editor,
		presentation: silentPresentation,
		reactive: (value) => value,
		tick: async () => {},
		onMount(callback) {
			cleanup = callback();
		},
	});
	return {
		session,
		host,
		preferences,
		editor,
		writes,
		source: () => source,
		current: snapshot,
		document,
		rebuildEditor(nextDoc = doc) {
			editorView = {};
			doc = nextDoc;
		},
		edit(text: string) {
			source = text;
			doc = document(text);
		},
		closeOwner() {
			available = false;
		},
		dispose: () => cleanup?.(),
	};
}

describe("Finder application with explicit owner ports", () => {
	it.each(["source", "preview"] as const)(
		"returns focus after a user close in %s, not internal hiding",
		(mode) => {
			const h = environment();
			h.host.mode = () => mode;
			const focus = { restore: vi.fn(), dispose: vi.fn() };
			h.host.prepareCloseFocus = vi.fn(() => focus);
			// Avoid requiring a reading implementation for a visibility-only close.
			h.session.state.cache.visible = true;
			h.session.closeFinder();
			expect(h.session.isVisible()).toBe(false);
			expect(focus.restore).toHaveBeenCalledOnce();
			expect(focus.dispose).toHaveBeenCalledOnce();
			// Mode restoration is adapter-owned; close must ask even when the
			// preference is currently off so an earlier forced switch can unwind.
			expect(h.editor.restoreMode).toHaveBeenCalledOnce();
			h.session.closeFinder();
			expect(h.host.prepareCloseFocus).toHaveBeenCalledOnce();
			h.session.setVisible(false);
			expect(focus.restore).toHaveBeenCalledOnce();
			h.dispose();
		},
	);

	it("does not request mode restoration without an editable owner", () => {
		const h = environment();
		h.closeOwner();
		h.session.setVisible(true, "cat");
		h.session.closeFinder();
		expect(h.editor.restoreMode).not.toHaveBeenCalled();
		h.dispose();
	});

	it.each(["success", "sync failure", "async failure"])(
		"closes immediately and returns focus after mode restoration: %s",
		async (kind) => {
			const h = environment();
			h.preferences.sourceModeWhenSearch = true;
			const focus = { restore: vi.fn(), dispose: vi.fn() };
			h.host.prepareCloseFocus = () => focus;
			let finish!: () => void;
			h.editor.restoreMode = () => {
				if (kind === "sync failure") throw new Error("mode");
				return new Promise<void>((resolve, reject) => {
					finish = () =>
						kind === "async failure" ? reject(new Error("mode")) : resolve();
				});
			};
			h.session.setVisible(true, "cat");
			h.session.closeFinder();
			expect(h.session.isVisible()).toBe(false);
			if (kind !== "sync failure") {
				expect(focus.restore).not.toHaveBeenCalled();
				finish();
				await Promise.resolve();
			}
			expect(focus.restore).toHaveBeenCalledOnce();
			expect(h.host.reportError).toHaveBeenCalledTimes(kind === "success" ? 0 : 1);
			h.dispose();
		},
	);

	it.each(["reopen", "floating", "hide", "reset", "dispose"])(
		"cancels pending close focus on %s",
		async (action) => {
			const h = environment();
			h.preferences.sourceModeWhenSearch = true;
			const focus = { restore: vi.fn(), dispose: vi.fn() };
			h.host.prepareCloseFocus = () => focus;
			let finish!: () => void;
			h.editor.restoreMode = () =>
				new Promise<void>((resolve) => {
					finish = resolve;
				});
			h.session.setVisible(true, "cat");
			h.session.closeFinder();
			if (action === "reopen") h.session.setVisible(true, "cat");
			if (action === "floating") h.session.showFloatingEntry();
			if (action === "hide") h.session.setVisible(false);
			if (action === "reset") h.session.resetAll();
			if (action === "dispose") h.dispose();
			expect(focus.dispose).toHaveBeenCalledOnce();
			finish();
			await Promise.resolve();
			expect(focus.restore).not.toHaveBeenCalled();
			h.dispose();
		},
	);

	it("a failed focus preparation does not skip mode restoration or hiding", () => {
		const h = environment();
		h.preferences.sourceModeWhenSearch = true;
		h.host.prepareCloseFocus = () => {
			throw new Error("focus");
		};
		h.session.setVisible(true, "cat");
		h.session.closeFinder();
		expect(h.editor.restoreMode).toHaveBeenCalledOnce();
		expect(h.session.isVisible()).toBe(false);
		h.dispose();
	});

	describe("hidden navigation across an editor rebuild", () => {
		const deferred = () => {
			let resolve!: () => void;
			const promise = new Promise<void>((done) => {
				resolve = done;
			});
			return { promise, resolve };
		};
		const settle = async () => {
			for (let index = 0; index < 8; index++) await Promise.resolve();
		};
		const prepare = (h: ReturnType<typeof environment>) => {
			const pending = deferred();
			h.preferences.sourceModeWhenSearch = true;
			h.preferences.moveCursorToMatch = true;
			h.session.setVisible(true, "cat");
			h.session.setVisible(false);
			vi.mocked(h.editor.publish).mockClear();
			vi.mocked(h.editor.reveal).mockClear();
			vi.mocked(h.editor.focus).mockClear();
			const matcher = vi.spyOn(h.host, "matcher");
			h.editor.prepareSource = vi.fn(() => pending.promise);
			return { pending, matcher };
		};

		it("prepares source, reuses matches, and selects on the rebuilt view", async () => {
			const h = environment();
			const { pending, matcher } = prepare(h);
			h.session.toNextMatch();
			expect(h.session.getSearchCache().index).toBe(1);
			expect(h.editor.prepareSource).toHaveBeenCalledOnce();
			expect(h.editor.reveal).not.toHaveBeenCalled();
			h.rebuildEditor(h.document("cat cat"));
			const rebuilt = h.current()!;
			pending.resolve();
			await settle();
			expect(matcher).not.toHaveBeenCalled();
			expect(h.editor.reveal).toHaveBeenCalledWith(
				rebuilt,
				expect.objectContaining({ from: 4, to: 7 }),
			);
			expect(h.editor.publish).toHaveBeenLastCalledWith(
				rebuilt,
				expect.objectContaining({ visible: false, index: 1 }),
				{ anchor: 4, head: 7 },
			);
			expect(h.editor.focus).toHaveBeenCalledWith(rebuilt);
			expect(vi.mocked(h.editor.focus).mock.invocationCallOrder.at(-1)).toBeGreaterThan(
				vi.mocked(h.editor.publish).mock.invocationCallOrder.at(-1)!,
			);
			expect(h.session.isVisible()).toBe(false);
			expect(h.editor.restoreMode).not.toHaveBeenCalled();
			h.dispose();
		});

		it("rematches once when the rebuilt document content changed", async () => {
			const h = environment();
			const { pending, matcher } = prepare(h);
			h.session.toNextMatch();
			h.rebuildEditor(h.document("cat cat!"));
			pending.resolve();
			await settle();
			expect(matcher).toHaveBeenCalledOnce();
			expect(h.editor.publish).toHaveBeenLastCalledWith(
				h.current(),
				expect.objectContaining({ visible: false, index: 1 }),
				{ anchor: 4, head: 7 },
			);
			expect(h.session.isVisible()).toBe(false);
			h.dispose();
		});

		it("lets a newer navigation supersede a pending preparation", async () => {
			const h = environment();
			const { pending, matcher } = prepare(h);
			h.session.toNextMatch();
			h.session.toPreviousMatch();
			expect(h.editor.prepareSource).toHaveBeenCalledTimes(2);
			pending.resolve();
			await settle();
			expect(matcher).not.toHaveBeenCalled();
			expect(h.session.getSearchCache().index).toBe(0);
			expect(h.editor.publish).toHaveBeenCalledOnce();
			expect(h.editor.publish).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ visible: false, index: 0 }),
				{ anchor: 0, head: 3 },
			);
			expect(h.editor.focus).toHaveBeenCalledOnce();
			h.dispose();
		});

		it("does not move focus during visible navigation", async () => {
			const h = environment();
			h.preferences.sourceModeWhenSearch = true;
			h.preferences.moveCursorToMatch = true;
			h.session.setVisible(true, "cat");
			await settle();
			vi.mocked(h.editor.focus).mockClear();
			h.session.toNextMatch();
			await settle();
			expect(h.editor.publish).toHaveBeenCalled();
			expect(h.editor.focus).not.toHaveBeenCalled();
			h.dispose();
		});

		it("does not focus when cursor selection is disabled", async () => {
			const h = environment();
			const { pending } = prepare(h);
			h.preferences.moveCursorToMatch = false;
			h.session.toNextMatch();
			pending.resolve();
			await settle();
			expect(h.editor.publish).toHaveBeenCalledOnce();
			expect(h.editor.focus).not.toHaveBeenCalled();
			h.dispose();
		});

		it("does not focus after the hidden request goes stale", async () => {
			const h = environment();
			const { pending } = prepare(h);
			h.session.toNextMatch();
			h.closeOwner();
			pending.resolve();
			await settle();
			expect(h.editor.publish).not.toHaveBeenCalled();
			expect(h.editor.focus).not.toHaveBeenCalled();
			h.dispose();
		});
	});
	it("restores a folded replacement, captures hidden text, and never executes it on application", () => {
		const h = environment();
		const recipe = {
			search: "cat",
			options: { regexMode: true, caseSensitive: false, wholeWord: false },
			replacement: { text: "\\n", interpretEscapes: false },
			collapse: true,
		};
		expect(h.session.applyRecipe(recipe)).toBe(true);
		expect(h.session.getSearchCache().collapse).toBe(true);
		expect(h.session.captureRecipe()).toEqual({
			...recipe,
			replacement: { text: "\\n", interpretEscapes: true },
		});
		expect(h.writes).toHaveLength(0);
		h.session.showReplace();
		expect(h.session.getSearchCache().replace).toBe("\\n");
		h.session.replaceAllMatchedText("\\n");
		expect(h.source()).toBe("\n \n");
		h.dispose();
	});
	it("captures manually folded replacement values, including explicitly applied empty replacements", () => {
		const h = environment();
		h.session.showReplace("cat");
		h.session.setCollapse(true);
		expect(h.session.captureRecipe()).toMatchObject({
			collapse: true,
			replacement: { text: "" },
		});
		h.session.showReplace();
		h.session.setReplacementText("dog");
		h.session.setCollapse(true);
		expect(h.session.captureRecipe()).toMatchObject({
			collapse: true,
			replacement: { text: "dog" },
		});
		h.session.applyRecipe({
			search: "cat",
			options: { regexMode: false, caseSensitive: false, wholeWord: false },
			replacement: { text: "", interpretEscapes: true },
			collapse: true,
		});
		expect(h.session.captureRecipe()).toMatchObject({
			collapse: true,
			replacement: { text: "" },
		});
		h.dispose();
	});
	it("fills the finder once without writing or overriding global replacement settings", () => {
		const h = environment();
		const matcher = synchronousMatcher();
		const match = vi.spyOn(matcher, "match");
		h.host.matcher = () => matcher;
		const recipe = {
			search: "cat",
			options: { regexMode: true, caseSensitive: true, wholeWord: false },
			replacement: { text: "\\n", interpretEscapes: false },
		};
		expect(h.session.applyRecipe(recipe)).toBe(true);
		expect(match).toHaveBeenCalledTimes(1);
		expect(h.writes).toHaveLength(0);
		expect(h.session.captureRecipe()).toEqual({
			...recipe,
			collapse: false,
			replacement: { text: "\\n", interpretEscapes: true },
		});
		expect(h.host.preferences().useEscapeCharInReplace).toBe(true);
		expect(h.host.history.sorted()[0]?.count).toBe(1);
		h.session.toNextMatch();
		expect(h.host.history.sorted()[0]?.count).toBe(1);
		h.session.replaceAllMatchedText("\\n");
		expect(h.source()).toBe("\n \n");
		h.dispose();
	});
	it.each([true, false])(
		"ignores legacy preset escapes and follows global setting %s, including later changes",
		(enabled) => {
			const h = environment();
			h.preferences.useEscapeCharInReplace = enabled;
			h.session.applyRecipe({
				search: "cat",
				options: { regexMode: true, caseSensitive: false, wholeWord: false },
				replacement: { text: "\\n\\t\\\\", interpretEscapes: !enabled },
			});
			expect(h.writes).toHaveLength(0);
			expect(h.host.preferences().useEscapeCharInReplace).toBe(enabled);
			h.session.replaceAllMatchedText("\\n\\t\\\\");
			const expected = enabled ? "\n\t\\" : "\\n\\t\\\\";
			expect(h.source()).toBe(`${expected} ${expected}`);
			h.edit("cat cat");
			h.preferences.useEscapeCharInReplace = !enabled;
			h.session.replaceAllMatchedText("\\n\\t\\\\");
			const updated = enabled ? "\\n\\t\\\\" : "\n\t\\";
			expect(h.source()).toBe(`${updated} ${updated}`);
			h.dispose();
		},
	);
	it("keeps plain-text preset replacements literal even when global escapes are enabled", () => {
		const h = environment();
		h.session.applyRecipe({
			search: "cat",
			options: { regexMode: false, caseSensitive: false, wholeWord: false },
			replacement: { text: "\\n", interpretEscapes: true },
		});
		h.session.replaceAllMatchedText("\\n");
		expect(h.source()).toBe("\\n \\n");
		h.dispose();
	});
	it("find-only recipes clear old replacement configuration, and reject closed owners", () => {
		const h = environment();
		h.session.showReplace("cat");
		h.session.setReplacementText("dangerous old replacement");
		const recipe = {
			search: "cat",
			options: { regexMode: false, caseSensitive: false, wholeWord: true },
			replacement: null,
		};
		expect(h.session.applyRecipe(recipe)).toBe(true);
		expect(h.session.captureRecipe()).toEqual({ ...recipe, collapse: true });
		expect(h.session.getSearchCache().replace).toBe("");
		h.closeOwner();
		expect(h.session.applyRecipe({ ...recipe, search: "other" })).toBe(false);
		expect(h.session.captureRecipe().search).toBe("cat");
		h.dispose();
	});
	it("releases history subscription even when presentation cleanup throws", () => {
		const h = environment();
		const unsubscribe = vi.fn();
		h.host.history.subscribe = () => unsubscribe;
		let cleanup: (() => void) | void;
		createFinderSession(h.host, {
			editor: h.editor,
			presentation: {
				...silentPresentation,
				hideMenu() {
					throw new Error("menu cleanup");
				},
			},
			reactive: (value) => value,
			tick: async () => {},
			onMount(callback) {
				cleanup = callback();
			},
		});
		expect(() => cleanup?.()).toThrow(AggregateError);
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(() => cleanup?.()).not.toThrow();
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		h.dispose();
	});
	it("does not widen an invalidated selection when applying a preset", () => {
		const h = environment();
		h.session.state.scopeBlocked = true;
		h.session.applyRecipe({
			search: "cat",
			options: { regexMode: false, caseSensitive: false, wholeWord: false },
			replacement: { text: "dog", interpretEscapes: true },
		});
		expect(h.session.hasSelectionScope()).toBe(true);
		expect(h.session.getSearchCache().matches).toEqual([]);
		h.session.replaceAllMatchedText("dog");
		expect(h.writes).toHaveLength(0);
		h.dispose();
	});
	it("reading applies only find options and never leaves a hidden replacement for later editing", () => {
		const h = environment();
		h.host.mode = () => "preview";
		h.host.canRead = () => true;
		const search = vi.fn();
		h.host.reading = () => ({
			search,
			setScope: () => false,
			clearScope() {},
			blockScope() {},
			pauseNavigation() {},
		});
		const options = { regexMode: true, caseSensitive: false, wholeWord: false };
		expect(
			h.session.applyRecipe({
				search: "cat",
				options,
				replacement: { text: "danger", interpretEscapes: false },
			}),
		).toBe(true);
		expect(search).toHaveBeenCalledTimes(1);
		h.session.retrySynchronously();
		expect(search.mock.calls.at(-1)?.[6]).toBe(true);
		expect(h.session.captureRecipe()).toEqual({
			search: "cat",
			options,
			replacement: null,
			collapse: true,
		});
		expect(h.writes).toHaveLength(0);
		h.dispose();
	});
	it("recomputes hidden replacement coordinates against the current snapshot", () => {
		const h = environment();
		h.session.setFindText("cat", false);
		h.edit("prefix cat cat");
		h.session.replaceMatchedText("dog");
		expect(h.source()).toBe("prefix dog cat");
		expect(h.writes[0]).toEqual([{ from: 7, to: 10, insert: "dog" }]);
		h.dispose();
	});
	it("does not report or advance a replacement rejected by the editor", () => {
		const h = environment();
		h.session.showReplace("cat");
		h.session.setReplacementText("dog");
		const commit = vi.spyOn(h.editor, "commit").mockImplementation(() => {});
		vi.mocked(h.editor.reveal).mockClear();
		const result = h.session.replaceOnce();
		expect(result).toMatchObject({ status: "failed", changed: false, changeCount: 0 });
		expect(commit).toHaveBeenCalledOnce();
		expect(h.source()).toBe("cat cat");
		expect(h.editor.reveal).not.toHaveBeenCalled();
		expect(h.session.getSearchCache().index).toBe(0);
		expect(h.session.state.replacementTask).toBeNull();
		expect(h.session.state.readingPending).toBe(false);
		expect(h.session.state.replacementRetry).toBeNull();
		h.dispose();
	});
	it("does not borrow another same-file owner or write after its owner closes", () => {
		const first = environment(),
			second = environment();
		first.session.setFindText("cat", false);
		second.session.setFindText("cat", false);
		first.session.replaceAllMatchedText("dog");
		expect(first.source()).toBe("dog dog");
		expect(second.source()).toBe("cat cat");
		second.closeOwner();
		second.session.replaceAllMatchedText("wrong");
		expect(second.writes).toHaveLength(0);
		first.dispose();
		second.dispose();
	});
	it("rejects an old async matching result after a new document snapshot", async () => {
		const h = environment();
		let resolve!: (value: import("../../src/core/search/match-protocol").MatchResult) => void;
		const pending = new Promise<import("../../src/core/search/match-protocol").MatchResult>(
			(done) => {
				resolve = done;
			},
		);
		h.host.matcher = () => ({ match: () => pending, cancel() {}, destroy() {} });
		h.session.setVisible(true, "cat");
		h.edit("other document");
		resolve({
			status: "completed",
			synchronous: false,
			matches: [{ from: 0, to: 3, index: 0 }],
		});
		await pending;
		await Promise.resolve();
		expect(h.session.getSearchCache().matches).toEqual([]);
		h.dispose();
	});
	it.each(["migration", "closed"])(
		"rejects late navigation after owner window %s without relying on layout events",
		async (change) => {
			const h = environment();
			let window: object = {};
			let closed = false;
			h.host.environment = () => window;
			h.host.environmentClosed = () => closed;
			h.session.setFindText("cat", false);
			let resolve!: () => void;
			vi.mocked(h.editor.reveal).mockImplementationOnce(
				() =>
					new Promise<void>((done) => {
						resolve = done;
					}),
			);
			vi.mocked(h.editor.publish).mockClear();
			const navigation = h.session.scrollToMatch();
			if (change === "migration") window = {};
			else closed = true;
			resolve();
			expect(await navigation).toBe(false);
			expect(h.editor.publish).not.toHaveBeenCalled();
			expect(h.host.reportError).not.toHaveBeenCalled();
			closed = false;
			expect(h.session.scrollToMatch()).toBe(true);
			expect(h.editor.publish).toHaveBeenCalledOnce();
			h.dispose();
		},
	);
	it("does not lend cache or option state to host command readers", () => {
		const h = environment();
		h.session.setFindText("cat", false);
		const observed = h.session.getSearchCache();
		Reflect.set(observed, "search", "wrong");
		Reflect.set(observed.options, "regexMode", true);
		expect(h.session.state.cache.search).toBe("cat");
		expect(h.session.state.cache.options.regexMode).toBe(false);
		expect(observed.matches).toBe(h.session.state.cache.matches);
		h.dispose();
	});
	it("copies publication offsets once per result set and reuses frozen snapshots for navigation", () => {
		const h = environment();
		h.session.setVisible(true, "cat");
		const publish = vi.mocked(h.editor.publish);
		const initial = publish.mock.lastCall?.[1]?.matches;
		expect(initial).toEqual(h.session.state.cache.matches);
		expect(initial).not.toBe(h.session.state.cache.matches);
		expect(Object.isFrozen(initial)).toBe(true);
		expect(Object.isFrozen(initial?.[0])).toBe(true);
		h.session.toNextMatch();
		expect(publish.mock.lastCall?.[1]?.matches).toBe(initial);
		h.session.state.cache.matches[0]!.from = 100;
		expect(initial?.[0]?.from).toBe(0);
		h.dispose();
	});
});
