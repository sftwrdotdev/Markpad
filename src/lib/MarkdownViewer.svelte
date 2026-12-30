<script lang="ts">
	import { commands, events, type Appearance } from './bindings.js';
	import { emitToWindow, type WindowEventName } from './windowEvents.js';
	import type { EventCallback } from '@tauri-apps/api/event';
	import { getAllWindows, getCurrentWindow } from '@tauri-apps/api/window';
	import { onMount, tick, untrack } from 'svelte';
	import { fade, fly, slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { openPath, openUrl } from '@tauri-apps/plugin-opener';
	import { open, save, ask } from '@tauri-apps/plugin-dialog';
	import Settings from './components/Settings.svelte';
	import TitleBar from './components/TitleBar.svelte';
	import Sidebar from './components/Sidebar.svelte';
	import { folderManager, snapshotFolder, type FolderEntry } from './stores/folder.svelte.js';
	import DiffOverlay from './components/DiffOverlay.svelte';
	import Editor from './components/Editor.svelte';
	import EditorToolbar from './components/EditorToolbar.svelte';
	import PreviewStatusBar from './components/PreviewStatusBar.svelte';
	import Modal from './components/Modal.svelte';
	import UpdateDialog from './components/UpdateDialog.svelte';
	import { updateStore } from './stores/update.svelte.js';
	import ContextMenu, { type ContextMenuItem } from './components/ContextMenu.svelte';
	import Toc from './components/Toc.svelte';
	import Toast from './components/Toast.svelte';
	import FindBar from './components/FindBar.svelte';
	import { createWindowExit } from './sessions/windowExit.js';
	import { createExternalChange } from './sessions/externalChange.svelte.js';
	import { createViewMode } from './sessions/viewMode.svelte.js';
import { createFrontMatterEdit } from './sessions/frontMatterEdit.js';
import { createColdEnrichmentRestore } from './sessions/coldEnrichmentRestore.js';
	import { autoSaveFailureNeedsToast, isAutoSaveEligible } from './utils/autoSaveTimer.js';
	import { exportAsHtml as _exportHtml, exportAsPdf as _exportPdf } from './utils/export';
	import { askToOpenExportedFile } from './utils/openExportedFile.js';
	import { isHomePath, showsHomeScreen } from './utils/homeTab.js';
	import { copyableFlavours, handleCopy as handlePreviewCopy } from './utils/previewCopy.js';
	import { hasExportableDocument } from './utils/tabFileActions.js';
	import { editorLanguageFor } from './utils/editorLanguage.js';
	import { editorFoldingWidth, editorReadOnly } from './utils/editorOptions.js';
	import { viewModeOf } from './utils/titlebarToolbar.js';
	import { buildMenuModel, installAppMenu, type MenuAction } from './utils/appMenu.js';
	import { shortcutRecording } from './stores/shortcutRecording.svelte.js';
	import ZoomOverlay from './components/ZoomOverlay.svelte';
import { MARKDOWN_OPEN_FILTERS } from './utils/markdownLinks.js';
import {
	resolveMermaidTheme,
} from './utils/mermaidPrint.js';
import {
	flashCopiedLabel,
	renderRichContent as renderRichContentInto,
} from './utils/richContent.js';
import { type FoldLayoutObservation } from './utils/foldLayout.js';
import { followFoldLayout, previewPaneShown } from './utils/foldLayoutEffect.svelte.js';
import { previewShowsCount } from './utils/wordCount.js';
import { followPreviewCounts } from './utils/previewCountEffect.svelte.js';
import { followPreviewPatch } from './utils/previewPatchEffect.svelte.js';
import { patchHost } from './utils/previewPatch.js';
import { stampImageGeneration } from './utils/markdown.js';
import { refreshesPreviewCache } from './utils/previewRefresh.js';
import {
	revealFold,
	setAllFolds,
	toggleFold,
	toggleFoldFromClick,
	toggleFoldRecursive,
	type FoldHost,
} from './utils/foldState.js';
import { dropZoneLabel, handleDrop } from './utils/fileDrop.js';
import { headingSlug, headingText, referenceForTab } from './utils/headingReference.js';
import {
	measureAnchorBox,
	restorePreviewReadingPosition,
	anchorScrollTop,
	type AnchorBox,
	type AnchorNode,
	type OffsetLayoutNode,
} from './utils/previewAnchor.js';
import { pointAtSource, sourceAtPoint, type SourceLineReader } from './utils/previewCursor.js';
import { annotationOf, hitAt, occurrenceRanges, overlapping, rangeOf, type Annotation } from './utils/previewAnnotations.js';
import {
	applySingleLineDomDelete,
	applySingleLineDomInsert,
	codeBlockStartLine,
	computePreviewEdit,
	computeRawPreviewEdit,
	previewHistoryAction,
	PreviewUndoHistory,
	restoreCaretForRaw,
	selectAllTarget,
	setNonEditablePreviewWidgets,
	shiftExpandedCodeLines,
	sourceRangeFromDomRange,
	type PreviewCaret,
	type PreviewEditIntent,
} from './utils/previewEdit.js';
import {
	asRendererLine,
	lineCoordinates,
	type BufferLine,
	type RendererLine,
} from './utils/lineCoordinates.js';
import {
	addFrontMatterListItems,
	getMarkdownBodyWithoutFrontMatter,
	getFrontMatterListItems,
	parseFrontMatter,
	removeFrontMatterListItem,
	updateFrontMatterListItem,
	updateFrontMatterField,
	type FrontMatterField,
} from './utils/frontMatter.js';
import { FrontMatterFieldState } from './utils/frontMatterFieldState.svelte.js';
import {
	anchorIdCandidates,
	getMarkdownLinkTarget as getRelativeMarkdownTarget,
	hasMarkdownLinkExtension,
	resolveMarkdownTargetPath,
	type MarkdownLinkTarget as RelativeMarkdownTarget,
} from './utils/markdownLinks.js';
import { COPYABLE_INLINE_CODE_CLASS, handleInlineCodeCopyClick } from './utils/inlineCodeCopy.js';
import { diagramToPngBase64 } from './utils/diagramImage.js';
import { blockMiddleClickNavigation, followDocumentLink, handlePreviewClick, handlePreviewMiddleClick, linkTooltipFor, openRelativeMarkdownTarget as openRelativeTarget, openWithSystem as openPathWithSystem } from './utils/previewLinks.js';
import { basename, canonicalizePath, isSameFilePath } from './utils/pathIdentity.js';
import { ChoiceDialog } from './utils/choiceDialog.svelte.js';
import { contextMenuFor, editorContextMenuItems, imageMenuItems, saveImageAs as saveImageAsFile } from './utils/viewerContextMenu.js';
import { seedFindBar } from './utils/findSeed.js';
import { createRecentFiles } from './utils/recentFiles.js';

	const appWindow = getCurrentWindow();

	import HomePage from './components/HomePage.svelte';
	import { isNewWindowLabel, openFilesInNewWindow, openNewWindow, pinnedTagFromWindowLabel } from './utils/pinnedTagWindow.js';
	import { attachTableColumnResize } from './utils/tableColumnResize.js';
import { tabManager, type Tab } from './stores/tabs.svelte.js';
import { createTabMovers, createTransferOptions } from './sessions/windowTransfer.js';
import { createPaneSlider, planPaneSlide, type PanesShown } from './utils/paneSlide.js';
import { viewerCommandTable } from './utils/viewerCommands.js';
import { dismissesToc, editorClearsTocButton, tocAutoCollapses } from './utils/tocOverlay.js';
import { exportContextFrom, previewAppearanceFrom, previewLayout } from './utils/previewLayout.js';
import { splitRatioAfterDrag, splitRatioAfterKey } from './utils/splitPanes.js';
import { dispatchViewerKey, type KeyContext, type ViewerCommand } from './utils/viewerKeymap.js';
import {
	getPreviewScrollAnchor as previewScrollAnchor,
	getPreviewScrollSyncPosition as previewScrollSyncPosition,
	getPreviewScrollTopForSyncPosition,
} from './utils/previewScrollSync.js';
import { type ScrollSyncPosition } from './utils/scrollSync.js';
import { resolveTheme, settings, TOC_WIDTH_RANGE, wheelZoomFactor } from './stores/settings.svelte.js';
import { t } from './utils/i18n.js';
import { formatChord, modifierFor, opensInNewTab } from './utils/shortcuts.js';
import { commitWithoutTransitions, jumpScrollBehavior } from './utils/motion.js';
import { createWindowSession } from './sessions/windowSession.svelte.js';
import { reportWindowMeta } from './sessions/windowMeta.svelte.js';
import { createBoundedWriter, restoreRecords, recoverySnapshot } from './sessions/unsavedRecovery.js';
import { createDocumentSession, type LoadMarkdownOptions } from './sessions/documentSession.svelte.js';
import { createOpenFilePicker } from './sessions/openFilePicker.svelte.js';
import type { ViewerWindowEntry } from './utils/viewerWindows.js';
import WindowPickerList from './components/WindowPickerList.svelte';
import { followActiveFile } from './sessions/fileWatch.svelte.js';

	import 'highlight.js/styles/github-dark.css';
	import 'katex/dist/katex.min.css';

	let mode = $state<'loading' | 'app'>('loading');
	let isDisposed = false;

	let showSettings = $state(false);

	let recentFiles = $state<string[]>([]);
	const recentFileList = createRecentFiles((files) => (recentFiles = files));
	let isFocused = $state(true);

	let markdownBody: HTMLElement | null = $state(null);
	let layoutContainerEl: HTMLElement | null = $state(null);
	let previewHosts = $state<Record<string, HTMLElement | null>>({});
	let printRootEl = $state<HTMLElement | null>(null);

	let previewBlocks = $derived(
		tabManager.activeTabId ? (previewHosts[tabManager.activeTabId] ?? null) : null,
	);
	const foldLayout: { current: FoldLayoutObservation | null } = { current: null };

	// Per-tab expanded fenced code block lines (1-based renderer lines) and undo/redo history for inline preview editing.
	const expandedCodeLinesByTab = new Map<string, Set<number>>();
	const previewUndo = new PreviewUndoHistory();
	let previewComposing = false;
	let previewComposition: { tabId: string; raw: string; range: Range | null; caret: PreviewCaret | null } | null = null;

	function activeExpandedCodeLines(tabId: string | null | undefined = tabManager.activeTabId): Set<number> {
		if (!tabId) return new Set();
		let set = expandedCodeLinesByTab.get(tabId);
		if (!set) {
			set = new Set();
			expandedCodeLinesByTab.set(tabId, set);
		}
		return set;
	}

	function setCodeBlockExpanded(startLine: number, expanded: boolean) {
		const tabId = tabManager.activeTabId;
		if (!tabId) return;
		const set = activeExpandedCodeLines(tabId);
		if (expanded) set.add(startLine);
		else set.delete(startLine);
	}

	let editorPane = $state<{
		syncScrollToPosition: (position: ScrollSyncPosition, options?: { cursorIntoView?: boolean }) => void;
		setCursor: (line: number, column: number) => void;
		scrollSyncPosition: () => ScrollSyncPosition | null;
		handleDroppedFile: (path: string, x: number, y: number) => Promise<void>;
		updateDragCaret: (x: number, y: number) => void;
		hideDragCaret: () => void;
		runEditorAction: (actionId: string, payload?: any) => void;
		undo: () => void;
		redo: () => void;
		selectAll: () => void;
		revealHeader: (sourceLine: BufferLine | null, text: string) => void;
		revealSourceRange: (startLine: number, endLine: number) => void;
		triggerFind: () => void;
		flushPositionTo: (tabId: string) => void;
		cutToClipboard: () => Promise<void>;
		copyToClipboard: () => Promise<void>;
		pasteFromClipboard: () => Promise<void>;
	} | null>(null);
	const liveMode = $derived(settings.liveMode);
	const jumpBehavior = $derived(jumpScrollBehavior(settings.animateJumpScroll));

	let findOpen = $state(false);
	let findBar = $state<{
		reapply: () => void;
		clearHighlights: () => void;
		focusInput: () => void;
		setQuery: (value: string) => void;
	} | null>(null);

	function triggerFindAction() {
		const active = document.activeElement as Node | null;
		const editorHasFocus = !!editorPaneEl && !!active && editorPaneEl.contains(active);
		const previewVisible = hasPreviewPane;
		if (editorHasFocus || !previewVisible) {
			editorPane?.triggerFind?.();
		} else if (markdownBody) {
			seedFindBar(findBar, window.getSelection(), markdownBody);
			findOpen = true;
			findBar?.focusInput();
		}
	}

	let isDragging = $state(false);
	let dragTarget = $state<'editor' | 'preview' | null>(null);
	let dragPaths = $state<string[]>([]);

	function copyHeadingReference(text: string, slug: string) {
		commands.clipboardWriteText(referenceForTab(text, slug, tabManager.activeTab));
	}

	function reportUnsupportedDrop(path: string) {
		const filename = path.split(/[/\\]/).pop() || 'File';
		addToast(t('toast.unsupportedFile', settings.language).replace('{{filename}}', filename), 'error');
	}
	let editorPaneEl = $state<HTMLElement>();
	let viewerPaneEl = $state<HTMLElement>();
	let isProgrammaticScroll = false;

	let toasts = $state<{ id: string; message: string; type: 'info' | 'error' | 'warning'; sticky?: boolean }[]>([]);
	function addToast(message: string, type: 'info' | 'error' | 'warning' = 'info', sticky = false): string {
		const id = crypto.randomUUID();
		toasts.push({ id, message, type, sticky });
		return id;
	}
	function removeToast(id: string) {
		toasts = toasts.filter((toast) => toast.id !== id);
	}

	const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const lastContentRefByTab = new Map<string, string>();
	const AUTO_SAVE_DEBOUNCE_MS = 1500;

	function cancelPendingAutoSave(tabId: string) {
		const t = autoSaveTimers.get(tabId);
		if (t) {
			clearTimeout(t);
			autoSaveTimers.delete(tabId);
		}
	}

	let zoomData = $state<{ src?: string; html?: string } | null>(null);
	const NO_FOLD_OVERRIDES = new Set<string>();

	let activeTab = $derived(tabManager.activeTab);
	let foldOverrides = $derived(activeTab?.foldOverrides ?? NO_FOLD_OVERRIDES);
	let isEditing = $derived(activeTab?.isEditing ?? false);
	let rawContent = $derived(activeTab?.rawContent ?? '');
	let isSplit = $derived(activeTab?.isSplit ?? false);
	let hasEditorPane = $derived(isEditing || isSplit);
	let hasPreviewPane = $derived(previewPaneShown(isEditing, isSplit));
	let canEditPreview = $derived(!isEditing && !!activeTab && !activeTab.isTruncated);
	const previewCounts = followPreviewCounts(
		() => rawContent,
		() => tabManager.activeTabId,
		() => previewShowsCount(settings, hasPreviewPane),
	);
	let frontMatterInfo = $derived(parseFrontMatter(rawContent));

	let currentFile = $derived(tabManager.activeTab?.path ?? '');
	let frontMatterPanelKey = $derived(currentFile || tabManager.activeTabId || 'untitled');
	let frontMatterCollapsedByKey = $state<Record<string, boolean>>({});
	const frontMatterFields = new FrontMatterFieldState(() => frontMatterPanelKey);
	let isFrontMatterCollapsed = $derived(frontMatterCollapsedByKey[frontMatterPanelKey] ?? true);
	let isMarkdown = $derived(currentFile === '' || hasMarkdownLinkExtension(currentFile));
	let editorLanguage = $derived(editorLanguageFor(currentFile));
	let htmlContent = $derived(tabManager.activeTab?.content ?? '');
	let scrollTop = $derived(tabManager.activeTab?.scrollTop ?? 0);
	let isScrolled = $derived(scrollTop > 0);
	let windowTitle = $derived(tabManager.activeTab?.title ?? 'Markpad');
	let isScrollSynced = $derived(tabManager.activeTab?.isScrollSynced ?? false);
	let canGoBackInFileHistory = $derived(tabManager.activeTabId ? tabManager.canGoBack(tabManager.activeTabId) : false);
	let canGoForwardInFileHistory = $derived(tabManager.activeTabId ? tabManager.canGoForward(tabManager.activeTabId) : false);

	let loadingTabs = $state<string[]>([]);
	let isAtBottom = $state(false);

	let showHome = $state(false);
	const tabColumnSide = $derived(
		tabManager.tabs.length > 0 && settings.tabPlacement !== 'top' ? settings.tabPlacement : null,
	);
	const folderShown = $derived(folderManager.root !== null && !settings.zenMode);
	const sidebarSide = $derived(tabColumnSide ?? (folderShown ? settings.folderSide : null));
	const visibleSidebarSide = $derived(folderManager.sidebarHidden ? null : sidebarSide);
	let viewerWidth = $state(0);
	const TOC_RESIZE_STEP = 16;
	let isTocResizing = $state(false);
	let tocWrapperEl = $state<HTMLElement | null>(null);
	let tocToggleEl = $state<HTMLElement | null>(null);

	let editorToolbarHeight = $state(0);
	let paneTopChrome = $derived(
		hasEditorPane && settings.showEditorToolbar ? editorToolbarHeight : 0,
	);
	let previewAppearance = $derived(previewAppearanceFrom(settings));
	let contentZoom = $derived(settings.zoomLevel / 100);
	let lineBeforeZoom: ScrollSyncPosition | null = null;
	$effect.pre(() => {
		void contentZoom;
		untrack(() => {
			lineBeforeZoom = markdownBody && hasPreviewPane ? getPreviewScrollSyncPosition(markdownBody) : null;
		});
	});
	$effect(() => {
		void contentZoom;
		const line = lineBeforeZoom;
		lineBeforeZoom = null;
		if (!line) return;
		foldLayout.current?.measureNow();
		scrollPreviewToSyncPosition(line);
	});
	let layout = $derived(previewLayout(settings, { isEditing, isSplit, viewerWidth, zoom: contentZoom }));
	let isOverhanging = $derived(layout.isOverhanging);
	let editorClearsToc = $derived(
		isMarkdown &&
			editorClearsTocButton({
				isEditing,
				isSplit,
				tocSide: settings.tocSide,
				splitEditorSide: settings.splitEditorSide,
				showToc: settings.showToc,
				pinnedToc: settings.pinnedToc,
			}),
	);
	let editorFoldingPx = $derived(editorFoldingWidth(settings.editorFontSize * (settings.zoomLevel / 100)));

	$effect(() => {
		if (!settings.showToc || !tocAutoCollapses(() => isOverhanging, settings.pinnedToc)) return;
		const dismiss = (e: PointerEvent) => {
			if (dismissesToc(e.target as Node | null, tocWrapperEl, tocToggleEl)) settings.showToc = false;
		};
		window.addEventListener('pointerdown', dismiss, { passive: true, capture: true });
		return () => window.removeEventListener('pointerdown', dismiss, { capture: true });
	});

	$effect(() => {
		if (markdownBody) return attachTableColumnResize(markdownBody);
	});

	import { followTheme } from './utils/themeEffect.svelte.js';
	import { updateEditorColors } from './utils/editorTheme.js';
	import { followColors, systemDarkQuery } from './utils/colorsEffect.svelte.js';
	import { themeColorKey } from './utils/themeColorSlots.js';

	onMount(() => {
		document.documentElement.style.removeProperty('background-color');
	});

	function saveStartupAppearance(appearance: Appearance) {
		commands.saveTheme(appearance).catch(console.error);
	}

	followTheme(() => settings.theme, {
		saveStartupAppearance,
		readVscodeTheme: (name) => commands.readVscodeTheme(name),
		recolourDiagrams: () => { if (markdownBody) renderRichContent(); },
		onLoadFailed: (e) => {
			console.error("Failed to load vscode theme", e);
			settings.theme = 'system';
		},
	});

	const prefersDarkColors = systemDarkQuery();
	$effect(() => updateEditorColors(settings.themeColorOverrides));
	followColors(() => ({
		overrides: settings.themeColorOverrides[themeColorKey(settings.theme, prefersDarkColors.current)] ?? {},
		coloredHeadings: settings.coloredHeadings,
		headings: [settings.headingColor1, settings.headingColor2, settings.headingColor3, settings.headingColor4, settings.headingColor5, settings.headingColor6],
	}));

	let appliedLineNumbers = settings.codeLineNumbers;
	$effect(() => {
		const on = settings.codeLineNumbers;
		if (on === appliedLineNumbers) return;
		appliedLineNumbers = on;
		untrack(() => {
			if (markdownBody) renderRichContent();
		});
	});

	let tooltip = $state({ show: false, text: '', shortcut: '', html: '', isFootnote: false, x: 0, y: 0, align: 'top' as 'top' | 'right' | 'left' | 'below' });
	const modalState = new ChoiceDialog();

	let docContextMenu = $state<{
		show: boolean;
		x: number;
		y: number;
		items: ContextMenuItem[];
	}>({
		show: false,
		x: 0,
		y: 0,
		items: [],
	});

	function askCustom(message: string, options: { title: string; kind: 'info' | 'warning' | 'error'; showSave?: boolean }): Promise<'save' | 'discard' | 'cancel'> {
		return modalState.ask(message, options);
	}

	let promptModal = $state<{
		show: boolean;
		title: string;
		message: string;
		value: string;
		resolve: ((v: string | null) => void) | null;
	}>({ show: false, title: '', message: '', value: '', resolve: null });

	function promptCustom(message: string, options: { title: string; initial?: string }): Promise<string | null> {
		return new Promise((resolve) => {
			promptModal = {
				show: true,
				title: options.title,
				message,
				value: options.initial ?? '',
				resolve,
			};
		});
	}

	function closePrompt(value: string | null) {
		promptModal.resolve?.(value);
		promptModal.show = false;
	}

	const RESTORE_WAIT_MS = 10_000;

	const openFilePicker = createOpenFilePicker({
		selfLabel: appWindow.label,
		setting: () => settings.openFileTarget,
		isOpenHere: (path) => tabManager.tabs.some((tab) => isSameFilePath(tab, { path })),
		isEmpty: () => tabManager.tabs.every((tab) => isHomePath(tab.path)),
		listWindows: () => commands.listViewerWindows() as Promise<ViewerWindowEntry[]>,
		openHere: (paths) => openFromOutside(paths),
		sendTo: async (label, paths) => {
			await emitToWindow(label, 'open-files-here', paths);
			await commands.focusWindow(label);
		},
		openInNewWindow: (paths) => openFilesInNewWindow(paths),
		raise: () => commands.focusWindow(appWindow.label).then(() => {}),
	});

	function closeModal(choice: 'save' | 'cancel') {
		modalState.close(choice);
	}

	function handleModalConfirm() {
		modalState.close('discard');
	}

	function handleSplitterKeyDown(e: KeyboardEvent) {
		const activeTab = tabManager.activeTab;
		if (!activeTab || !tabManager.activeTabId) return;

		const next = splitRatioAfterKey(activeTab.splitRatio, e.key, settings.splitEditorSide);
		if (next === null) return;
		tabManager.setSplitRatio(tabManager.activeTabId, next);
	}

	function handleTocResizeKeyDown(e: KeyboardEvent) {
		const keyDelta = e.key === 'ArrowRight' ? TOC_RESIZE_STEP : e.key === 'ArrowLeft' ? -TOC_RESIZE_STEP : 0;
		if (keyDelta !== 0) {
			e.preventDefault();
			const widthDelta = settings.tocSide === 'left' ? keyDelta : -keyDelta;
			settings.setTocWidth(settings.tocWidth + widthDelta);
			return;
		}

		if (e.key === 'Home') {
			e.preventDefault();
			settings.setTocWidth(TOC_WIDTH_RANGE.min);
		} else if (e.key === 'End') {
			e.preventDefault();
			settings.setTocWidth(TOC_WIDTH_RANGE.max);
		}
	}

	let identifyFlash = $state('');
	let identifyFlashTimer: ReturnType<typeof setTimeout> | undefined;

	const RESTORE_IN_PROGRESS_KEY = 'markpad-window-restore-in-progress';

	let recoveryReady = $state(false);
	let recoveryErrorShown = false;
	function reportRecoveryError(error: unknown) {
		console.error('Unsaved-change recovery failed', error);
		if (!recoveryErrorShown) {
			recoveryErrorShown = true;
			addToast(t('toast.recoveryFailed', settings.language), 'error');
		}
	}
	const unsavedRecovery = createBoundedWriter({
		write: (json) => commands.saveUnsavedRecovery(json),
		onError: reportRecoveryError,
		initial: '[]',
	});
	$effect(() => {
		if (!recoveryReady) return;
		if (!settings.persistOpenEditors) return void unsavedRecovery.update('[]');
		for (const tab of tabManager.tabs) void [tab.path, tab.isDirty, tab.rawContent, tab.originalContent, tab.encoding];
		unsavedRecovery.update(() => recoverySnapshot(tabManager.tabs));
	});

	async function restoreUnsavedChanges() {
		try {
			const records = await commands.claimUnsavedRecovery();
			const consumed = restoreRecords(tabManager, records, appWindow.label, reportRecoveryError);
			await commands.saveUnsavedRecovery(recoverySnapshot(tabManager.tabs));
			await commands.clearUnsavedRecovery(consumed);
			for (const id of await documentSession.dirtyTabsChangedOnDisk()) noteExternalChangeConflict(id);
			recoveryReady = true;
		} catch (error) {
			reportRecoveryError(error);
		}
	}

	const windowStateJson = () => tabManager.serializeState({ folderRoot: folderManager.root });
	let restoredFolder: string | null = null;

	const transferOptions = createTransferOptions({
		editorPane: () => editorPane,
		windowStateJson,
		isCloseWalkActive: () => windowExit.isCloseWalkActive(),
		isDisposed: () => isDisposed,
		renderPreview: renderTabPreviewFromRaw,
		restoreReadingPosition: (tab) => {
			if (markdownBody) restorePreviewReadingPosition(markdownBody, tab, getPreviewScrollMax(markdownBody), measurePreviewBox);
		},
	});

	const windowSession = createWindowSession({
		restoreInProgressKey: RESTORE_IN_PROGRESS_KEY,
		serializeState: transferOptions.serializeState,
		shouldRestoreState: () => settings.restoreStateOnReopen,
		isDisposed: () => isDisposed,
		restoreState: (json) => {
			tabManager.restoreState(json);
			restoredFolder = snapshotFolder(json);
		},
		restoredTabs: () => tabManager.tabs.map((tab) => ({ id: tab.id, path: tab.path })),
		loadRestoredTab: (tabId) => documentSession.readRestoredTab(tabId),
		dropRestoredTab: (tabId) => tabManager.closeTab(tabId),
		canTransfer: transferOptions.canTransfer,
		canDetach: transferOptions.canDetach,
		transferPayload: transferOptions.transferPayload,
		onTransferClaimed: (tabId) => tabManager.closeTab(tabId),
		acceptTransferredTab: transferOptions.acceptTransferredTab,
		onError: (message, error) => {
			console.error(message, error);
			// eslint-disable-next-line markpad/toasts-are-translated -- a pass-through: the sessions pass t() text, and the rest is developer detail beside String(error).
			addToast(`${message}: ${String(error)}`, 'error');
		},
		onWarning: (message, error) => console.warn(message, error),
		onInterrupted: ({ deferredPath }) =>
			addToast(
				deferredPath
					? t('toast.restoreInterruptedDeferred', settings.language).replace('{path}', deferredPath)
					: t('toast.restoreInterrupted', settings.language),
				'warning',
			),
	});
	const { handleDetach, moveTabToWindow } = createTabMovers({
		ensureFullContent: (tabId) => documentSession.ensureFullContent(tabId),
		onPartialDocument: () => addToast(t('toast.partialDocument', settings.language), 'error'),
		session: windowSession,
	});

	$effect(() => {
		for (const tab of tabManager.tabs) {
			void [tab.id, tab.path, tab.title, tab.isEditing, tab.isSplit, tab.splitRatio, tab.isScrollSynced];
		}
		const tag = tabManager.windowTag;
		void [tabManager.activeTabId, tag?.name, tag?.color, tag?.pinned, folderManager.root];
		windowSession.record(untrack(windowStateJson));
	});

	const windowMeta = reportWindowMeta(tabManager, pinnedTagFromWindowLabel(appWindow.label) === null);

	$effect(() => {
		const tag = tabManager.windowTag;
		appWindow.setTitle(tag ? `${tag.name} — ${windowTitle}` : windowTitle).catch(() => {});
	});

	let pinnedTags = $state<Array<{ name: string; color: string; files: string[] }>>([]);

	async function refreshPinnedTags() {
		pinnedTags = (await commands.listPinnedTags()) as typeof pinnedTags;
	}

	async function unpinTagFromHome(name: string) {
		await commands.removePinnedTag(name);
		if (tabManager.windowTag?.name === name) tabManager.setWindowTag({ ...tabManager.windowTag, pinned: false });
		await refreshPinnedTags();
	}

	$effect(() => {
		void tabManager.windowTag?.pinned;
		if (showsHomeScreen(() => tabManager.activeTab, showHome)) refreshPinnedTags().catch(console.error);
	});

	const documentSession = createDocumentSession({
		setShowHome: (value) => (showHome = value),
		currentFile: () => currentFile,
		resetScrollHistory: () => {
			if (tabManager.activeTabId) tabManager.clearScrollHistory(tabManager.activeTabId);
		},
		renderMarkdown: renderMarkdownPreview,
		afterLoad: tick,
		saveRecentFile,
		deleteRecentFile,
		setLoadingTabs: (tabIds) => (loadingTabs = tabIds),
		measureInitialViewport: () => {
			tick().then(() => {
				if (markdownBody) isAtBottom = markdownBody.scrollHeight <= markdownBody.clientHeight + 100;
			});
		},
		isScrolling: () => isScrolling,
		onError: (message, error) => {
			console.error(message, error);
			// eslint-disable-next-line markpad/toasts-are-translated -- a pass-through: the sessions pass t() text, and the rest is developer detail beside String(error).
			addToast(`${message}: ${String(error)}`, 'error');
		},
		onDiskChangedUnderSave: (id) => externalChange.noteExternalChangeConflict(id),
		cancelPendingAutoSave,
		askClose: (title, diskMoved) =>
			askCustom(
				diskMoved
					? t('externalChange.message', settings.language)
					: t('modal.youHaveUnsavedChanges', settings.language).replace('{title}', title),
				{
					title: t('modal.unsavedChanges', settings.language),
					kind: 'warning',
					showSave: true,
				},
			),
		onCloseSaveNewerEdits: () => addToast(t('toast.savedNewerEdits', settings.language), 'info'),
		onCloseAutoSaveFailed: () => addToast(t('toast.autoSaveFailed', settings.language), 'error'),
		onPartialCopySaved: () => addToast(t('toast.partialCopySaved', settings.language), 'info'),
	});

	const externalChange = createExternalChange({
		tabManager,
		settings,
		documentSession,
		loadMarkdown,
		canCloseTab,
		readFile: (path) => commands.readFileContentChecked(path),
		editorLanguageFor,
		addToast,
		t,
	});
	const {
		saveContent,
		saveActiveTab,
		saveSilently,
		flushBeforeLeavingEditableMode,
		hasExternalChangeConflict,
		noteExternalChangeConflict,
		resolveExternalChangeByReloading,
		reloadFromDisk,
		compareExternalChange,
		resolveExternalChangeByKeepingBuffer,
	} = externalChange;

	const viewMode = createViewMode({
		tabManager,
		settings,
		documentSession,
		flushBeforeLeavingEditableMode,
		readFile: (path) => commands.readFileContentChecked(path),
		renderTabPreviewFromRaw,
		tick,
		addToast,
		t,
		get editorPane() {
			return editorPane;
		},
		get markdownBody() {
			return markdownBody;
		},
		get previewBlocks() {
			return previewBlocks;
		},
		get lineCoords() {
			return lineCoords;
		},
		readRendererLine: (line) => readRendererLine(line),
		getPreviewScrollSyncPosition,
		scrollPreviewToSyncPosition,
		getPreviewScrollAnchor,
	});
	const {
		handleEditorCursor,
		placePreviewCursor,
		handleEditorScrollSync,
		followPreviewScroll,
		syncEditorToPreviewScroll,
		toggleEditView,
		editSourceRangeAt,
		toggleSplitView,
		setViewMode,
	} = viewMode;

	async function persistWindowState(remember: boolean) {
		if (!remember) await windowSession.persistState(false);
		else if (settings.restoreStateOnReopen) await windowSession.persistState(true);
	}

	const windowExit = createWindowExit({
		tabManager,
		settings,
		appWindow,
		allWindows: getAllWindows,
		recovery: {
			isReady: () => recoveryReady,
			keep: () => unsavedRecovery.flush(recoverySnapshot(tabManager.tabs)),
			drop: () => unsavedRecovery.flush('[]'),
		},
		persistWindowState,
		canCloseTab,
		saveSilently,
		hasExternalChangeConflict,
		onAutoSaveFailed: () => addToast(t('toast.autoSaveFailed', settings.language), 'error'),
		settle: tick,
		loadMarkdown,
		setShowHome: (value) => (showHome = value),
		moveTabToWindow,
	});
	const {
		savePinnedTagIfNeeded,
		openPinnedTag,
		settleForUpdate,
		appExit,
		destroyWindowAfterTabsClosed,
		closeTabAndWindowIfLast,
		mergeSelfInto,
	} = windowExit;

	$effect(() => {
		const _ = tabManager.activeTabId;
		const container = untrack(() => layoutContainerEl);
		if (container) commitWithoutTransitions(container);
		showHome = false;
		findOpen = false;
	});

	const paneSlider = createPaneSlider();
	let panesShown: { tabId: string | null; shown: PanesShown } | null = null;

	$effect.pre(() => {
		const now = { tabId: tabManager.activeTabId, shown: { editor: hasEditorPane, viewer: hasPreviewPane } };
		untrack(() => {
			const last = panesShown;
			panesShown = now;
			if (!last || last.tabId !== now.tabId) return paneSlider.settle();
			const plan = planPaneSlide(last.shown, now.shown);
			if (plan && layoutContainerEl && editorPaneEl && viewerPaneEl)
				paneSlider.capture({ container: layoutContainerEl, editor: editorPaneEl, viewer: viewerPaneEl }, plan);
		});
	});

	$effect(() => {
		void isEditing;
		void isSplit;
		untrack(() => {
			if (layoutContainerEl && editorPaneEl && viewerPaneEl)
				paneSlider.play({ container: layoutContainerEl, editor: editorPaneEl, viewer: viewerPaneEl });
		});
	});

	followActiveFile(
		() => ({ id: tabManager.activeTabId, path: currentFile }),
		(tabId) => externalChange.catchUpOnShow(tabId, liveMode),
	);

	async function renderMarkdownPreview(raw: string) {
		const body = getMarkdownBodyWithoutFrontMatter(raw);
		return stampImageGeneration(await commands.renderMarkdown(body, true));
	}

	async function renderTabPreviewFromRaw(tab: Tab) {
		const rendered = await renderMarkdownPreview(tab.rawContent);
		tabManager.updateTabContent(tab.id, rendered);
		tab.previewedRawContent = tab.rawContent;
		await tick();
	}

	function frontMatterFieldId(key: string) {
		return `frontmatter-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
	}

	function tagsEqual(left: string[], right: string[]) {
		return left.length === right.length && left.every((value, index) => value === right[index]);
	}

	function focusAndSelect(node: HTMLInputElement) {
		requestAnimationFrame(() => {
			node.focus();
			node.select();
		});
	}

	function setFrontMatterCollapsed(collapsed: boolean) {
		frontMatterCollapsedByKey[frontMatterPanelKey] = collapsed;
	}

	function clearFrontMatterEditError(field: FrontMatterField) {
		frontMatterFields.clearEditError(field);
	}

	async function applyFrontMatter(tab: Tab, field: FrontMatterField, nextValue: () => unknown) {
		try {
			const nextRaw = updateFrontMatterField(tab.rawContent, field.key, nextValue());
			tabManager.updateTabRawContent(tab.id, nextRaw);
			clearFrontMatterEditError(field);
			await renderTabPreviewFromRaw(tab);
		} catch (error) {
			frontMatterFields.setEditError(field, error);
		}
	}

	const { handleFrontMatterEdit, handleFrontMatterListChange } = createFrontMatterEdit({
		tabManager,
		settings,
		documentSession,
		addToast,
		t,
		applyFrontMatter,
	});

	function getFrontMatterTagDraft(field: FrontMatterField) {
		return frontMatterFields.tagDraft(field);
	}

	function setFrontMatterTagDraft(field: FrontMatterField, value: string) {
		frontMatterFields.setTagDraft(field, value);
	}

	function clearFrontMatterTagDraft(field: FrontMatterField) {
		frontMatterFields.clearTagDraft(field);
	}

	function getFrontMatterTagEditIndex(field: FrontMatterField) {
		return frontMatterFields.tagEditIndex(field);
	}

	function getFrontMatterTagEditDraft(field: FrontMatterField, fallback: string) {
		return frontMatterFields.tagEditDraft(field, fallback);
	}

	function setFrontMatterTagEditDraft(field: FrontMatterField, value: string) {
		frontMatterFields.setTagEditDraft(field, value);
	}

	function startFrontMatterTagEdit(field: FrontMatterField, index: number, value: string) {
		frontMatterFields.startTagEdit(field, index, value);
	}

	function clearFrontMatterTagEdit(field: FrontMatterField) {
		frontMatterFields.clearTagEdit(field);
	}

	async function commitFrontMatterTagAdd(field: FrontMatterField) {
		const draft = getFrontMatterTagDraft(field);
		if (!draft.trim()) return;

		const currentItems = getFrontMatterListItems(field);
		const nextItems = addFrontMatterListItems(currentItems, [draft]);
		if (tagsEqual(currentItems, nextItems)) {
			clearFrontMatterTagDraft(field);
			return;
		}

		await handleFrontMatterListChange(field, nextItems);
		clearFrontMatterTagDraft(field);
	}

	async function removeFrontMatterTag(field: FrontMatterField, index: number) {
		const currentItems = getFrontMatterListItems(field);
		const nextItems = removeFrontMatterListItem(currentItems, index);
		if (tagsEqual(currentItems, nextItems)) return;

		await handleFrontMatterListChange(field, nextItems);
	}

	async function commitFrontMatterTagEdit(field: FrontMatterField, index: number) {
		if (getFrontMatterTagEditIndex(field) !== index) return;

		const draft = getFrontMatterTagEditDraft(field, '');
		const currentItems = getFrontMatterListItems(field);
		const nextItems = updateFrontMatterListItem(currentItems, index, draft);

		clearFrontMatterTagEdit(field);
		if (tagsEqual(currentItems, nextItems)) return;

		await handleFrontMatterListChange(field, nextItems);
	}

	function handleFrontMatterTagAddKeydown(event: KeyboardEvent, field: FrontMatterField) {
		if (event.key === 'Enter' || event.key === ',') {
			event.preventDefault();
			void commitFrontMatterTagAdd(field);
			return;
		}

		if (event.key === 'Escape') {
			event.preventDefault();
			clearFrontMatterTagDraft(field);
		}
	}

	function handleFrontMatterTagEditKeydown(event: KeyboardEvent, field: FrontMatterField, index: number) {
		if (event.key === 'Enter') {
			event.preventDefault();
			void commitFrontMatterTagEdit(field, index);
			return;
		}

		if (event.key === 'Escape') {
			event.preventDefault();
			clearFrontMatterTagEdit(field);
		}
	}

	async function loadMarkdown(filePath: string, options: LoadMarkdownOptions = {}) {
		return documentSession.loadMarkdown(filePath, options);
	}

	function openFromOutside(paths: readonly string[]) {
		return documentSession.openFiles(paths, (mode) => viewMode.setViewMode(mode === 'editor' ? 'edit' : mode));
	}

	function currentMermaidTheme() {
		return resolveMermaidTheme({
			theme: settings.theme,
			datasetThemeType: document.documentElement.dataset.themeType,
			systemPrefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
		});
	}

	async function renderRichContent(roots?: HTMLElement[]) {
		if (!markdownBody) return;
		const targets = roots ?? [markdownBody];
		if (targets.length === 0) return;

		await renderRichContentInto({
			roots: targets,
			mermaidTheme: currentMermaidTheme(),
			lineNumbers: untrack(() => settings.codeLineNumbers),
			collapseCodeBlocks: true,
			expandedCodeLines: untrack(() => activeExpandedCodeLines()),
			onCodeBlockToggle: (startLine, expanded) => setCodeBlockExpanded(startLine, expanded),
			onCopyCode: (code, label) => {
				commands.clipboardWriteText(code.replace(/\n$/, ''))
					.then(() => flashCopiedLabel(label))
					.catch((err) => {
						console.error('Failed to copy code:', err);
					});
			},
			onCopyDiagram: (container, button) => copyDiagram(container, button),
		});
	}

	const previewPatch = followPreviewPatch(() => previewBlocks, () => htmlContent, (host, htmlContent) => {
		const patch = patchHost(
			host,
			htmlContent,
			() => {
				const tab = tabManager.activeTab;
				return { filePath: tab?.path ?? '', foldOverrides: tab?.foldOverrides ?? NO_FOLD_OVERRIDES };
			},
			(scope) => foldLayout.current?.observe(scope),
		);
		for (const block of patch.inserted) setNonEditablePreviewWidgets(block);
		coldRestore.afterEnrichment(host, patch.inserted.length, renderRichContent(patch.inserted));
	});

	const coldRestore = createColdEnrichmentRestore({
		tabManager,
		tick,
		get markdownBody() {
			return markdownBody;
		},
		restore: (body, tab) => restorePreviewReadingPosition(body, tab, getPreviewScrollMax(body), measurePreviewBox),
	});

	followFoldLayout(foldLayout, () => previewBlocks, () => hasPreviewPane);

	$effect(() => {
		const _ = htmlContent;
		if (!findOpen || !findBar) return;
		tick().then(() => findBar?.reapply());
	});

	$effect(() => {
		const id = tabManager.activeTabId;
		const body = markdownBody;
		void currentFile;

		if (id && body) {
			untrack(() => {
				const tab = tabManager.tabs.find((t) => t.id === id);
				if (tab) restorePreviewReadingPosition(body, tab, getPreviewScrollMax(body), measurePreviewBox);
			});
		}
	});

	$effect(() => {
		if (markdownBody && !isEditing && tabManager.activeTabId) {
			tick().then(() => {
				if (!isEditing && previewBlocks && !activeTab?.isTruncated && previewBlocks.childElementCount === 0) {
					previewBlocks.focus({ preventScroll: true });
				} else {
					markdownBody?.focus({ preventScroll: true });
				}
			});
		}
	});

	function getPreviewScrollMax(target: HTMLElement) {
		return Math.max(0, target.scrollHeight - target.clientHeight);
	}

	function measurePreviewBox(node: AnchorNode): AnchorBox {
		if (!markdownBody) return { top: Number.NaN, height: Number.NaN };
		return measureAnchorBox(
			node as unknown as OffsetLayoutNode,
			markdownBody as unknown as OffsetLayoutNode,
		);
	}

	function getPreviewScrollSyncPosition(target: HTMLElement): ScrollSyncPosition {
		return previewScrollSyncPosition(target, getPreviewScrollMax(target), lineCoords, measurePreviewBox);
	}

	function scrollPreviewToSyncPosition(position: ScrollSyncPosition) {
		if (!markdownBody) return;
		const targetScroll = getPreviewScrollTopForSyncPosition(
			markdownBody,
			getPreviewScrollMax(markdownBody),
			position,
			lineCoords,
			measurePreviewBox,
		);
		if (targetScroll === null) return;

		const before = markdownBody.scrollTop;
		isProgrammaticScroll = true;
		markdownBody.scrollTop = targetScroll;
		if (markdownBody.scrollTop === before) isProgrammaticScroll = false;
	}

	let bufferLines = $derived(rawContent.split('\n'));
	const readRendererLine: SourceLineReader = (line) => bufferLines[lineCoords.toBufferLine(asRendererLine(line)) - 1];

	// --- Inline editing in Preview Mode ---
	function fallbackPreviewRange(): Range | null {
		if (!previewBlocks) return null;
		const range = document.createRange();
		range.selectNodeContents(previewBlocks);
		range.collapse(false);
		return range;
	}

	function getPreviewSelectionRange(): Range | null {
		if (!previewBlocks) return null;
		const sel = window.getSelection();
		if (!sel || sel.rangeCount === 0) return null;
		const range = sel.getRangeAt(0);
		return previewBlocks.contains(range.startContainer) && previewBlocks.contains(range.endContainer)
			? range.cloneRange()
			: null;
	}

	function previewCaretFromRange(range: AbstractRange | null): PreviewCaret | null {
		if (!range || !previewBlocks) return null;
		const el = range.startContainer.nodeType === 1
			? (range.startContainer as Element)
			: range.startContainer.parentElement;
		const pre = el?.closest('pre[data-sourcepos]');
		const code = pre?.querySelector('code');
		if (pre && code && previewBlocks.contains(pre)) {
			const startLine = codeBlockStartLine(pre);
			if (startLine !== null) {
				const probe = document.createRange();
				probe.setStart(code, 0);
				probe.setEnd(range.startContainer, range.startOffset);
				return { kind: 'code', startLine, offset: probe.toString().length };
			}
		}
		const mapped = sourceRangeFromDomRange(previewBlocks, range, readRendererLine);
		return mapped ? { kind: 'source', point: mapped.start } : null;
	}

	function runPreviewEdit(
		range: AbstractRange,
		intent: PreviewEditIntent,
		forceRerender = false,
		mutateDomWhenNoRerender = false,
	): { allowed: boolean; needsRerender: boolean } {
		const tab = tabManager.activeTab;
		if (!tab || !previewBlocks || isEditing || tab.isTruncated) {
			return { allowed: false, needsRerender: false };
		}

		const beforeRaw = tab.rawContent;
		const beforeCaret = previewCaretFromRange(range);
		const result = computePreviewEdit(previewBlocks, range, beforeRaw, lineCoords, intent);
		if (result.kind === 'blocked') return { allowed: false, needsRerender: false };
		if (result.kind === 'noop') return { allowed: true, needsRerender: false };

		const coalesce = intent.kind === 'insert' && intent.coalesce === true;
		previewUndo.record(tab.id, beforeRaw, result.nextRaw, beforeCaret, coalesce);

		if (result.lineDelta !== 0) {
			const expanded = activeExpandedCodeLines(tab.id);
			const shifted = shiftExpandedCodeLines(expanded, result.editStartLine, result.lineDelta);
			if (result.codeBlockStartLine !== undefined) shifted.add(result.codeBlockStartLine);
			expandedCodeLinesByTab.set(tab.id, shifted);
		} else if (result.codeBlockStartLine !== undefined) {
			activeExpandedCodeLines(tab.id).add(result.codeBlockStartLine);
		}

		const shouldRerender = forceRerender || result.needsRerender;
		tabManager.updateTabRawContent(tab.id, result.nextRaw);

		if (shouldRerender) {
			const tabId = tab.id;
			const targetCaret = result.caret;
			void renderTabPreviewFromRaw(tab).then(() => {
				if (tabManager.activeTabId !== tabId || !previewBlocks) return;
				restoreCaretForRaw(previewBlocks, targetCaret, tab.rawContent);
			});
			return { allowed: true, needsRerender: true };
		}

		tab.previewedRawContent = result.nextRaw;
		if (mutateDomWhenNoRerender && range instanceof Range) {
			if (intent.kind === 'insert') applySingleLineDomInsert(range, intent.text);
			else if (intent.kind === 'delete') applySingleLineDomDelete(range);
		}
		return { allowed: true, needsRerender: false };
	}

	async function applyPreviewUndoEntry(entry: { raw: string; caret: PreviewCaret | null }) {
		const tab = tabManager.activeTab;
		if (!tab || !previewBlocks) return;
		const tabId = tab.id;
		tabManager.updateTabRawContent(tab.id, entry.raw);
		await renderTabPreviewFromRaw(tab);
		if (tabManager.activeTabId !== tabId || !previewBlocks || !entry.caret) return;
		restoreCaretForRaw(previewBlocks, entry.caret, tab.rawContent);
	}

	async function previewUndoAction() {
		const tab = tabManager.activeTab;
		if (!tab || isEditing || tab.isTruncated) return;
		const entry = previewUndo.undo(tab.id, tab.rawContent, previewCaretFromRange(getPreviewSelectionRange()));
		if (entry) await applyPreviewUndoEntry(entry);
	}

	async function previewRedoAction() {
		const tab = tabManager.activeTab;
		if (!tab || isEditing || tab.isTruncated) return;
		const entry = previewUndo.redo(tab.id, tab.rawContent, previewCaretFromRange(getPreviewSelectionRange()));
		if (entry) await applyPreviewUndoEntry(entry);
	}

	function selectAllInPreview(target: EventTarget | null) {
		if (!previewBlocks) return;
		const container = selectAllTarget(target, previewBlocks);
		const range = document.createRange();
		range.selectNodeContents(container);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
	}

	function handlePreviewCompositionStart() {
		const tab = tabManager.activeTab;
		if (!tab || isEditing || tab.isTruncated || !previewBlocks) return;
		const range = getPreviewSelectionRange();
		previewComposing = true;
		previewComposition = {
			tabId: tab.id,
			raw: tab.rawContent,
			range,
			caret: previewCaretFromRange(range),
		};
	}

	function handlePreviewCompositionEnd(e: CompositionEvent) {
		previewComposing = false;
		const snap = previewComposition;
		previewComposition = null;
		const tab = tabManager.activeTab;
		if (!snap || !tab || tab.id !== snap.tabId || !previewBlocks || tab.isTruncated) return;
		if (!e.data || !snap.range) return;

		const result = computeRawPreviewEdit(previewBlocks, snap.range, snap.raw, {
			kind: 'insert',
			text: e.data,
		});
		if (result.kind !== 'applied') return;

		previewUndo.record(tab.id, snap.raw, result.nextRaw, snap.caret, false);
		tabManager.updateTabRawContent(tab.id, result.nextRaw);
		if (result.needsRerender) {
			const tabId = tab.id;
			void renderTabPreviewFromRaw(tab).then(() => {
				if (tabManager.activeTabId !== tabId || !previewBlocks) return;
				restoreCaretForRaw(previewBlocks, result.caret, tab.rawContent);
			});
		} else {
			tab.previewedRawContent = result.nextRaw;
		}
	}

	function handlePreviewBeforeInput(e: InputEvent) {
		if (previewComposing || !canEditPreview || !previewBlocks) return;
		if ((e.target as Element | null)?.closest('input, textarea, select, .frontmatter-panel')) return;

		const type = e.inputType;
		if (type === 'historyUndo') {
			e.preventDefault();
			void previewUndoAction();
			return;
		}
		if (type === 'historyRedo') {
			e.preventDefault();
			void previewRedoAction();
			return;
		}
		if (type === 'insertFromPaste' || type === 'deleteByCut') {
			e.preventDefault();
			return;
		}

		const targetRange = e.getTargetRanges()[0] ?? getPreviewSelectionRange();
		if (!targetRange) {
			e.preventDefault();
			return;
		}

		if (type === 'insertParagraph' || type === 'insertLineBreak') {
			e.preventDefault();
			runPreviewEdit(targetRange, { kind: 'newline' }, true);
			return;
		}

		if (type === 'insertText' || type === 'insertReplacementText') {
			const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
			if (!text) return;
			const outcome = runPreviewEdit(targetRange, {
				kind: 'insert',
				text,
				coalesce: type === 'insertText' && text.length === 1 && !/\s/.test(text),
			});
			if (!outcome.allowed || outcome.needsRerender) e.preventDefault();
			return;
		}

		const deleteDirection =
			type === 'deleteContentBackward' || type === 'deleteSoftLineBackward'
				? 'backward'
				: type === 'deleteContentForward' || type === 'deleteSoftLineForward'
					? 'forward'
					: type === 'deleteWordBackward'
						? 'word-backward'
						: type === 'deleteWordForward'
							? 'word-forward'
							: type === 'deleteContent'
								? 'range'
								: null;
		if (deleteDirection) {
			const outcome = runPreviewEdit(targetRange, { kind: 'delete', direction: deleteDirection });
			if (!outcome.allowed || outcome.needsRerender) e.preventDefault();
			return;
		}

		e.preventDefault();
	}

	function pasteTextIntoPreview(range: Range, text: string) {
		const renderMarkdown = activeTab?.rawContent === '' || /[`*#[\]_~>\n]/.test(text);
		runPreviewEdit(range, { kind: 'insert', text }, renderMarkdown, true);
	}

	function handlePreviewPaste(e: ClipboardEvent) {
		if (!canEditPreview || !activeTab || !previewBlocks) return;
		if ((e.target as Element | null)?.closest('input, textarea, select, .frontmatter-panel')) return;
		e.preventDefault();
		e.stopPropagation();

		const range = getPreviewSelectionRange() ?? fallbackPreviewRange();
		if (!range) return;

		const directText = e.clipboardData?.getData('text/plain') ?? '';
		if (directText) {
			pasteTextIntoPreview(range, directText);
			return;
		}

		const tabId = activeTab.id;
		const rawAtStart = activeTab.rawContent;
		void commands.clipboardReadText().then((clipText) => {
			if (!clipText || tabManager.activeTabId !== tabId || activeTab?.rawContent !== rawAtStart) return;
			pasteTextIntoPreview(range, clipText);
		}).catch(() => {});
	}

	function handlePreviewCut(e: ClipboardEvent) {
		if (!canEditPreview || !activeTab || !previewBlocks) return;
		if ((e.target as Element | null)?.closest('input, textarea, select, .frontmatter-panel')) return;
		const selection = window.getSelection();
		if (!selection || selection.isCollapsed || !selection.rangeCount) return;
		e.preventDefault();

		const range = getPreviewSelectionRange();
		if (!range) return;

		const { text, html } = copyableFlavours(selection, currentFile);
		if (e.clipboardData) {
			e.clipboardData.setData('text/plain', text);
			e.clipboardData.setData('text/html', html);
		}
		if (text) commands.clipboardWriteText(text).catch(() => {});
		runPreviewEdit(range, { kind: 'delete', direction: 'range' }, false, true);
	}

	function handlePreviewKeydown(e: KeyboardEvent) {
		const target = e.target as Element | null;
		if (!target) return;
		if (target.closest('input, textarea, select, .frontmatter-panel, .find-bar')) return;

		if (
			target.closest('.code-block-header') &&
			!target.closest('.code-block-toggle') &&
			(e.key === 'Enter' || e.key === ' ')
		) {
			const toggleBtn = target.closest('.code-block-header')?.querySelector<HTMLButtonElement>('.code-block-toggle');
			if (toggleBtn) {
				e.preventDefault();
				e.stopPropagation();
				toggleBtn.click();
			}
			return;
		}

		if (canEditPreview && previewBlocks) {
			const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
			const key = e.key.toLowerCase();

			if (mod && !e.shiftKey && (key === 'a' || e.code === 'KeyA')) {
				e.preventDefault();
				selectAllInPreview(target);
				return;
			}
			const historyAction = previewHistoryAction(e);
			if (historyAction) {
				e.preventDefault();
				if (historyAction === 'undo') void previewUndoAction();
				else void previewRedoAction();
				return;
			}
			if (e.key === 'Tab' && !mod && target.closest('pre > code')) {
				const range = getPreviewSelectionRange();
				if (range) {
					e.preventDefault();
					runPreviewEdit(range, { kind: 'insert', text: '\t' }, false, true);
				}
				return;
			}
		}

		if (target.closest('.markdown-blocks[contenteditable="true"]')) return;
		if (e.key === 'Enter' || e.key === ' ') handleLinkClick(e as unknown as MouseEvent);
	}

	let previewCursorBox = $state<{ top: number; left: number; height: number } | null>(null);
	let previewLayoutVersion = $state(0);

	$effect(() => {
		const host = previewBlocks;
		if (!host) return;
		const observer = new ResizeObserver(() => previewLayoutVersion++);
		observer.observe(host);
		return () => observer.disconnect();
	});

	$effect(() => {
		const cursor = viewMode.activeCursor;
		const shown = settings.previewCursor && cursor !== null && hasPreviewPane;
		void htmlContent;
		void previewLayoutVersion;
		if (!shown) {
			previewCursorBox = null;
			return;
		}
		tick().then(() => {
			previewCursorBox = measurePreviewCursor(cursor);
		});
	});

	function measurePreviewCursor(cursor: { line: BufferLine; column: number }) {
		if (!previewBlocks || !markdownBody) return null;
		const at = pointAtSource(previewBlocks, { line: lineCoords.toRendererLine(cursor.line), column: cursor.column }, readRendererLine);
		if (!at) return null;

		const range = document.createRange();
		range.setStart(at.node, at.offset);
		const rect = range.getClientRects()[0] ?? (at.node instanceof Element ? at.node : at.node.parentElement)?.getBoundingClientRect();
		if (!rect || rect.height === 0) return null;

		const body = markdownBody.getBoundingClientRect();
		return {
			top: rect.top - body.top + markdownBody.scrollTop,
			left: rect.left - body.left + markdownBody.scrollLeft,
			height: rect.height,
		};
	}

	let annotationsByTab = $state.raw<Record<string, { source: string; marks: Annotation[] }>>({});
	let activeAnnotations = $derived.by(() => {
		const entry = tabManager.activeTabId ? annotationsByTab[tabManager.activeTabId] : undefined;
		return settings.previewAnnotations && entry && entry.source === rawContent ? entry.marks : [];
	});
	const canAnnotate = typeof CSS !== 'undefined' && 'highlights' in CSS;

	function setAnnotations(marks: Annotation[]) {
		const tabId = tabManager.activeTabId;
		if (tabId) annotationsByTab = { ...annotationsByTab, [tabId]: { source: rawContent, marks } };
	}

	function selectionAnnotation(): Annotation | null {
		const selection = window.getSelection();
		if (!previewBlocks || !selection || selection.isCollapsed || !selection.rangeCount) return null;
		const range = selection.getRangeAt(0);
		return previewBlocks.contains(range.commonAncestorContainer) ? annotationOf(previewBlocks, range, readRendererLine) : null;
	}

	function annotationPointAt(e: MouseEvent) {
		const caret = previewBlocks && document.caretRangeFromPoint(e.clientX, e.clientY);
		return caret ? sourceAtPoint(previewBlocks!, { node: caret.startContainer, offset: caret.startOffset }, readRendererLine) : null;
	}

	const annotationHighlight = canAnnotate ? new Highlight() : null;
	const occurrenceHighlight = canAnnotate ? new Highlight() : null;
	if (annotationHighlight && occurrenceHighlight) {
		CSS.highlights.set('markpad-annotation', annotationHighlight);
		CSS.highlights.set('markpad-occurrence', occurrenceHighlight);
	}

	function refill(highlight: Highlight, ranges: Range[]) {
		highlight.clear();
		for (const range of ranges) highlight.add(range);
	}

	$effect(() => {
		if (!annotationHighlight) return;
		const marks = activeAnnotations;
		const host = previewBlocks;
		void htmlContent;
		tick().then(() => {
			refill(annotationHighlight, host ? marks.map((mark) => rangeOf(host, mark, readRendererLine)).filter((range) => range !== null) : []);
		});
	});

	const OCCURRENCE_MAX_LENGTH = 100;
	const OCCURRENCE_LIMIT = 1000;

	function occurrenceText(): string | null {
		const selection = window.getSelection();
		if (!previewBlocks || !selection || selection.isCollapsed || !selection.rangeCount) return null;
		if (!previewBlocks.contains(selection.getRangeAt(0).commonAncestorContainer)) return null;
		const text = selection.toString();
		return text.trim() !== '' && !text.includes('\n') && text.length <= OCCURRENCE_MAX_LENGTH ? text : null;
	}

	function occurrenceAnnotations(text: string): Annotation[] {
		if (!previewBlocks) return [];
		const found: Annotation[] = [];
		for (const range of occurrenceRanges(previewBlocks, text, OCCURRENCE_LIMIT)) {
			const mark = annotationOf(previewBlocks, range, readRendererLine);
			if (mark && !overlapping([...activeAnnotations, ...found], mark).length) found.push(mark);
		}
		return found;
	}

	$effect(() => {
		if (!occurrenceHighlight || !settings.previewOccurrences) return;
		const update = () => {
			const text = occurrenceText();
			refill(occurrenceHighlight, text ? occurrenceRanges(previewBlocks!, text, OCCURRENCE_LIMIT) : []);
		};
		document.addEventListener('selectionchange', update);
		return () => {
			document.removeEventListener('selectionchange', update);
			occurrenceHighlight.clear();
		};
	});

	function getPreviewScrollAnchor(target: HTMLElement): RendererLine | null {
		return previewScrollAnchor(target, measurePreviewBox);
	}

	let isScrolling = $state(false);
	let scrollIdleTimer: ReturnType<typeof setTimeout>;

	let previewLeads = true;
	function noteInput(e: Event) {
		const target = e.target as Node;
		if (editorPaneEl?.contains(target)) previewLeads = false;
		else if (layoutContainerEl?.contains(target)) previewLeads = true;
	}

	function handleScroll(e: Event) {
		const target = e.target as HTMLElement;

		isAtBottom = Math.abs(target.scrollHeight - target.scrollTop - target.clientHeight) < 100;

		isScrolling = true;
		clearTimeout(scrollIdleTimer);
		scrollIdleTimer = setTimeout(() => {
			isScrolling = false;
		}, 300);

		if (tabManager.activeTabId) tabManager.updateTabScroll(tabManager.activeTabId, target.scrollTop);

		if (isProgrammaticScroll) {
			isProgrammaticScroll = false;
			return;
		}

		if (tabManager.activeTabId) {
			if (target.scrollHeight > target.clientHeight) {
				const percentage = target.scrollTop / (target.scrollHeight - target.clientHeight);
				tabManager.updateTabScrollPercentage(tabManager.activeTabId, percentage);
			}

			followPreviewScroll(target);
		}

		if (previewLeads) syncEditorToPreviewScroll(target);
	}

	const foldHost: FoldHost = {
		get root() {
			return previewBlocks ?? null;
		},
		get folds() {
			return foldOverrides;
		},
		setFolds(next) {
			if (tabManager.activeTabId) tabManager.setTabFoldOverrides(tabManager.activeTabId, next);
		},
	};

	function findAnchorTarget(anchor: string): HTMLElement | null {
		for (const id of anchorIdCandidates(anchor)) {
			const el =
				(previewBlocks?.querySelector(`[id="${CSS.escape(id)}"]`) as HTMLElement | null) ||
				(previewBlocks?.querySelector(`[name="${CSS.escape(id)}"]`) as HTMLElement | null);
			if (el) return el;
		}
		return null;
	}

	function scrollToAnchor(anchor: string, options: { pushHistory?: boolean } = {}) {
		const el = findAnchorTarget(anchor);
		if (el && markdownBody) {
			if (options.pushHistory !== false) pushScrollHistory();
			markdownBody.scrollTo({ top: anchorScrollTop(markdownBody, el), behavior: jumpBehavior });
			return true;
		}
		return false;
	}

	async function scrollToAnchorWhenReady(anchor: string, options: { pushHistory?: boolean } = {}, expectedFile = currentFile) {
		const baseAttempts = 20;
		const maxAttempts = 60;
		for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
			if (expectedFile && currentFile !== expectedFile) return false;
			await tick();
			if (scrollToAnchor(anchor, options)) return true;
			const isFullDocumentLoading = tabManager.activeTabId ? loadingTabs.includes(tabManager.activeTabId) : false;
			if (attempt >= baseAttempts && !isFullDocumentLoading) return false;
			await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 50 : 250));
		}
		return false;
	}

	function openRelativeMarkdownTarget(target: RelativeMarkdownTarget) {
		return openRelativeTarget(target, {
			currentFile,
			canonicalizePath,
			scrollToAnchorWhenReady,
			scrollToTop: () => {
				if (!markdownBody) return;
				pushScrollHistory();
				markdownBody.scrollTo({ top: 0, behavior: jumpBehavior });
			},
			get activeTabId() { return tabManager.activeTabId; },
			canCloseTab,
			loadMarkdown: (path) => loadMarkdown(path, { navigate: true }),
		});
	}

	async function openMarkdownTargetInNewTab(target: RelativeMarkdownTarget) {
		const resolved = resolveMarkdownTargetPath(currentFile, target);
		if (!resolved) return;

		await documentSession.openInNewTab(resolved);
		if (target.hash) {
			await scrollToAnchorWhenReady(target.hash, { pushHistory: false }, tabManager.activeTab?.path);
		}
	}

	async function openMarkdownTargetInBackground(target: RelativeMarkdownTarget) {
		const resolved = resolveMarkdownTargetPath(currentFile, target);
		if (resolved) await documentSession.openInBackgroundTab(resolved, target.hash || undefined);
	}

	function handleLinkClick(e: MouseEvent) {
		if (handleInlineCodeCopyClick(e, (text) => commands.clipboardWriteText(text))) return;
		if (canEditPreview && previewBlocks && e.target === markdownBody && window.getSelection()?.isCollapsed) {
			previewBlocks.focus({ preventScroll: true });
			if (previewBlocks.childElementCount === 0) {
				const r = fallbackPreviewRange();
				const sel = window.getSelection();
				if (r && sel) {
					sel.removeAllRanges();
					sel.addRange(r);
				}
			}
		}
		return handlePreviewClick(e, {
			hideTooltip: () => { tooltip.show = false; },
			toggleFold: (target, recursive) => toggleFoldFromClick(foldHost, target, recursive),
			scrollToAnchor: (id) => scrollToAnchorWhenReady(id),
			opensInNewTab: (event) => opensInNewTab(settings.osType, event, settings.linksOpenInNewTab),
			openInNewTab: openMarkdownTargetInNewTab,
			openHere: openRelativeMarkdownTarget,
			zoom: (data) => { zoomData = data; },
			placeCursor: placePreviewCursor,
		});
	}

	async function handleTaskCheckboxChange(event: Event) {
		const checkbox = event.target as HTMLInputElement;
		if (checkbox.tagName !== 'INPUT' || checkbox.type !== 'checkbox' || !checkbox.hasAttribute('data-task-checkbox')) return;

		const nowChecked = checkbox.checked;
		if (!(await toggleTaskCheckbox(checkbox, nowChecked))) {
			checkbox.checked = !nowChecked;
		}
	}

	async function toggleTaskCheckbox(checkbox: HTMLInputElement, nowChecked: boolean): Promise<boolean> {
		const sourcePosition = checkbox.closest('li')?.getAttribute('data-sourcepos');
		const sourceLine = Number(sourcePosition?.match(/^(\d+):/)?.[1]);
		if (!Number.isInteger(sourceLine) || sourceLine < 1) return false;
		if (!(await documentSession.toggleTaskCheckbox(sourceLine, nowChecked))) return false;
		const li = checkbox.closest('li');
		if (li) {
			li.classList.toggle('task-done', nowChecked);
		}
		return true;
	}

	function saveRecentFile(path: string) {
		recentFileList.save(path);
	}

	function loadRecentFiles() {
		recentFileList.load();
	}

	function deleteRecentFile(path: string) {
		recentFileList.remove(path);
	}

	$effect(() => {
		if (typeof window === 'undefined') return;
		return recentFileList.listen(window);
	});

	function removeRecentFile(path: string, event: MouseEvent) {
		event.stopPropagation();
		deleteRecentFile(path);
	}

	async function canCloseTab(tabId: string): Promise<boolean> {
		return documentSession.canCloseTab(tabId);
	}

	$effect(() => {
		const range = viewMode.pendingEditReveal;
		if (!range || !editorPane) return;

		viewMode.pendingEditReveal = null;
		editorPane.revealSourceRange(range.startLine, range.endLine);
	});

	let lineCoords = $derived(lineCoordinates(rawContent));

	async function saveContentAs(): Promise<boolean> {
		return documentSession.saveContentAs();
	}

	let activeExternalChangeConflict = $derived(
		tabManager.activeTabId ? hasExternalChangeConflict(tabManager.activeTabId) : false,
	);

	$effect(() => externalChange.closeStaleComparison());

	$effect(() => {
		if (!settings.autoSave) {
			untrack(() => {
				for (const t of autoSaveTimers.values()) clearTimeout(t);
				autoSaveTimers.clear();
				lastContentRefByTab.clear();
			});
			return;
		}

		const snapshot = tabManager.tabs.map((tab) => ({
			id: tab.id,
			path: tab.path,
			isDirty: tab.isDirty,
			// Inline preview edits make non-truncated preview tabs auto-saveable too.
			editable: tab.isEditing || tab.isSplit || !tab.isTruncated,
			contentRef: tab.rawContent,
			hasPendingConflict: hasExternalChangeConflict(tab.id),
			decodedLossily: tab.hasReplacementChars,
		}));

		untrack(() => {
			const seenIds = new Set<string>();
			for (const s of snapshot) {
				seenIds.add(s.id);
				const eligible = isAutoSaveEligible(s, documentSession.isLossySaveRefused);
				const prevRef = lastContentRefByTab.get(s.id);
				const refChanged = prevRef !== s.contentRef;

				if (!eligible) {
					const existing = autoSaveTimers.get(s.id);
					if (existing) {
						clearTimeout(existing);
						autoSaveTimers.delete(s.id);
					}
					lastContentRefByTab.delete(s.id);
					continue;
				}

				if (!refChanged && autoSaveTimers.has(s.id)) {
					continue;
				}

				const existing = autoSaveTimers.get(s.id);
				if (existing) clearTimeout(existing);
				lastContentRefByTab.set(s.id, s.contentRef);
				const timer = setTimeout(() => {
					autoSaveTimers.delete(s.id);
					saveSilently(s.id).then(
						(ok) => {
							if (!ok) {
								console.error('Auto-save failed for tab', s.id);
								if (!autoSaveFailureNeedsToast(s.id, { isLossySaveRefused: documentSession.isLossySaveRefused, hasExternalChangeConflict })) return;
								addToast(
									t('toast.autoSaveFailed', settings.language),
									'error',
								);
							}
						},
						(e) => {
							console.error('Auto-save threw for tab', s.id, e);
							addToast(
								t('toast.autoSaveFailed', settings.language),
								'error',
							);
						},
					);
				}, AUTO_SAVE_DEBOUNCE_MS);
				autoSaveTimers.set(s.id, timer);
			}
			for (const id of [...autoSaveTimers.keys()]) {
				if (!seenIds.has(id)) {
					clearTimeout(autoSaveTimers.get(id)!);
					autoSaveTimers.delete(id);
				}
			}
			for (const id of [...lastContentRefByTab.keys()]) {
				if (!seenIds.has(id)) lastContentRefByTab.delete(id);
			}
		});
	});

	async function exportAsHtml() {
		const tab = tabManager.activeTab;
		const result = await _exportHtml(
			exportContextFrom(settings, {
				rawContent,
				tabTitle: tab?.title || '',
				tabPath: tab?.path || '',
				mermaidTheme: currentMermaidTheme(),
			}),
		);
		if (result?.missingImages) {
			addToast(
				t('toast.exportedHtmlMissingImages', settings.language).replace(
					'{{count}}',
					String(result.missingImages),
				),
				'warning',
			);
		}
		if (result?.path) {
			const openResult = await askToOpenExportedFile(result.path, 'HTML', {
				ask,
				openPath,
				labels: {
					title: t('modal.openExportedFileTitle', settings.language),
					message: t('modal.openExportedHtmlMessage', settings.language),
				},
				onError: (error) => {
					console.error('Failed to open exported HTML file', result.path, error);
				},
			});
			if (openResult === 'failed') {
				addToast(t('toast.openExportedFileFailed', settings.language), 'error');
			}
		}
	}

	let pdfExporting = false;
	async function exportAsPdf() {
		if (!hasExportableDocument(tabManager.activeTab?.rawContent)) return;
		const tab = tabManager.activeTab;
		if (!printRootEl || pdfExporting) return;
		pdfExporting = true;
		let progressToast: string | null = null;
		let path: string | null = null;
		try {
			path = await _exportPdf({
				...exportContextFrom(settings, {
					rawContent,
					tabTitle: tab?.title || '',
					tabPath: tab?.path || '',
					mermaidTheme: currentMermaidTheme(),
				}),
				osType: settings.osType,
				printRoot: printRootEl,
				onStart: () => {
					progressToast = addToast(t('toast.exportingPdf', settings.language), 'info', true);
				},
			});
		} catch (error) {
			console.error('Failed to export PDF', error);
			addToast(t('toast.exportPdfFailed', settings.language), 'error');
		} finally {
			if (progressToast) removeToast(progressToast);
			pdfExporting = false;
		}
		if (!path) return;
		const openResult = await askToOpenExportedFile(path, 'PDF', {
			ask,
			openPath,
			labels: {
				title: t('modal.openExportedFileTitle', settings.language),
				message: t('modal.openExportedPdfMessage', settings.language),
			},
			onError: (error) => {
				console.error('Failed to open exported PDF file', path, error);
			},
		});
		if (openResult === 'failed') {
			addToast(t('toast.openExportedFileFailed', settings.language), 'error');
		}
	}

	function handleNewFile() {
		tabManager.addNewTab();
		showHome = false;
	}

	function openWithSystem(path: string) {
		return openPathWithSystem(path, {
			isLaunchable: (p) => commands.isLaunchablePath(p),
			reveal: (p) => commands.openFileFolder(p),
			openPath,
			revealed: (p) => addToast(t('toast.launchableLinkRevealed', settings.language).replace('{{target}}', p), 'info'),
			openFailed: (p) => addToast(t('toast.openFailed', settings.language).replace('{{target}}', p), 'error'),
		});
	}

	async function selectFolder() {
		const selected = await open({ directory: true, multiple: false });
		if (typeof selected === 'string') await folderManager.open(selected);
	}

	function openFolderEntry(entry: FolderEntry, openable: boolean) {
		if (openable) {
			showHome = false;
			void loadMarkdown(entry.path);
		} else {
			void openWithSystem(entry.path);
		}
	}

	async function selectFile() {
		const selected = await open({
			multiple: true,
			filters: MARKDOWN_OPEN_FILTERS,
		});
		if (!selected) return;
		const paths = Array.isArray(selected) ? selected : [selected];
		for (const path of paths) await loadMarkdown(path);
	}

	function toggleHome() {
		showHome = !showHome;
	}

	async function closeFile() {
		if (!tabManager.activeTabId) {
			await destroyWindowAfterTabsClosed();
			return;
		}

		await closeTabAndWindowIfLast(tabManager.activeTabId);
	}

	async function closeTabsWithConfirmation(tabIds: string[]) {
		for (const tabId of tabIds) {
			if (!(await canCloseTab(tabId))) return;
			tabManager.closeTab(tabId);
		}
	}

	async function closeWindowTag() {
		await savePinnedTagIfNeeded();
		await closeTabsWithConfirmation(tabManager.tabs.map((tab) => tab.id));
		if (tabManager.tabs.length === 0) tabManager.setWindowTag(null);
	}

	async function openFileLocation() {
		if (currentFile) await commands.openFileFolder(currentFile);
	}

	function toggleLiveMode() {
		settings.liveMode = !settings.liveMode;
	}

	async function saveImageAs(src: string) {
		await saveImageAsFile(src, {
			save,
			copyFile: (from, dest) => commands.copyFile(from, dest),
			toast: addToast,
			language: () => settings.language,
		});
	}

	async function saveDiagramAs(container: HTMLElement) {
		const svg = container.querySelector('svg')?.outerHTML;
		if (!svg) return;
		const dest = await save({
			defaultPath: 'diagram.svg',
			filters: [{ name: 'SVG Image', extensions: ['svg'] }]
		});
		if (dest) {
			try {
				await commands.saveFileContent(dest, svg, 'UTF-8');
				addToast(t('toast.diagramSavedAsSVG', settings.language));
			} catch (e) {
				addToast(`${t('toast.failedToSaveDiagram', settings.language)}: ${e}`, 'error');
			}
		}
	}

	async function copyDiagram(container: HTMLElement, button?: HTMLElement) {
		try {
			await commands.clipboardWriteImage(await diagramToPngBase64(container));
			if (button) flashCopiedLabel(button);
			else addToast(t('toast.diagramCopied', settings.language));
		} catch (e) {
			addToast(`${t('toast.failedToCopyDiagram', settings.language)}: ${e}`, 'error');
		}
	}

	function showEditorContextMenu(e: MouseEvent) {
		if (!editorPane) return;
		e.preventDefault();

		docContextMenu = {
			show: true,
			x: e.clientX,
			y: e.clientY,
			items: editorContextMenuItems(() => editorPane, settings.language, settings.osType),
		};
	}

	function handleCopy(e: ClipboardEvent) {
		handlePreviewCopy(e, currentFile);
	}

	function handleContextMenu(e: MouseEvent) {
		const menu = contextMenuFor(e.target as HTMLElement, { modalOpen: modalState.show, inApp: mode === 'app' });
		if (menu === 'editor') {
			showEditorContextMenu(e);
			return;
		}
		if (menu !== 'document') return;
		e.preventDefault();

		const lang = settings.language;
		const modifier = modifierFor(settings.osType);
		const chord = (c: string) => formatChord(c, modifier);
		const savedRange = getPreviewSelectionRange();
		const selectedText = window.getSelection()?.toString() ?? '';
		const hasSelection = selectedText.length > 0;
		const tabId = activeTab?.id ?? '';
		const rawAtOpen = activeTab?.rawContent ?? '';

		const link = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null;
		const linkTarget = link ? getRelativeMarkdownTarget(link.getAttribute('href') || '') : null;
		const linkItems: ContextMenuItem[] =
			linkTarget && resolveMarkdownTargetPath(currentFile, linkTarget)
				? [
						{ label: t('menu.openInNewTab', lang), onClick: () => openMarkdownTargetInNewTab(linkTarget) },
						{ separator: true },
					]
				: [];

		const heading = (e.target as HTMLElement).closest('h1, h2, h3, h4, h5, h6');
		let copyRefItem: ContextMenuItem[] = [];
		if (heading) {
			const text = headingText(heading);
			const slug = headingSlug(heading);
			copyRefItem = [
				{ label: t('menu.copyReference', lang), onClick: () => copyHeadingReference(text, slug) },
				{ separator: true },
			];
		}

		let mediaItems: ContextMenuItem[] = imageMenuItems(e.target as HTMLElement, lang, saveImageAs);
		const editAtTarget = editSourceRangeAt(e);

		const selected = canAnnotate && settings.previewAnnotations ? selectionAnnotation() : null;
		const selectedOccText = selected ? occurrenceText() : null;
		const hit = !canAnnotate || !settings.previewAnnotations ? [] : selected ? overlapping(activeAnnotations, selected) : (() => {
			const at = annotationPointAt(e);
			return at ? hitAt(activeAnnotations, at) : [];
		})();
		const textOf = (mark: Annotation) => (previewBlocks && rangeOf(previewBlocks, mark, readRendererLine)?.toString()) ?? null;
		const hitText = hit.length === 1 ? textOf(hit[0]) : null;
		const sameText = hitText ? activeAnnotations.filter((mark) => textOf(mark) === hitText) : [];
		const annotationItems: ContextMenuItem[] = hit.length
			? [{ label: t('menu.removeTemporaryHighlight', lang), onClick: () => {
				setAnnotations(activeAnnotations.filter((mark) => !hit.includes(mark)));
				window.getSelection()?.removeAllRanges();
			} }, ...(sameText.length > 1 ? [{ label: t('menu.removeTemporaryHighlightAll', lang), onClick: () => {
				setAnnotations(activeAnnotations.filter((mark) => !sameText.includes(mark)));
				window.getSelection()?.removeAllRanges();
			} }] : [])]
			: selected
				? [{ label: t('menu.temporaryHighlight', lang), onClick: () => {
					setAnnotations([...activeAnnotations, selected]);
					window.getSelection()?.removeAllRanges();
				} }, ...(selectedOccText ? [{ label: t('menu.temporaryHighlightAll', lang), onClick: () => {
					setAnnotations([...activeAnnotations, ...occurrenceAnnotations(selectedOccText)]);
					window.getSelection()?.removeAllRanges();
				} }] : [])]
				: [];

		const mermaidDiag = (e.target as HTMLElement).closest('.mermaid-diagram');
		if (mermaidDiag) {
			mediaItems = [
				{ label: t('menu.copyDiagramAsImage', lang), onClick: () => copyDiagram(mermaidDiag as HTMLElement) },
				{ label: t('menu.saveDiagramAsSvg', lang), onClick: () => saveDiagramAs(mermaidDiag as HTMLElement) },
				{ separator: true }
			];
		}

		const menuTarget = e.target;
		const canUndo = !!tabId && canEditPreview && previewUndo.canUndo(tabId, rawAtOpen);
		const canRedo = !!tabId && canEditPreview && previewUndo.canRedo(tabId, rawAtOpen);

		docContextMenu = {
			show: true,
			x: e.clientX,
			y: e.clientY,
			items: [
				...linkItems,
				...copyRefItem,
				...mediaItems,
				{
					label: t('menu.undo', lang),
					shortcut: chord('Mod+Z'),
					disabled: !canUndo,
					onClick: () => void previewUndoAction(),
				},
				{
					label: t('menu.redo', lang),
					shortcut: chord(modifier === 'Cmd' ? 'Mod+Shift+Z' : 'Mod+Y'),
					disabled: !canRedo,
					onClick: () => void previewRedoAction(),
				},
				{ separator: true },
				{
					label: t('menu.cut', lang),
					disabled: !hasSelection || !canEditPreview || !savedRange,
					onClick: () => {
						if (!savedRange || !selectedText) return;
						commands.clipboardWriteText(selectedText).catch(console.error);
						runPreviewEdit(savedRange, { kind: 'delete', direction: 'range' }, false, true);
					},
				},
				{
					label: t('menu.copy', lang),
					disabled: !hasSelection,
					onClick: () => {
						if (selectedText) commands.clipboardWriteText(selectedText).catch(console.error);
					},
				},
				{
					label: t('menu.paste', lang),
					disabled: !canEditPreview || !previewBlocks,
					onClick: () => {
						const pasteRange = savedRange ?? fallbackPreviewRange();
						if (!pasteRange) return;
						void commands.clipboardReadText().then((clipText) => {
							if (!clipText || tabManager.activeTabId !== tabId || activeTab?.rawContent !== rawAtOpen) return;
							pasteTextIntoPreview(pasteRange, clipText);
						}).catch(() => {});
					},
				},
				...annotationItems,
				{
					label: t('menu.selectAll', lang),
					onClick: () => selectAllInPreview(menuTarget),
				},
				{ separator: true },
				{ label: t('menu.openFileLocation', lang), onClick: openFileLocation, disabled: !currentFile },
				{ label: t('menu.edit', lang), onClick: editAtTarget },
				{ separator: true },
				{ label: t('menu.closeFile', lang), onClick: closeFile },
			],
		};
	}

	function linkAt(target: EventTarget | null): HTMLAnchorElement | null {
		const link = target instanceof Element ? target.closest('a') : null;
		return link instanceof HTMLAnchorElement ? link : null;
	}

	function handleMouseOver(event: MouseEvent) {
		if (mode !== 'app') return;
		const anchor = linkAt(event.target);
		if (!anchor) return;
		const label = linkTooltipFor(anchor, { findAnchorTarget, footnoteRoot: previewBlocks });
		if (label) {
			const rect = anchor.getBoundingClientRect();
			tooltip = { show: true, ...label, shortcut: '', x: rect.left + rect.width / 2, y: rect.top - 8, align: 'top' };
		}
	}

	function handleMouseOut(event: MouseEvent) {
		if (linkAt(event.target)) tooltip.show = false;
	}

	async function handleDocumentClick(event: MouseEvent) {
		if (mode !== 'app') return;
		const selection = window.getSelection();
		if (selection && !selection.isCollapsed) return;
		const anchor = linkAt(event.target);
		if (!anchor) return;
		await followLink(event, anchor);
	}

	function handleLinkMiddleClick(event: MouseEvent) {
		return handlePreviewMiddleClick(event, linkAt(event.target), {
			openInBackgroundTab: openMarkdownTargetInBackground,
			follow: followLink,
		});
	}

	function followLink(event: MouseEvent, anchor: HTMLAnchorElement) {
		return followDocumentLink(event, anchor, {
			currentFile,
			openHere: openRelativeMarkdownTarget,
			openWithSystem,
			openUrl,
			openFailed: (rawHref) => addToast(t('toast.openFailed', settings.language).replace('{{target}}', rawHref), 'error'),
		});
	}

	function handleWheel(e: WheelEvent) {
		if (e.ctrlKey || e.metaKey) {
			settings.zoomBy(wheelZoomFactor(e.deltaY));
		}
	}

	let previewRenderRevision = 0;

	$effect(() => {
		const tab = tabManager.activeTab;
		const renderRevision = ++previewRenderRevision;
		if (tab && refreshesPreviewCache(tab, () => isEditing, () => settings.showToc)) {
			const tabId = tab.id;
			const rawContent = tab.rawContent;
			if (tab.previewedRawContent === rawContent) return;

			const timer = setTimeout(() => {
				renderMarkdownPreview(rawContent)
					.then((rendered) => {
						const currentTab = tabManager.activeTab;
						if (
							previewRenderRevision !== renderRevision ||
							tabManager.activeTabId !== tabId ||
							currentTab?.rawContent !== rawContent
						) return;
						tabManager.updateTabContent(tabId, rendered);
						currentTab.previewedRawContent = rawContent;
					})
					.catch(console.error);
			}, 120);

			return () => clearTimeout(timer);
		}
	});

	$effect(() => {
		window.addEventListener('auxclick', blockMiddleClickNavigation, true);
		window.addEventListener('click', blockMiddleClickNavigation, true);
		return () => {
			window.removeEventListener('auxclick', blockMiddleClickNavigation, true);
			window.removeEventListener('click', blockMiddleClickNavigation, true);
		};
	});

	$effect(() => {
		if (!tabManager.activeTab?.unread) return;
		untrack(() => void documentSession.readActiveIfUnread().then((anchor) => {
			if (anchor) void scrollToAnchorWhenReady(anchor, { pushHistory: false }, tabManager.activeTab?.path);
		}));
	});

	function keyContext(): KeyContext {
		const active = document.activeElement as Node | null;
		return {
			mode,
			osType: settings.osType,
			isSplit: !!tabManager.activeTab?.isSplit,
			overlayOpen: showSettings || modalState.show || promptModal.show || openFilePicker.state.show || showHome,
			dialogOpen: modalState.show || promptModal.show || openFilePicker.state.show || shortcutRecording.active,
			isEditing,
			editorHasFocus: !!editorPaneEl && !!active && editorPaneEl.contains(active),
		};
	}

	const viewerCommands = viewerCommandTable({
		settings,
		tabManager,
		reloadFromDisk,
		carryActiveTabToNextWindow,
		closeFile,
		handleNewFile,
		openNewWindow,
		selectFile,
		appExit,
		toggleSplitView,
		toggleLiveMode,
		toggleEditView,
		saveContentAs,
		saveActiveTab,
		handleUndoCloseTab,
		navigateFileHistory,
		openSettings: () => (showSettings = true),
		toggleHome,
		exportAsPdf,
		openFileLocation,
		triggerFindAction,
		setAllFolds: (collapsed) => setAllFolds(foldHost, collapsed),
	});

	function runViewerCommand(command: ViewerCommand) {
		viewerCommands[command]();
	}

	let menuRevision = $state(0);
	let focusKnown = $state(false);
	let titleBar = $state<{ openTagEditor: () => void } | undefined>();

	$effect(() => {
		if (settings.osType !== 'macos' || !focusKnown || !isFocused) return;
		void menuRevision;
		const model = buildMenuModel({
			language: settings.language,
			viewMode: activeTab ? viewModeOf(activeTab) : null,
			liveMode,
			hasEditorPane,
			showToc: settings.showToc,
			showTabs: settings.showTabs,
			showEditorToolbar: settings.showEditorToolbar,
			previewFullWidth: settings.previewFullWidth,
			withoutAccelerators: shortcutRecording.active,
		});
		void installAppMenu(model, runMenuAction, () => isFocused);
	});

	function runMenuAction(action: MenuAction) {
		menuRevision++;
		if ('viewer' in action && action.viewer === 'app-exit') return void appExit();
		const context = keyContext();
		if (context.mode !== 'app' || context.dialogOpen) return;
		if ('viewer' in action) return runViewerCommand(action.viewer);
		if ('editor' in action) return editorPane?.runEditorAction(action.editor);
		switch (action.app) {
			case 'check-updates':
				return updateStore.openDialog();
			case 'open-folder':
				return void selectFolder();
			case 'close-folder':
				return void folderManager.close();
			case 'export-html':
				return void exportAsHtml();
			case 'toggle-toc':
				settings.showToc = !settings.showToc;
				return;
			case 'toggle-editor-toolbar':
				settings.showEditorToolbar = !settings.showEditorToolbar;
				return;
			case 'toggle-full-width':
				settings.previewFullWidth = !settings.previewFullWidth;
				return;
			case 'merge-windows':
				return void mergeAllWindowsHere();
			case 'set-window-tag':
				return titleBar?.openTagEditor();
		}
	}

	function handleKeyDown(e: KeyboardEvent) {
		const ctx = keyContext();
		if (ctx.mode === 'app' && !ctx.dialogOpen && !ctx.overlayOpen && canEditPreview) {
			const historyAction = previewHistoryAction(e);
			if (historyAction) {
				e.preventDefault();
				if (historyAction === 'undo') void previewUndoAction();
				else void previewRedoAction();
				return;
			}
		}
		dispatchViewerKey(e, ctx, runViewerCommand);
	}

	async function navigateFileHistory(direction: 'back' | 'forward') {
		const activeTabId = tabManager.activeTabId;
		if (!activeTabId) return;
		if (!(await canCloseTab(activeTabId))) return;

		const path = direction === 'back'
			? tabManager.goBack(activeTabId)
			: tabManager.goForward(activeTabId);

		if (path) {
			await loadMarkdown(path, { skipTabManagement: true });
		}
	}

	function pushScrollHistory() {
		if (markdownBody && tabManager.activeTabId) {
			tabManager.pushScrollHistory(tabManager.activeTabId, markdownBody.scrollTop);
		}
	}

	function popScrollHistory(direction: 'back' | 'forward'): number | null {
		if (!markdownBody || !tabManager.activeTabId) return null;
		return direction === 'back'
			? tabManager.popScrollHistoryBack(tabManager.activeTabId, markdownBody.scrollTop)
			: tabManager.popScrollHistoryForward(tabManager.activeTabId, markdownBody.scrollTop);
	}

	async function handleMouseUp(e: MouseEvent) {
		if (e.button !== 3 && e.button !== 4) return;
		const direction = e.button === 3 ? 'back' : 'forward';
		e.preventDefault();
		const pos = popScrollHistory(direction);
		if (pos !== null && markdownBody) {
			const reachable = Math.min(pos, markdownBody.scrollHeight - markdownBody.clientHeight);
			isProgrammaticScroll = Math.abs(markdownBody.scrollTop - reachable) >= 1;
			markdownBody.scrollTo({ top: pos, behavior: jumpBehavior });
		} else {
			await navigateFileHistory(direction);
		}
	}

	async function handleUndoCloseTab() {
		const path = tabManager.popRecentlyClosed();
		if (path) {
			await loadMarkdown(path);
		}
	}

	async function carryActiveTabToNextWindow() {
		const activeId = tabManager.activeTabId;
		if (!activeId) return;
		const windows = (await commands.listViewerWindows()) as Array<{ label: string; number: number }>;
		const ordered = windows.slice().sort((a, b) => a.number - b.number);
		const selfIndex = ordered.findIndex((window) => window.label === appWindow.label);
		if (selfIndex === -1 || ordered.length === 1) {
			await handleDetach(activeId);
			return;
		}
		await moveTabToWindow(activeId, ordered[(selfIndex + 1) % ordered.length].label, true);
	}

	async function mergeAllWindowsHere() {
		const windows = (await commands.listViewerWindows()) as Array<{ label: string }>;
		const others = windows.filter((window) => window.label !== appWindow.label);
		if (others.length === 0) {
			addToast(t('toast.noOtherWindows', settings.language), 'info');
			return;
		}
		await Promise.all(others.map((window) => emitToWindow(window.label, 'merge-into', appWindow.label)));
	}

	function startDrag(e: MouseEvent, tabId: string | null) {
		if (!tabId) return;
		e.preventDefault();
		const startX = e.clientX;
		const tab = tabManager.tabs.find((t) => t.id === tabId);
		if (!tab) return;

		const startRatio = tab.splitRatio ?? 0.5;
		const containerWidth = window.innerWidth;

		const onMove = (moveEvent: MouseEvent) => {
			tabManager.setSplitRatio(
				tabId,
				splitRatioAfterDrag(startRatio, startX, moveEvent.clientX, containerWidth, settings.splitEditorSide),
			);
		};

		const onUp = () => {
			window.removeEventListener('mousemove', onMove);
			window.removeEventListener('mouseup', onUp);
			document.body.style.cursor = '';
		};

		window.addEventListener('mousemove', onMove);
		window.addEventListener('mouseup', onUp);
		document.body.style.cursor = 'col-resize';
	}

	function startTocResize(e: PointerEvent) {
		e.preventDefault();
		const target = e.currentTarget as HTMLElement;
		target.setPointerCapture?.(e.pointerId);

		const startX = e.clientX;
		const startWidth = settings.tocWidth;
		const side = settings.tocSide;
		isTocResizing = true;
		document.body.style.cursor = 'col-resize';
		document.body.style.userSelect = 'none';

		const onMove = (moveEvent: PointerEvent) => {
			const deltaX = moveEvent.clientX - startX;
			const widthDelta = side === 'left' ? deltaX : -deltaX;
			settings.setTocWidth(startWidth + widthDelta);
		};

		const onUp = (upEvent: PointerEvent) => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
			try {
				target.releasePointerCapture?.(upEvent.pointerId);
			} catch {
				// Pointer capture may already be gone after a cancel path.
			}
			document.body.style.cursor = '';
			document.body.style.userSelect = '';
			isTocResizing = false;
		};

		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
	}

	onMount(() => {
		loadRecentFiles();
		isDisposed = false;

		let unlisteners: (() => void)[] = [];

		commands.showWindow().catch(console.error);

		const init = async () => {
			const appWindow = getCurrentWindow();
			if (isDisposed) return;
			unlisteners.push(
				await appWindow.onFocusChanged(({ payload: focused }) => {
					isFocused = focused;
					if (!focused) windowSession.checkpoint();
				}),
			);
			isFocused = await appWindow.isFocused();
			focusKnown = true;

			const restoredOwnState = await windowSession.restore();
			if (isDisposed) return;
			void folderManager.restore(restoredFolder);
			if (settings.restoreStateOnReopen) {
				await commands.reopenRememberedWindows().catch((error) => console.error('Failed to reopen windows', error));
			}
			if (settings.persistOpenEditors) await restoreUnsavedChanges();
			if (isDisposed) return;
			if (!restoredOwnState) {
				const pinnedName = pinnedTagFromWindowLabel(appWindow.label);
				if (pinnedName === null) await windowSession.claimTransferredTab();
				else {
					const tags = (await commands.listPinnedTags()) as typeof pinnedTags;
					const tag = tags.find((pinned) => pinned.name === pinnedName);
					if (tag) await openPinnedTag(tag);
				}
			}
			windowMeta.markReady();
			if (isDisposed) return;

			const urlParams = new URLSearchParams(window.location.search);

			const fileParam = urlParams.get('file');
			if (fileParam) {
				const decodedPath = decodeURIComponent(fileParam);
				if (isDisposed) return;
				await loadMarkdown(decodedPath);
				if (isDisposed) return;
			}

			const checkpointWhenHidden = () => {
				if (document.visibilityState === 'hidden') windowSession.checkpoint();
			};
			document.addEventListener('visibilitychange', checkpointWhenHidden);
			unlisteners.push(() => document.removeEventListener('visibilitychange', checkpointWhenHidden));
			unlisteners.push(
				await events.fileChanged(appWindow).listen((event) => externalChange.handleFileChanged(event.payload, liveMode)),
			);
			unlisteners.push(
				await events.filePath(appWindow).listen((event) => {
					if (event.payload) openFilePicker.request(event.payload);
				}),
			);
			unlisteners.push(await events.windowsRestored(appWindow).listen(() => openFilePicker.markReady()));
			unlisteners.push(
				await events.tabTransferOffer(appWindow).listen((event) => {
					if (windowExit.isCloseWalkActive()) return;
					windowSession.acceptOfferedTransfer(event.payload);
				}),
			);

			const listeners: [WindowEventName, EventCallback<any>][] = [
				['menu-tab-rename', async (event) => {
					const tabId = event.payload as string;
					const tab = tabManager.tabs.find((t) => t.id === tabId);
					if (!tab || !tab.path) return;

					const newName = await promptCustom(t('menu.renameFile', settings.language), {
						title: t('menu.rename', settings.language),
						initial: tab.title,
					});
					if (newName && newName !== tab.title) {
						const oldPath = tab.path;
						const newPath = oldPath.replace(/[/\\][^/\\]+$/, (m) => m.charAt(0) + newName);
						try {
							await documentSession.renameFile(tabId, newPath);
							recentFileList.rename(oldPath, newPath);
						} catch (e) {
							console.error('Failed to rename file', e);
							await askCustom(`Failed to rename file: ${e}`, { title: 'Error', kind: 'error' });
						}
					}
				}],
				['menu-tab-new', () => {
					tabManager.addNewTab();
				}],
				['menu-tab-undo', () => {
					handleUndoCloseTab();
				}],
				['menu-tab-close', async (event) => {
					const tabId = event.payload as string;
					await closeTabAndWindowIfLast(tabId);
				}],
				['menu-tab-detach', (event) => {
					handleDetach(event.payload as string);
				}],
				['menu-tab-move', (event) => {
					const { tabId, targetLabel } = event.payload as { tabId: string; targetLabel: string };
					moveTabToWindow(tabId, targetLabel).catch((error) => console.error('Failed to move tab', error));
				}],
				['merge-into', (event) => {
					mergeSelfInto(event.payload).catch((error) => console.error('Failed to merge window', error));
				}],
				['open-files-here', async (event) => {
					await openFromOutside(event.payload.filter((path: unknown) => typeof path === 'string' && path));
				}],
				['window-identify', (event) => {
					identifyFlash = event.payload;
					clearTimeout(identifyFlashTimer);
					identifyFlashTimer = setTimeout(() => (identifyFlash = ''), 700);
				}],
				['menu-tab-close-others', async (event) => {
					const tabId = event.payload as string;
					const tabsToClose = tabManager.tabs.filter((t) => t.id !== tabId).map((t) => t.id);
					await closeTabsWithConfirmation(tabsToClose);
				}],
				['menu-tab-close-right', async (event) => {
					const tabId = event.payload as string;
					const index = tabManager.tabs.findIndex((t) => t.id === tabId);
					if (index !== -1) {
						const tabsToClose = tabManager.tabs.slice(index + 1).map((t) => t.id);
						await closeTabsWithConfirmation(tabsToClose);
					}
				}],
			];
			for (const [event, handler] of listeners) unlisteners.push(await appWindow.listen(event, handler));
			unlisteners.push(
				await appWindow.onCloseRequested(windowExit.handleCloseRequested),
			);

			unlisteners.push(
				await appWindow.onDragDropEvent((event) => {
					if (event.payload.type === 'enter' || event.payload.type === 'over') {
						const { x, y } = event.payload.position;
						isDragging = true;
						if (event.payload.type === 'enter') dragPaths = event.payload.paths;

						const contains = (el: HTMLElement) => {
							const rect = el.getBoundingClientRect();
							return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
						};
						if (editorPaneEl) {
							if (contains(editorPaneEl)) {
								dragTarget = 'editor';
								if (editorPane) editorPane.updateDragCaret(x, y);
							} else {
								dragTarget = viewerPaneEl && contains(viewerPaneEl) ? 'preview' : null;
								if (editorPane) editorPane.hideDragCaret();
							}
						}
					} else if (event.payload.type === 'drop') {
						const { x, y } = event.payload.position;
						const paths = event.payload.paths;
						const currentEditor = editorPane;
						if (currentEditor) currentEditor.hideDragCaret();
						handleDrop(paths, dragTarget, !!currentEditor, {
							insert: (path) => currentEditor?.handleDroppedFile(path, x, y),
							open: (path) => loadMarkdown(path),
							unsupported: reportUnsupportedDrop,
						});

						isDragging = false;
						dragTarget = null;
					} else if (event.payload.type === 'leave') {
						isDragging = false;
						dragTarget = null;
						if (editorPane) editorPane.hideDragCaret();
					}
				}),
			);

			if (isDisposed) {
				unlisteners.forEach((unlisten) => unlisten());
				return;
			}

			try {
				const args: string[] = await commands.sendMarkdownPath();
				if (!isDisposed && args?.length) {
					if (isNewWindowLabel(appWindow.label)) await openFromOutside(args);
					else for (const path of args) openFilePicker.request(path);
				}
			} catch (error) {
				console.error('Error receiving Markdown file path:', error);
			}
			if (await commands.windowsRestored().catch(() => true)) openFilePicker.markReady();
			else setTimeout(openFilePicker.markReady, RESTORE_WAIT_MS);

			if (!isDisposed) mode = 'app';
		};

		init();

		return () => {
			isDisposed = true;
			unsavedRecovery.dispose();
			clearTimeout(identifyFlashTimer);
			unlisteners.forEach((u) => u());
		};
	});
