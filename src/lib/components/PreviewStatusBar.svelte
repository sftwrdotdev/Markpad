<script lang="ts">
	import { t, type LanguageCode } from '../utils/i18n.js';
	import type { DocumentCounts } from '../utils/wordCount.js';

	let { counts, language } = $props<{
		counts: DocumentCounts;
		language: LanguageCode;
	}>();
</script>

<!-- The word and character items of the editor's status bar, in the same
     place and style, under the preview. `previewShowsCount` decides when. -->
<div class="status-bar">
	<div class="status-item">
		{t('editor.status.words', language).replace('{{count}}', counts.words.toString())}
	</div>
	<div class="status-item">
		{t('editor.status.characters', language).replace('{{count}}', counts.characters.toString())}
	</div>
</div>

<style>
	.status-bar {
		flex-shrink: 0;
		padding: 0 10px;
		font-family: "Segoe UI", Tahoma, Geneva, Verdana, sans-serif;
		font-size: 12px;
		background: var(--bg-tertiary);
		border-top: 1px solid var(--color-border-muted);
		color: var(--text-primary);
		display: flex;
		align-items: center;
		min-height: 22px;
		gap: 20px;
		user-select: none;
		white-space: nowrap;
		overflow: hidden;
	}

	.status-bar > .status-item:first-child {
		margin-left: auto;
	}

	.status-item {
		opacity: 0.8;
	}
</style>
