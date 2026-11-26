import type { TFile, Vault } from "obsidian";
import { ChangeSet, type Text } from "@codemirror/state";
import type { EditorContext } from "./editor-context";
import type {
	DocumentSnapshot,
	EditingSnapshot,
	EditorPort,
	FileIdentity,
} from "../../features/finder/contracts";
import {
	finderSelection,
	searchCacheEffect,
	searchScopeEffect,
	searchScopeField,
} from "./search-highlight";
import { getLivePreviewPreference } from "../obsidian/live-preview";

/** Maps host identities to owner-local opaque tokens. No host object enters Vue state. */
export function createFinderEditor(
	context: () => EditorContext | null,
	vault: () => Vault,
	ownerFile: () => TFile | null,
): EditorPort {
	const tokens = new WeakMap<object, object>();
	const documents = new WeakMap<object, DocumentSnapshot>();
	const files = new WeakMap<object, FileIdentity>();
	const contexts = new WeakMap<EditingSnapshot, EditorContext>();
	const commits = new WeakMap<
		EditingSnapshot,
		{ expected: Text; count: number; complete: boolean } | { rejection: "readOnly" }
	>();
	const token = (value: object) => {
		let identity = tokens.get(value);
		if (!identity) {
			identity = {};
			tokens.set(value, identity);
		}
		return identity;
	};
	const file = (value: TFile | null) => {
		if (!value) return null;
		let identity = files.get(value);
		if (!identity) {
			identity = {
				get path() {
					return value.path;
				},
			};
			files.set(value, identity);
		}
		return identity;
	};
	const raw = (snapshot: EditingSnapshot) => {
		const value = contexts.get(snapshot);
		if (!value) throw new Error("Unknown editing snapshot");
		return value;
	};
	// Track only modes this adapter actually changed. A manually chosen Source
	// mode must survive an unrelated finder close.
	const forcedViews = new WeakSet<object>();
	// Close can arrive while a host mode switch is still settling; serialize the
	// restore after that write so an older Promise cannot put Source mode back.
	const pendingModes = new WeakMap<object, Promise<void>>();
	const writeMode = (view: EditorContext["view"], state: Record<string, unknown>) => {
		const result: unknown = view.setState(state, { history: false });
		if (!result || typeof (result as PromiseLike<unknown>).then !== "function") return;
		const operation = result as Promise<void>;
		const settled = Promise.resolve(operation).then(
			() => undefined,
			() => undefined,
		);
		pendingModes.set(view, settled);
		void settled.then(() => {
			if (pendingModes.get(view) === settled) pendingModes.delete(view);
		});
		return operation;
	};
	const restoreForcedMode = (view: EditorContext["view"]) => {
		if (!forcedViews.has(view)) return;
		const state = view.getState();
		if (state.mode !== "source") return;
		const preference = getLivePreviewPreference(vault());
		if (preference === undefined) return;
		forcedViews.delete(view);
		const target = !preference;
		if (state.source === target) return;
		state.source = target;
		return writeMode(view, state);
	};
	const forceSource = (view: EditorContext["view"]) => {
		const state = view.getState();
		if (state.mode !== "source" || state.source === true) return;
		state.source = true;
		forcedViews.add(view);
		return writeMode(view, state);
	};
	// Prepare before navigation so selection is committed to the final view.
	const prepareSource = (view: EditorContext["view"]): void | Promise<void> => {
		const pending = pendingModes.get(view);
		if (pending) return pending.then(() => prepareSource(view));
		return forceSource(view);
	};
	return {
		ownerFile: () => file(ownerFile()),
		current() {
			const value = context();
			if (!value) return null;
			let doc = documents.get(value.doc);
			if (!doc) {
				const text = value.doc;
				doc = { length: text.length, toString: () => text.toString() };
				documents.set(text, doc);
			}
			const snapshot = {
				view: token(value.view),
				editor: token(value.editor),
				editorView: token(value.editorView),
				file: file(value.file),
				doc,
			};
			contexts.set(snapshot, value);
			return snapshot;
		},
		scope(snapshot) {
			return raw(snapshot).editorView.state.field(searchScopeField, false);
		},
		documentLength(snapshot) {
			return raw(snapshot).editorView.state.doc.length;
		},
		setScope(snapshot, ranges) {
			raw(snapshot).editorView.dispatch({
				effects: searchScopeEffect.of(ranges ? [...ranges] : null),
			});
		},
		publish(snapshot, highlight, selection) {
			const value = raw(snapshot);
			value.editorView.dispatch({
				annotations: finderSelection.of(true),
				effects: highlight
					? [
							searchCacheEffect.of({
								...highlight,
								matches: highlight.matches,
								doc: value.doc,
							}),
						]
					: [],
				...(selection ? { selection } : {}),
			});
		},
		commit(snapshot, changes, intentCurrent = () => true) {
			const captured = raw(snapshot),
				current = context();
			if (
				!current ||
				current.view !== captured.view ||
				current.editor !== captured.editor ||
				current.editorView !== captured.editorView ||
				current.file !== captured.file ||
				current.doc !== captured.doc
			)
				throw new Error("Editing context changed before replacement commit");
			const state = captured.editorView.state;
			// Programmatic dispatch does not enforce this editing-command contract.
			// Keep current()/publish() available for search and navigation in readOnly.
			if (state.readOnly) {
				commits.set(snapshot, { rejection: "readOnly" });
				throw new Error("Cannot replace text in a read-only editor");
			}
			const requested = ChangeSet.of(changes, captured.doc.length, state.lineBreak);
			// Resolve host filters once, inspect their actual changes, then dispatch
			// that exact transaction (never replay the original specs through filters).
			const transaction = state.update({ changes });
			const filtered = context();
			if (
				!intentCurrent() ||
				captured.editorView.state !== state ||
				!filtered ||
				filtered.view !== captured.view ||
				filtered.editor !== captured.editor ||
				filtered.editorView !== captured.editorView ||
				filtered.file !== captured.file ||
				filtered.doc !== captured.doc
			)
				throw new Error("Editing context changed during replacement filtering");
			commits.set(snapshot, {
				expected: requested.apply(captured.doc),
				count: changes.length,
				complete:
					JSON.stringify(transaction.changes.toJSON()) ===
					JSON.stringify(requested.toJSON()),
			});
			captured.editorView.dispatch(transaction);
		},
		commitResult(snapshot) {
			const value = raw(snapshot),
				commit = commits.get(snapshot),
				doc = value.editorView.state.doc;
			if (commit && "rejection" in commit)
				return {
					changed: false,
					complete: false,
					changeCount: 0,
					rejection: commit.rejection,
				};
			if (!commit || doc === value.doc)
				return { changed: false, complete: false, changeCount: 0 };
			const complete = commit.complete && doc.eq(commit.expected);
			return {
				changed: true,
				complete,
				changeCount: complete ? commit.count : null,
			};
		},
		sameDocument(left, right) {
			const a = raw(left),
				b = raw(right);
			return a.doc === b.doc || a.doc.eq(b.doc);
		},
		prepareSource(snapshot) {
			return prepareSource(raw(snapshot).view);
		},
		reveal(snapshot, match) {
			const { editor } = raw(snapshot);
			editor.scrollIntoView(
				{ from: editor.offsetToPos(match.from), to: editor.offsetToPos(match.to) },
				true,
			);
		},
		focus(snapshot) {
			const { editorView } = raw(snapshot);
			const content = editorView.contentDOM;
			const doc = editorView.dom?.ownerDocument;
			const win = doc?.defaultView;
			if (!doc || !win || !doc.hasFocus()) return;
			const active = doc.activeElement;
			// Only resume focus from a neutral page state or from inside this
			// editor. Menus, settings and the visible Finder keep their focus.
			if (
				active &&
				active !== doc.body &&
				active !== doc.documentElement &&
				active !== content &&
				!content?.contains(active)
			)
				return;
			if (active && active !== content && active.closest("input, textarea, select, button"))
				return;
			// EditorView.focus() also synchronizes the native DOM selection
			// from the CodeMirror state, which is what makes a hidden match visible.
			if (typeof editorView.focus === "function") editorView.focus();
		},
		restoreMode(snapshot) {
			const { view } = raw(snapshot);
			if (!forcedViews.has(view)) return;
			const pending = pendingModes.get(view);
			if (pending) return pending.then(() => restoreForcedMode(view));
			return restoreForcedMode(view);
		},
	};
}