</script>

<svelte:document
	onclick={handleDocumentClick}
	oncopy={handleCopy}
	oncontextmenu={handleContextMenu}
	onmouseover={handleMouseOver}
	onmouseout={handleMouseOut}
	onkeydown={handleKeyDown}
	onmouseup={handleMouseUp} />

{#if mode === 'loading'}
	<TitleBar
		bind:this={titleBar}
		{isFocused}
		isScrolled={false}
		currentFile={''}
		{liveMode}
		windowTitle="Markpad"
		showHome={false}
		zoomLevel={settings.zoomLevel}
		onnewFile={handleNewFile}
		onopenFile={selectFile}
		onopenFolder={selectFolder}
		onmergeAllWindows={mergeAllWindowsHere}
		onclosetag={closeWindowTag}
		onsaveFile={saveContent}
		onsaveFileAs={saveContentAs}
		onreloadFromDisk={reloadFromDisk}
		onexportHtml={exportAsHtml}
		onexportPdf={exportAsPdf}
		onexit={appExit}
		ontoggleHome={toggleHome}
		ononpenFileLocation={openFileLocation}
		ontoggleLiveMode={toggleLiveMode}
		onsetViewMode={setViewMode}
		onswapPanes={() => settings.toggleSplitEditorSide()}
		{isEditing}
		ontabclick={() => (showHome = false)}
		onresetZoom={() => settings.resetZoom()}
		isFullWidth={settings.previewFullWidth}
		ontoggleFullWidth={() => { settings.previewFullWidth = !settings.previewFullWidth; }}
		theme={settings.theme}
		onSetTheme={(t: string) => (settings.theme = resolveTheme(t))}
		onopenSettings={() => (showSettings = true)}
		onfind={triggerFindAction}
		oncloseTab={closeTabAndWindowIfLast} />
	<div class="loading-screen">
		<svg class="spinner" viewBox="0 0 50 50">
			<circle class="path" cx="25" cy="25" r="20" fill="none" stroke-width="4"></circle>
		</svg>
	</div>
{:else}
	<TitleBar
		bind:this={titleBar}
		hasSidebar={sidebarSide !== null}
		{isFocused}
		{isScrolled}
		{currentFile}
		{liveMode}
		{windowTitle}
		{showHome}
		zoomLevel={settings.zoomLevel}
		onnewFile={handleNewFile}
		onopenFile={selectFile}
		onopenFolder={selectFolder}
		onmergeAllWindows={mergeAllWindowsHere}
		onclosetag={closeWindowTag}
		onsaveFile={saveContent}
		onsaveFileAs={saveContentAs}
		onreloadFromDisk={reloadFromDisk}
		onexportHtml={exportAsHtml}
		onexportPdf={exportAsPdf}
		onexit={appExit}
		ontoggleHome={toggleHome}
		ononpenFileLocation={openFileLocation}
		ontoggleLiveMode={toggleLiveMode}
		ontoggleEditorToolbar={() => { settings.showEditorToolbar = !settings.showEditorToolbar; }}
		onsetViewMode={setViewMode}
		onswapPanes={() => settings.toggleSplitEditorSide()}
		{isEditing}
		ontabclick={() => (showHome = false)}
		onresetZoom={() => settings.resetZoom()}
		{isScrollSynced}
		ontoggleSync={() => tabManager.activeTabId && tabManager.toggleScrollSync(tabManager.activeTabId)}
		isFullWidth={settings.previewFullWidth}
		ontoggleFullWidth={() => { settings.previewFullWidth = !settings.previewFullWidth; }}
		theme={settings.theme}
		onSetTheme={(t: string) => (settings.theme = resolveTheme(t))}
		onopenSettings={() => (showSettings = true)}
		onfind={triggerFindAction}
		canGoBack={canGoBackInFileHistory}
		canGoForward={canGoForwardInFileHistory}
		onback={() => navigateFileHistory('back')}
		onforward={() => navigateFileHistory('forward')}
		oncloseTab={closeTabAndWindowIfLast} />

	<Settings show={showSettings} theme={settings.theme} onSetTheme={(t) => (settings.theme = t)} onclose={() => (showSettings = false)} />

	<DiffOverlay
		show={externalChange.comparison !== null}
		onDisk={externalChange.comparison?.onDisk ?? ''}
		mine={externalChange.comparison?.mine ?? ''}
		language={externalChange.comparison?.language ?? 'markdown'}
		labels={{
			onDisk: t('externalChange.onDisk', settings.language),
			mine: t('externalChange.mine', settings.language),
			reload: t('externalChange.reload', settings.language),
			keepMine: t('externalChange.keepMine', settings.language),
			close: t('externalChange.close', settings.language),
		}}
		onclose={externalChange.closeComparison}
		onreload={() => externalChange.comparison && resolveExternalChangeByReloading(externalChange.comparison.tabId)}
		onkeep={(edited) => externalChange.comparison && resolveExternalChangeByKeepingBuffer(externalChange.comparison.tabId, edited)} />

	{#if sidebarSide}
		<Sidebar
			side={sidebarSide}
			showOpenFiles={tabColumnSide !== null}
			showFolder={folderShown}
			{showHome}
			ontabclick={() => (showHome = false)}
			oncloseTab={closeTabAndWindowIfLast}
			onopenEntry={openFolderEntry} />
	{/if}

	<div
		class="content-area"
		class:beside-tab-column={visibleSidebarSide !== null}
		style:left={visibleSidebarSide === 'left' ? `${settings.tabColumnWidth}px` : null}
		style:right={visibleSidebarSide === 'right' ? `${settings.tabColumnWidth}px` : null}>
	{#if activeExternalChangeConflict && !showHome}
		<div class="external-change-bar" role="status" style:top="{36 + paneTopChrome}px">
			<span class="external-change-text">{t('externalChange.message', settings.language)}</span>
			<button class="external-change-action" onclick={compareExternalChange}>
				{t('externalChange.compare', settings.language)}
			</button>
			<button class="external-change-action" onclick={() => resolveExternalChangeByReloading(tabManager.activeTabId ?? '')}>
				{t('externalChange.reload', settings.language)}
			</button>
			<button class="external-change-action primary" onclick={() => resolveExternalChangeByKeepingBuffer(tabManager.activeTabId ?? '')}>
				{t('externalChange.keepMine', settings.language)}
			</button>
		</div>
	{/if}
	{#if tabManager.activeTab && !showsHomeScreen(() => tabManager.activeTab, showHome)}
			<div
				class="markdown-container"
				style="--code-font: {previewAppearance.codeFontFamily}; --code-font-size: {previewAppearance.codeFontSize * contentZoom}px; --highlight-color: {previewAppearance.highlightColor};"
				onwheel={handleWheel}
				role="presentation">
				<div class="layout-container"
					bind:this={layoutContainerEl}
					class:split={isSplit}
					class:editor-on-right={isSplit && settings.splitEditorSide === 'right'}
					class:editing={isEditing}
					class:has-pinned-toc={isMarkdown && settings.pinnedToc && settings.showToc}
					class:toc-on-left={isMarkdown && settings.tocSide === 'left'}
					class:toc-on-right={isMarkdown && settings.tocSide === 'right'}
					class:toc-resizing={isTocResizing}
					style="--toc-width: {settings.tocWidth}px; --pane-top-chrome: {paneTopChrome}px; --editor-folding-width: {editorFoldingPx}px;">
					<!-- Editor Pane -->
					<div bind:this={editorPaneEl} class="pane editor-pane" style:flex={isSplit ? tabManager.activeTab.splitRatio : null}>
						{#if hasEditorPane}
							{#if settings.showEditorToolbar}
								<div bind:clientHeight={editorToolbarHeight} transition:slide={{ duration: 150 }}>
									<EditorToolbar
										modifier={modifierFor(settings.osType)}
										toolbarOrder={settings.editorToolbarOrder}
										toolbarHidden={settings.editorToolbarHidden}
										onaction={(actionId, payload) => editorPane?.runEditorAction(actionId, payload)}
										ontoggleHide={() => { settings.showEditorToolbar = !settings.showEditorToolbar; }}
										onshowTooltip={(e, text, shortcut, align) => {
											const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
											tooltip = {
												show: true,
												text,
												shortcut: shortcut || '',
												html: '',
												isFootnote: false,
												x: align === 'right' ? rect.right + 8 : (align === 'left' ? rect.left - 8 : rect.left + rect.width / 2),
												y: align === 'below' ? rect.bottom + 8 : rect.top - 8,
												align: (align as any) || 'below'
											};
										}}
										onhideTooltip={() => (tooltip.show = false)} />
								</div>
							{/if}
							<Editor
								bind:this={editorPane}
								value={tabManager.activeTab.rawContent}
								readOnly={editorReadOnly(tabManager.activeTab)}
								clearTocButton={editorClearsToc}
								language={editorLanguage}
								theme={settings.theme}
								zoomLevel={settings.zoomLevel}
								oncommand={runViewerCommand}
								ontablepasteerror={() => addToast(t('toast.tablePasteFailed', settings.language), 'error')}
								onscrollsync={handleEditorScrollSync}
								oncursor={handleEditorCursor}
								sharedCursor={settings.previewCursor ? viewMode.activeCursor : null} />
						{/if}
					</div>

					<!-- Splitter -->
					{#if isSplit}
						<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<div class="split-bar" onmousedown={(e) => startDrag(e, tabManager.activeTabId)} onkeydown={handleSplitterKeyDown} role="separator" aria-orientation="vertical" tabindex="0"></div>
					{/if}

					<!-- Viewer Pane -->
					<div
						bind:this={viewerPaneEl}
						bind:clientWidth={viewerWidth}
						class="pane viewer-pane"
						style:flex={isSplit ? 1 - tabManager.activeTab.splitRatio : null}>

						<FindBar
							bind:this={findBar}
							bind:open={findOpen}
							contentRoot={previewBlocks}
							onunfold={(key: string) => revealFold(foldHost, key)}
							language={settings.language} />

							<div class="viewer-content">
								<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
								<article
									bind:this={markdownBody}
									class="markdown-body {COPYABLE_INLINE_CODE_CLASS} {settings.previewFullWidth ? 'full-width' : ''}"
									class:toc-in-gutter={settings.showToc && !settings.pinnedToc && !isOverhanging}
									class:table-breakout={settings.previewTableBreakout}
									class:table-fit={!settings.previewTableScroll}
									class:table-plain={!settings.previewTableZebra}
									class:soft-breaks={!settings.previewNewlineBreaks}
									onscroll={handleScroll}
									onclick={handleLinkClick}
									onmousedown={handleLinkMiddleClick}
									onchange={handleTaskCheckboxChange}
									onpaste={handlePreviewPaste}
									onkeydown={handlePreviewKeydown}
									tabindex="-1"
									style="outline: none; font-family: {previewAppearance.fontFamily}; font-size: {previewAppearance.fontSize * contentZoom}px; flex: 1; --preview-max-width: {layout.maxWidthCss};">
									{#if frontMatterInfo.exists}
										<details
											class="frontmatter-panel"
											class:is-collapsed={isFrontMatterCollapsed}
											open={!isFrontMatterCollapsed}
											ontoggle={(e) => setFrontMatterCollapsed(!(e.currentTarget as HTMLDetailsElement).open)}>
											<summary class="frontmatter-summary">
												<span class="frontmatter-chevron" aria-hidden="true">›</span>
												<span class="frontmatter-title">{t('frontMatter.properties', settings.language)}</span>
												<span class="frontmatter-count">{frontMatterInfo.valid ? frontMatterInfo.fields.length : 0}</span>
											</summary>

											{#if frontMatterInfo.valid}
												<div class="frontmatter-grid">
													{#each frontMatterInfo.fields as field (field.key)}
														<label class="frontmatter-key" for={frontMatterFieldId(field.key)}>{field.key}</label>
														<div class="frontmatter-value">
															{#if field.editable}
																{#if field.kind === 'boolean'}
																	<select
																		id={frontMatterFieldId(field.key)}
																		value={String(field.value)}
																		onchange={(e) => handleFrontMatterEdit(field, (e.currentTarget as HTMLSelectElement).value)}>
																		<option value="true">true</option>
																		<option value="false">false</option>
																	</select>
																{:else if field.kind === 'list'}
																	<div class="frontmatter-tags">
																		<div class="frontmatter-tag-list" role="list" aria-label={t('frontMatter.tagList', settings.language).replace('{{field}}', field.key)}>
																			{#each getFrontMatterListItems(field) as tag, index (`${tag}-${index}`)}
																				<span class="frontmatter-tag" role="listitem">
																					{#if getFrontMatterTagEditIndex(field) === index}
																						<input
																							class="frontmatter-tag-edit-input"
																							type="text"
																							value={getFrontMatterTagEditDraft(field, tag)}
																							aria-label={t('frontMatter.editTag', settings.language).replace('{{field}}', field.key).replace('{{tag}}', tag)}
																							use:focusAndSelect
																							oninput={(e) => setFrontMatterTagEditDraft(field, (e.currentTarget as HTMLInputElement).value)}
																							onkeydown={(e) => handleFrontMatterTagEditKeydown(e, field, index)}
																							onblur={() => commitFrontMatterTagEdit(field, index)} />
																					{:else}
																						<button
																							class="frontmatter-tag-text"
																							type="button"
																							aria-label={t('frontMatter.editTag', settings.language).replace('{{field}}', field.key).replace('{{tag}}', tag)}
																							onclick={() => startFrontMatterTagEdit(field, index, tag)}>
																							{tag}
																						</button>
																						<button
																							class="frontmatter-tag-remove"
																							type="button"
																							aria-label={t('frontMatter.removeTag', settings.language).replace('{{field}}', field.key).replace('{{tag}}', tag)}
																							onclick={() => removeFrontMatterTag(field, index)}>
																							×
																						</button>
																					{/if}
																				</span>
																			{/each}
																		</div>
																		<div class="frontmatter-tag-add">
																			<input
																				id={frontMatterFieldId(field.key)}
																				type="text"
																				value={getFrontMatterTagDraft(field)}
																				placeholder={t('frontMatter.addTag', settings.language)}
																				autocomplete="off"
																				enterkeyhint="done"
																				oninput={(e) => setFrontMatterTagDraft(field, (e.currentTarget as HTMLInputElement).value)}
																				onkeydown={(e) => handleFrontMatterTagAddKeydown(e, field)} />
																			<button
																				class="frontmatter-tag-add-button"
																				type="button"
																				aria-label={t('frontMatter.addTagTo', settings.language).replace('{{field}}', field.key)}
																				onclick={() => commitFrontMatterTagAdd(field)}>
																				+
																			</button>
																		</div>
																	</div>
																{:else}
																	<input
																		id={frontMatterFieldId(field.key)}
																		type={field.kind === 'number' ? 'number' : 'text'}
																		value={field.displayValue}
																		onchange={(e) => handleFrontMatterEdit(field, (e.currentTarget as HTMLInputElement).value)} />
																{/if}
															{:else}
																<code>{field.displayValue}</code>
															{/if}
															{#if frontMatterFields.editError(field)}
																<div class="frontmatter-field-error" role="status">{frontMatterFields.editError(field)}</div>
															{/if}
														</div>
													{/each}
												</div>
											{:else}
												<div class="frontmatter-error" role="status">{frontMatterInfo.error}</div>
											{/if}

										</details>
									{/if}
									{#each tabManager.tabs as tab (tab.id)}
										<!-- svelte-ignore a11y_no_static_element_interactions -->
										<div
											class="markdown-blocks"
											contenteditable={!isEditing && !tab.isTruncated && tab.id === tabManager.activeTabId ? 'true' : 'false'}
											spellcheck="false"
											style:display={tab.id === tabManager.activeTabId ? null : 'none'}
											onbeforeinput={handlePreviewBeforeInput}
											onpaste={handlePreviewPaste}
											oncut={handlePreviewCut}
											oncompositionstart={handlePreviewCompositionStart}
											oncompositionend={handlePreviewCompositionEnd}
											bind:this={previewHosts[tab.id]}></div>
									{/each}
									{#if previewCursorBox}
										<div class="preview-cursor" aria-hidden="true" style:top="{previewCursorBox.top}px" style:height="{previewCursorBox.height}px">
											{#if settings.renderLineHighlight === 'line'}
												<div class="preview-cursor-line"></div>
											{/if}
											<div class="preview-cursor-caret" style:left="{previewCursorBox.left}px"></div>
										</div>
									{/if}
								</article>
								{#if tabManager.activeTabId && loadingTabs.includes(tabManager.activeTabId) && isAtBottom}
								<div class="loading-chip" transition:fly={{ y: 20, duration: 300, easing: cubicOut }}>
									<div class="loading-spinner"></div>
									<span>{t('common.loadingFullDocument', settings.language)}</span>
								</div>
							{/if}
						</div>
						{#if previewCounts.current}
							<PreviewStatusBar counts={previewCounts.current} language={settings.language} />
						{/if}
					</div>

					<!-- Unified TOC Support -->
					{#if isMarkdown && !showHome}
						<div class="top-fade-mask" style="{settings.tocSide === 'left' ? 'left: 0;' : 'right: 0; left: auto;'}"></div>
						<button
							bind:this={tocToggleEl}
							class="toc-toggle-floating {settings.showToc ? 'expanded' : ''}"
							class:on-right={settings.tocSide === 'right'}
								onclick={() => { settings.showToc = !settings.showToc; }}
							aria-label={settings.showToc ? t('tooltip.hideTableOfContents', settings.language) : t('tooltip.showTableOfContents', settings.language)}
							onmouseenter={(e) => {
								const rect = e.currentTarget.getBoundingClientRect();
								tooltip = {
									show: true,
									text: settings.showToc ? t('tooltip.hideTableOfContents', settings.language) : t('tooltip.showTableOfContents', settings.language),
									shortcut: '',
									html: '',
									isFootnote: false,
									x: settings.tocSide === 'left' ? rect.right + 8 : rect.left - 8,
									y: rect.top + rect.height / 2,
									align: settings.tocSide === 'left' ? 'right' : 'left'
								};
							}}
							onmouseleave={() => tooltip.show = false}>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
								<polyline points="9 18 15 12 9 6"></polyline>
							</svg>
						</button>

						{#if settings.showToc}
							<div
								bind:this={tocWrapperEl}
								transition:fly={{ x: settings.tocSide === 'left' ? -settings.tocWidth : settings.tocWidth, duration: 300, opacity: 1, easing: cubicOut }}
								class="toc-overlay-wrapper"
								class:is-overhanging={isOverhanging}
								class:is-pinned={settings.pinnedToc}
								class:is-resizing={isTocResizing}
								class:on-right={settings.tocSide === 'right'}>
								<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
								<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
								<div
									class="toc-resize-handle"
									class:on-right={settings.tocSide === 'right'}
									role="separator"
									aria-label={t('toc.resizeTableOfContents', settings.language)}
									aria-orientation="vertical"
									aria-valuemin={TOC_WIDTH_RANGE.min}
									aria-valuemax={TOC_WIDTH_RANGE.max}
									aria-valuenow={settings.tocWidth}
									tabindex="0"
									onpointerdown={startTocResize}
									onkeydown={handleTocResizeKeyDown}></div>
								<Toc
									activeLine={viewMode.tocActiveLine}
										{markdownBody}
										contentRoot={previewBlocks}
										previewRevision={previewPatch.revision}
										onBeforeJump={pushScrollHistory}
										{foldOverrides}
										ontoggleFold={(key: string, recursive: boolean) => (recursive ? toggleFoldRecursive : toggleFold)(foldHost, key)}
										oncopyref={(text: string, slug: string) => copyHeadingReference(text, slug)}
										onjump={(id: string, text: string, sourceLine: RendererLine | null) => {
											if (tocAutoCollapses(() => isOverhanging, settings.pinnedToc)) settings.showToc = false;
											if (hasEditorPane && editorPane) {
												editorPane.revealHeader(
													sourceLine === null ? null : lineCoords.toBufferLine(sourceLine),
													text,
												);
											}
										}}
										oncontext={(e, item) => {
											docContextMenu = {
												show: true,
												x: e.clientX,
												y: e.clientY,
												items: [
													{
														label: t('menu.copyReference', settings.language),
														onClick: () => {
															copyHeadingReference(item.text, item.id);
															docContextMenu.show = false;
														}
													}
												]
											};
										}}
										onshowTooltip={(e, text, shortcut, align) => {
											const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
											tooltip = {
												show: true,
												text,
												shortcut: shortcut || '',
												html: '',
												isFootnote: false,
												x: align === 'right' ? rect.right + 8 : (align as any === 'left' ? rect.left - 8 : rect.left + rect.width / 2),
												y: align === 'right' || align as any === 'left' ? rect.top + rect.height / 2 : (align === 'below' ? rect.bottom + 8 : rect.top - 8),
												align: align || 'top'
											};
										}}
										onhideTooltip={() => tooltip.show = false}
								/>
							</div>
						{/if}
					{/if}
				</div>
			</div>
	{:else}
		<HomePage {recentFiles} {pinnedTags} onselectFile={selectFile} onloadFile={loadMarkdown} onremoveRecentFile={removeRecentFile} onnewFile={handleNewFile} onopenPinnedTag={openPinnedTag} onunpinTag={unpinTagFromHome} />
	{/if}
	</div>

	<div
		class="tooltip align-{tooltip.align} {tooltip.show ? 'visible' : ''}"
		class:footnote-tooltip={tooltip.isFootnote}
		style="left: {tooltip.x}px; top: {tooltip.y}px;">
		{#if tooltip.isFootnote}
			{@html tooltip.html}
		{:else}
			<span class="tooltip-text">{tooltip.text}</span>
			{#if tooltip.shortcut}
				<span class="tooltip-shortcut">{tooltip.shortcut}</span>
			{/if}
		{/if}
	</div>

	<UpdateDialog settleForExit={settleForUpdate} />

	<Modal
		show={modalState.show}
		title={modalState.title}
		message={modalState.message}
		kind={modalState.kind}
		showSave={modalState.showSave}
		onconfirm={handleModalConfirm}
		onsave={() => closeModal('save')}
		oncancel={() => closeModal('cancel')} />

	<Modal
		show={promptModal.show}
		title={promptModal.title}
		message={promptModal.message}
		kind="info"
		showInput={true}
		bind:inputValue={promptModal.value}
		onconfirm={() => closePrompt(promptModal.value)}
		oncancel={() => closePrompt(null)} />

	<Modal
		show={openFilePicker.state.show}
		title={openFilePicker.state.paths.length > 1
			? t('modal.openFilesInTitle', settings.language).replace('{{count}}', String(openFilePicker.state.paths.length))
			: t('modal.openFileInTitle', settings.language)}
		message={openFilePicker.state.paths.map((path) => basename(path) || path).join(', ')}
		kind="info"
		confirmLabel={t('modal.openFileInButton', settings.language)}
		onkeydown={openFilePicker.keydown}
		onconfirm={() => void openFilePicker.confirm()}
		oncancel={openFilePicker.cancel}>
		<WindowPickerList picker={openFilePicker} selfLabel={appWindow.label} />
	</Modal>

	{#if identifyFlash}
		<div class="identify-flash" transition:fade={{ duration: 150 }}>
			<span>{identifyFlash}</span>
		</div>
	{/if}

	<div class="toast-container">
		{#each toasts as toast (toast.id)}
			<Toast
				message={toast.message}
				type={toast.type}
				sticky={toast.sticky}
				onremove={() => removeToast(toast.id)} />
		{/each}
	</div>

	{#if zoomData}
		<ZoomOverlay
			src={zoomData.src}
			html={zoomData.html}
			onclose={() => zoomData = null}
		/>
	{/if}

	{#if isDragging}
		<div class="drag-overlay" role="presentation">
			<div class="drag-zones" class:split={isSplit} class:editor-on-right={isSplit && settings.splitEditorSide === 'right'}>
				{#if hasEditorPane}
					<div class="drag-zone editor-zone" class:active={dragTarget === 'editor'}>
								<div class="drag-message">
									<span>{dropZoneLabel(dragPaths, 'editor') === 'embed' ? t('dragAndDrop.embed', settings.language) : t('dragAndDrop.open', settings.language)}</span>
								</div>
							</div>
				{/if}
				{#if isSplit || !isEditing}
					<div class="drag-zone viewer-zone" class:active={dragTarget === 'preview'}>
								<div class="drag-message">
									<span>{t('dragAndDrop.open', settings.language)}</span>
								</div>
							</div>
				{/if}
			</div>
		</div>
	{/if}
{/if}

<svelte:window onwheelcapture={noteInput} onpointerdowncapture={noteInput} onkeydowncapture={noteInput} />

<ContextMenu {...docContextMenu} onhide={() => (docContextMenu.show = false)} />

<article id="print-root" class="markdown-body" bind:this={printRootEl}></article>

<style>
	:root {
		scroll-behavior: smooth !important;
		background-color: var(--color-canvas-default);
	}

	:global(body) {
		background-color: var(--color-canvas-default);
		margin: 0;
		padding: 0;
		color: var(--color-fg-default);
		overflow: hidden;
	}

	.viewer-content {
		container-type: inline-size;
	}

	.markdown-body {
		--gutter: clamp(24px, 5vw, 50px);
		--measure: min(100cqi, var(--preview-max-width, 880px));
		--breakout-inset: var(--gutter);
		box-sizing: border-box;
		min-width: 200px;
		padding: 50px max(var(--gutter), (100cqi - var(--measure)) / 2 + var(--gutter));
		height: 100%;
		overflow-y: auto;
		overflow-x: hidden;
		transform: translate3d(0, 0, 0);
		text-align: left;
		overflow-wrap: anywhere;
	}

	.markdown-body.toc-in-gutter {
		--breakout-inset: calc(var(--toc-width) + var(--gutter));
	}

	.viewer-content :global(.markdown-body.table-breakout table:not(:is(li, blockquote, td, th, details, .markdown-alert, .footnotes) table)) {
		max-width: max(100%, 100cqi - 2 * var(--breakout-inset));
		translate: min(0px, (var(--measure) - 2 * var(--gutter)) / 2 - 50%);
	}

	.viewer-content :global(.markdown-body.table-fit table :is(td, th)) {
		overflow-wrap: anywhere;
	}

	.loading-chip {
		position: absolute;
		bottom: 30px;
		left: 50%;
		transform: translateX(-50%);
		background: var(--color-canvas-overlay);
		border: 1px solid var(--color-border-default);
		border-radius: 20px;
		padding: 8px 16px;
		display: flex;
		align-items: center;
		gap: 10px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
		z-index: 100;
		color: var(--color-fg-muted);
		font-size: 13px;
		font-family: var(--win-font), sans-serif;
	}

	.loading-spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--color-border-muted);
		border-top-color: var(--color-accent-fg);
		border-radius: 50%;
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	:global(.markdown-body pre),
	:global(.markdown-body pre code),
	:global(.markdown-body pre tt),
	:global(.markdown-body code) {
		font-family: var(--code-font, Consolas, monospace) !important;
		font-size: var(--code-font-size, 14px) !important;
	}

	:global(.markdown-body :is(h1, h2, h3, h4, h5, h6) code) {
		font-size: 0.85em !important;
	}

	.preview-cursor {
		position: absolute;
		left: 0;
		right: 0;
		pointer-events: none;
	}

	.preview-cursor-line {
		position: absolute;
		inset: 0;
		background: color-mix(in srgb, var(--color-fg-default) 7%, transparent);
	}

	.preview-cursor-caret {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		margin-left: -1px;
		background: var(--color-accent-fg);
	}

	@media print {
		.preview-cursor {
			display: none;
		}
	}

	.markdown-body.full-width {
		--measure: 100cqi;
	}

	:global(.youtube-link) {
		display: block;
		max-width: 100%;
		margin: 1em 0;
	}

	:global(.youtube-link img) {
		display: block;
		width: 100%;
		aspect-ratio: 16 / 9;
		object-fit: cover;
		border-radius: 8px;
	}

	:global(.source-line-anchor) {
		display: inline-block;
		width: 0;
		height: 0;
		vertical-align: top;
	}

	:global(.mermaid-diagram) {
		position: relative;
		margin: 1em 0;
		display: flex;
		justify-content: center;
		overflow-x: auto;
	}

	:global(.mermaid-diagram svg) {
		max-width: 100%;
		height: auto;
	}

	.tooltip {
		position: fixed;
		background: var(--color-canvas-overlay);
		color: var(--color-fg-default);
		padding: 4px 8px;
		border-radius: 6px;
		font-size: 11px;
		pointer-events: none;
		z-index: 10007;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
		border: 1px solid var(--color-border-default);
		font-family: var(--win-font), 'Segoe UI', sans-serif;
		white-space: nowrap;
		max-width: 400px;
		overflow: hidden;
		text-overflow: ellipsis;
		transform: translateX(-50%) translateY(calc(-100% + 4px));
		opacity: 0;
		transition:
			opacity 0.15s ease,
			transform 0.15s ease,
			left 0.15s ease,
			top 0.15s ease;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
	}

	.tooltip.visible {
		opacity: 1;
		transform: translateX(-50%) translateY(-100%);
	}

	.tooltip.align-below {
		transform: translateX(-50%) translateY(-4px);
	}

	.tooltip.align-below.visible {
		transform: translateX(-50%) translateY(0);
	}

	.tooltip-text {
		display: block;
	}

	.tooltip-shortcut {
		color: var(--color-fg-muted);
		font-size: 10px;
		font-family: inherit;
	}

	.tooltip.align-right {
		transform: translateX(4px) translateY(-50%);
	}

	.tooltip.align-right.visible {
		transform: translateX(0) translateY(-50%);
		align-items: flex-start;
	}

	.tooltip.align-left {
		transform: translateX(calc(-100% - 4px)) translateY(-50%);
	}

	.tooltip.align-left.visible {
		transform: translateX(-100%) translateY(-50%);
		align-items: flex-end;
	}

	.tooltip.footnote-tooltip {
		white-space: normal;
		max-width: 500px;
		text-align: left;
		line-height: 1.5;
		padding: 10px 14px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
		transform: translate(-50%, calc(-100% + 4px));
		margin-top: -8px;
		display: block;
	}

	.tooltip.footnote-tooltip.visible {
		transform: translate(-50%, -100%);
	}

	:global(.tooltip.footnote-tooltip p) {
		margin: 0;
		padding: 0;
	}

	:global(.tooltip.footnote-tooltip p + p) {
		margin-top: 8px;
	}

	.tooltip.footnote-tooltip::after {
		content: '';
		position: absolute;
		bottom: -6px;
		left: 50%;
		transform: translateX(-50%);
		border-left: 6px solid transparent;
		border-right: 6px solid transparent;
		border-top: 6px solid var(--color-canvas-overlay);
	}

	.drag-overlay {
		position: fixed;
		top: 36px;
		left: 0;
		right: 0;
		bottom: 0;
		pointer-events: none;
		z-index: 40000;
		animation: fadeIn 0.1s ease-out;
	}

	.drag-message {
		display: flex;
		flex-direction: column;
		align-items: center;
		color: #ffffff;
		font-family: var(--win-font);
		font-weight: 500;
		font-size: 13px;
		position: absolute;
		bottom: 40px;
		left: 50%;
		transform: translateX(-50%);
		white-space: nowrap;
		background: var(--color-accent-fg);
		padding: 6px 14px;
		border-radius: 20px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
		pointer-events: none;
	}

	.drag-zones {
		display: flex;
		width: 100%;
		height: 100%;
		gap: 12px;
	}

	.drag-zone {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		background: transparent;
		transition: background 0.2s, border-color 0.2s, opacity 0.2s;
		border: 2px dashed transparent;
		opacity: 0;
		position: relative;
		margin: 8px;
		border-radius: 12px;
	}

	.drag-zone.active {
		background: color-mix(in srgb, var(--color-accent-fg) 8%, transparent);
		border-color: color-mix(in srgb, var(--color-accent-fg) 30%, transparent);
		opacity: 1;
	}

	.loading-screen {
		position: fixed;
		top: 36px;
		left: 0;
		width: 100%;
		height: calc(100% - 36px);
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--color-canvas-default);
		z-index: 5000;
	}

	.spinner {
		animation: rotate 2s linear infinite;
		z-index: 2;
		width: 50px;
		height: 50px;
	}

	.spinner .path {
		stroke: var(--color-accent-fg);
		stroke-linecap: round;
		animation: dash 1.5s ease-in-out infinite;
	}

	@keyframes rotate {
		100% {
			transform: rotate(360deg);
		}
	}

	@keyframes dash {
		0% {
			stroke-dasharray: 1, 150;
			stroke-dashoffset: 0;
		}
		50% {
			stroke-dasharray: 90, 150;
			stroke-dashoffset: -35;
		}
		100% {
			stroke-dasharray: 90, 150;
			stroke-dashoffset: -124;
		}
	}

	.content-area.beside-tab-column {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		right: 0;
	}

	.layout-container {
		display: flex;
		width: 100%;
		height: 100%;
		position: absolute;
		top: 0;
		left: 0;
		padding-top: 36px;
		box-sizing: border-box;
		overflow: hidden;
	}

	.layout-container.editor-on-right,
	.drag-zones.editor-on-right {
		flex-direction: row-reverse;
	}

	.pane {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		min-width: 0;
		height: 100%;
		position: relative;
		background: var(--color-canvas-default);
	}

	.viewer-content {
		display: flex;
		flex-direction: row;
		width: 100%;
		height: 100%;
		overflow: hidden;
	}

	.layout-container:not(.split):not(.editing) .editor-pane {
		width: 0 !important;
		flex: 0 !important;
		opacity: 0;
	}

	.layout-container:not(.split):not(.editing) .viewer-pane {
		width: 100%;
		flex: 1 !important;
	}

	.layout-container:not(.split).editing .editor-pane {
		width: 100%;
		flex: 1 !important;
	}

	.layout-container:not(.split).editing .viewer-pane {
		width: 0 !important;
		flex: 0 !important;
		opacity: 0;
	}

	.split-bar {
		width: 4px;
		background: var(--color-border-default);
		cursor: col-resize;
		position: relative;
		z-index: 100;
		transition: background 0.2s;
	}

	.split-bar:hover {
		background: var(--color-accent-fg);
	}

	@keyframes fadeIn {
		from { opacity: 0; }
		to { opacity: 1; }
	}

	.identify-flash {
		position: fixed;
		inset: 0;
		z-index: 40000;
		pointer-events: none;
		display: flex;
		align-items: center;
		justify-content: center;
		box-shadow: inset 0 0 0 3px var(--color-accent-fg);
		border-radius: 8px;
		font-family: var(--win-font);
	}

	.identify-flash span {
		padding: 10px 22px;
		border-radius: 10px;
		background: var(--color-accent-fg);
		color: #fff;
		font-size: 20px;
		font-weight: 600;
		box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25);
		font-family: var(--win-font);
	}

	.external-change-bar {
		position: absolute;
		top: 36px;
		left: 0;
		right: 0;
		z-index: 40000;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 14px;
		background: color-mix(in srgb, var(--color-attention-fg, #9a6700) 14%, var(--color-canvas-overlay));
		border-bottom: 1px solid var(--color-border-default);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
		color: var(--color-fg-default);
		font-family: var(--win-font), sans-serif;
		font-size: 13px;
	}

	.external-change-text {
		flex: 1;
		min-width: 0;
	}

	.external-change-action {
		flex: none;
		padding: 4px 10px;
		border: 1px solid var(--color-border-default);
		border-radius: 6px;
		background: var(--color-canvas-default);
		color: var(--color-fg-default);
		font-family: inherit;
		font-size: 12px;
		cursor: pointer;
	}

	.external-change-action:hover {
		background: color-mix(in srgb, var(--color-accent-fg) 8%, var(--color-canvas-default));
	}

	.external-change-action.primary {
		border-color: color-mix(in srgb, var(--color-accent-fg) 40%, transparent);
	}

	.toast-container {
		position: fixed;
		bottom: 24px;
		right: 24px;
		z-index: 50000;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		pointer-events: none;
	}

	.top-fade-mask {
		position: absolute;
		top: 0;
		left: 0;
		width: 60px;
		height: 52px;
		background: linear-gradient(to bottom, var(--color-canvas-default) 40%, transparent 100%);
		pointer-events: none;
		z-index: 50;
	}

	.toc-overlay-wrapper {
		position: absolute;
		top: 36px;
		left: 0;
		bottom: 0;
		z-index: 1000;
		height: calc(100% - 36px);
		width: var(--toc-width);
		background-color: var(--color-canvas-default);
		border-right: 1px solid transparent;
		border-left: 1px solid transparent;
		box-shadow: 10px 0 30px rgba(0, 0, 0, 0);
		transition: box-shadow 0.3s ease, border-color 0.3s ease;
	}

	.layout-container.editing.has-pinned-toc.toc-on-left:not(.editor-on-right) .editor-pane {
		padding-left: max(0px, clamp(24px, 5vw, 50px) - var(--editor-folding-width, 0px));
	}

	.layout-container.editing.has-pinned-toc.toc-on-right:not(.split) .editor-pane,
	.layout-container.editing.has-pinned-toc.toc-on-right.editor-on-right .editor-pane {
		padding-right: clamp(24px, 5vw, 50px);
	}

	.toc-overlay-wrapper.on-right {
		left: auto;
		right: 0;
	}

	.toc-overlay-wrapper.is-overhanging:not(.is-pinned) {
		border-right-color: var(--color-border-default);
		box-shadow: 10px 0 30px rgba(0, 0, 0, 0.12);
	}

	.toc-overlay-wrapper.is-overhanging.on-right:not(.is-pinned) {
		border-left-color: var(--color-border-default);
		box-shadow: -10px 0 30px rgba(0, 0, 0, 0.12);
	}

	.toc-toggle-floating {
		position: absolute;
		top: calc(48px + var(--pane-top-chrome, 0px));
		left: 8px;
		width: 28px;
		height: 28px;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: color-mix(in srgb, var(--color-canvas-default) 82%, transparent);
		border: 1px solid var(--color-border-default);
		border-radius: 4px;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
		backdrop-filter: blur(8px);
		-webkit-backdrop-filter: blur(8px);
		color: var(--color-fg-muted);
		cursor: pointer;
		z-index: 1001;
		transition:
			left 0.3s cubic-bezier(0.4, 0, 0.2, 1),
			background-color 0.2s ease,
			border-color 0.2s ease,
			box-shadow 0.2s ease,
			color 0.2s ease,
			opacity 0.2s ease,
			transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
		opacity: 0.6;
		padding: 0;
	}

	.toc-toggle-floating.expanded {
		left: 24px;
		top: 48px;
	}

	.toc-toggle-floating.on-right {
		left: auto;
		right: 8px;
	}

	.toc-toggle-floating.on-right.expanded {
		right: 24px;
	}

	.layout-container:hover .toc-toggle-floating,
	.toc-toggle-floating:hover {
		background-color: color-mix(in srgb, var(--color-canvas-default) 90%, transparent);
		color: var(--color-fg-default);
		opacity: 1;
	}

	.toc-toggle-floating:focus-visible {
		outline: 2px solid var(--color-accent-fg);
		outline-offset: 2px;
		opacity: 1;
	}

	.toc-toggle-floating:active {
		background-color: var(--color-border-muted);
	}

	.toc-toggle-floating svg {
		transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
		transform: rotate(0deg);
	}

	.toc-toggle-floating.on-right svg {
		transform: rotate(180deg);
	}

	.toc-toggle-floating.expanded svg {
		transform: rotate(180deg);
	}

	.toc-toggle-floating.on-right.expanded svg {
		transform: rotate(0deg);
	}

	.layout-container.toc-resizing,
	.layout-container.toc-resizing .toc-overlay-wrapper,
	.layout-container.toc-resizing .toc-toggle-floating {
		transition: none !important;
	}

	.layout-container.has-pinned-toc.toc-on-left {
		padding-left: var(--toc-width);
	}

	.layout-container.has-pinned-toc.toc-on-right {
		padding-right: var(--toc-width);
	}

	.toc-overlay-wrapper.is-pinned {
		z-index: 10;
		box-shadow: none !important;
		border-right: 1px solid var(--color-border-default);
	}

	.toc-overlay-wrapper.is-pinned.on-right {
		border-right: none;
		border-left: 1px solid var(--color-border-default);
	}

	.layout-container.editing .toc-overlay-wrapper:not(.on-right) {
		border-right-color: var(--color-border-default);
	}

	.layout-container.editing .toc-overlay-wrapper.on-right {
		border-left-color: var(--color-border-default);
	}

	.toc-resize-handle {
		position: absolute;
		top: 0;
		right: -5px;
		bottom: 0;
		width: 10px;
		z-index: 80;
		cursor: col-resize;
		touch-action: none;
		outline: none;
	}

	.toc-resize-handle.on-right {
		right: auto;
		left: -5px;
	}

	.toc-resize-handle::after {
		content: '';
		position: absolute;
		top: 10px;
		bottom: 10px;
		left: 50%;
		width: 1px;
		transform: translateX(-50%);
		background-color: var(--color-accent-fg);
		opacity: 0;
		transition: opacity 0.15s ease;
	}

	.toc-resize-handle:hover::after,
	.toc-resize-handle:focus-visible::after,
	.toc-overlay-wrapper.is-resizing .toc-resize-handle::after {
		opacity: 0.85;
	}
</style>