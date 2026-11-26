import { MarkdownView, type Editor, type MarkdownFileInfo, type Command } from "obsidian";
import type { FinderCommands } from "../features/finder/contracts";
import { i18n } from "../i18n";

export const CMD = {
	SHOW_FIND: "text-finder-show-find",
	SHOW_FIND_AND_REPLACE: "text-finder-show-find-and-replace",
	HIDE_FIND: "text-finder-hide-find",
	TOGGLE_REPLACE: "text-finder-toggle-replace",
	TOGGLE_FIND: "text-finder-toggle-find",
	PREVIOUS_MATCH: "text-finder-previous-match",
	NEXT_MATCH: "text-finder-next-match",
	REPLACE: "text-finder-replace",
	REPLACE_ALL: "text-finder-replace-all",
	RESET_POSITION: "text-finder-reset-position",
	FIND_IN_SELECTION: "text-finder-find-in-selection",
	HISTORY: "show-search-history",
	PRESETS: "text-finder-apply-preset",
	SAVE_PRESET: "text-finder-save-preset",
} as const;

interface CommandHost {
	addCommand(command: Command): unknown;
	activeView(): MarkdownView | null;
	isOpen(view: MarkdownView): boolean;
	finder(view: MarkdownView): FinderCommands;
	existingFinder(view: MarkdownView): FinderCommands | undefined;
	editorFinder(editor: Editor, info: MarkdownView | MarkdownFileInfo): FinderCommands | null;
	existingEditorFinder(
		editor: Editor,
		info: MarkdownView | MarkdownFileInfo,
	): FinderCommands | null;
	useSelection(): boolean;
	showFinder(view: MarkdownView): void;
	openHistory(): void;
	openPresets(): void;
	savePreset(view: MarkdownView): void;
	reportError(error: unknown): void;
}

/** Host command routing does not own sessions or resources. Checking availability
 * must never eagerly construct a Finder. Editor actions resolve their exact pane. */
export function registerWorkspaceCommands(host: CommandHost): void {
	const add = (command: Command) => host.addCommand(command);
	const ownerCommand = (checking: boolean, action: (view: MarkdownView) => void): boolean => {
		const view = host.activeView();
		if (!view || !host.isOpen(view)) return false;
		if (!checking) action(view);
		return true;
	};
	const hasSearch = (finder: FinderCommands) => finder.getSearchCache().search.length > 0;
	const ownerFinderCommand = (
		checking: boolean,
		accepts: (finder: FinderCommands) => boolean,
		action: (finder: FinderCommands) => void,
	): boolean => {
		const view = host.activeView();
		if (!view || !host.isOpen(view)) return false;
		const finder = host.existingFinder(view);
		if (!finder || !accepts(finder)) return false;
		if (!checking) action(finder);
		return true;
	};
	add({
		id: CMD.FIND_IN_SELECTION,
		name: i18n.t("commands.FindInSelection.name"),
		checkCallback: (checking) =>
			ownerCommand(checking, (view) => {
				host.finder(view).findInSelection();
			}),
	});
	add({
		id: CMD.RESET_POSITION,
		name: i18n.t("search.tip.ResetFinderPosition"),
		checkCallback: (checking) =>
			ownerFinderCommand(
				checking,
				() => true,
				(finder) => finder.resetFinderPosition(),
			),
	});
	add({
		id: CMD.SHOW_FIND,
		name: i18n.t("commands.ShowFind.name"),
		checkCallback: (checking) => {
			const view = host.activeView();
			if (!view || (view.getMode() !== "preview" && view.getMode() !== "source"))
				return false;
			if (!checking) host.showFinder(view);
			return true;
		},
	});
	add({
		id: CMD.SHOW_FIND_AND_REPLACE,
		name: i18n.t("commands.ShowFindAndReplace.name"),
		editorCallback: (editor, info) => {
			const finder = host.editorFinder(editor, info);
			if (!finder) return;
			const query = host.useSelection() ? editor.getSelection() : "";
			finder.showReplace(finder.hasSelectionScope?.() ? undefined : query);
		},
	});
	add({
		id: CMD.HIDE_FIND,
		name: i18n.t("commands.HideFind.name"),
		checkCallback: (checking) =>
			ownerFinderCommand(
				checking,
				(finder) => finder.isVisible(),
				(finder) => finder.closeFinder(),
			),
	});
	add({
		id: CMD.TOGGLE_FIND,
		name: i18n.t("commands.ToggleFind.name"),
		checkCallback: (checking) =>
			ownerCommand(checking, (view) => {
				const finder = host.existingFinder(view);
				if (finder?.isVisible() && !finder.isDocked()) finder.closeFinder();
				else host.showFinder(view);
			}),
	});
	add({
		id: CMD.TOGGLE_REPLACE,
		name: i18n.t("commands.ToggleReplace.name"),
		editorCallback: (editor, info) => {
			host.editorFinder(editor, info)?.toggleReplaceFromCommand();
		},
	});
	add({
		id: CMD.PREVIOUS_MATCH,
		name: i18n.t("commands.PreviousMatch.name"),
		checkCallback: (checking) =>
			ownerFinderCommand(checking, hasSearch, (finder) => finder.toPreviousMatch()),
	});
	add({
		id: CMD.NEXT_MATCH,
		name: i18n.t("commands.NextMatch.name"),
		checkCallback: (checking) =>
			ownerFinderCommand(checking, hasSearch, (finder) => finder.toNextMatch()),
	});
	add({
		id: CMD.REPLACE,
		name: i18n.t("commands.Replace.name"),
		editorCheckCallback: (checking, editor, info) => {
			const finder = host.existingEditorFinder(editor, info);
			if (!finder || !hasSearch(finder)) return false;
			if (!checking)
				void Promise.resolve(finder.replaceOnce()).catch((error) =>
					host.reportError(error),
				);
			return true;
		},
	});
	add({
		id: CMD.REPLACE_ALL,
		name: i18n.t("commands.ReplaceAll.name"),
		editorCheckCallback: (checking, editor, info) => {
			const finder = host.existingEditorFinder(editor, info);
			if (!finder || !hasSearch(finder)) return false;
			if (!checking)
				void Promise.resolve(
					finder.replaceAllMatchedText(finder.getSearchCache().replace),
				).catch((error) => host.reportError(error));
			return true;
		},
	});
	add({
		id: CMD.HISTORY,
		name: i18n.t("commands.ShowSearchHistory.name"),
		callback: () => host.openHistory(),
	});
	add({
		id: CMD.PRESETS,
		name: i18n.t("commands.ApplyPreset.name"),
		callback: () => host.openPresets(),
	});
	add({
		id: CMD.SAVE_PRESET,
		name: i18n.t("commands.SavePreset.name"),
		checkCallback: (checking) => ownerCommand(checking, (view) => host.savePreset(view)),
	});
}
