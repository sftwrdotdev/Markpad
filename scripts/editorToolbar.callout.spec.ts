import assert from 'node:assert/strict';

import { flushSync } from 'svelte';
import { describe, onTestFinished, test } from 'vitest';

import { CALLOUT_TYPES } from '../src/lib/utils/editorToolbar.js';
import { CALLOUT_ICON_TYPES } from '../src/lib/utils/markdown.js';

// The callout button opens a list of every type the preview supports, and the
// type picked is what the editor is asked to write.

describe('callout type picker', async () => {
	const { mount, unmount } = await import('svelte');
	const { default: EditorToolbar } = await import('../src/lib/components/EditorToolbar.svelte');

	test('lists exactly the types the preview draws with an icon', () => {
		assert.deepEqual([...CALLOUT_TYPES].sort(), [...CALLOUT_ICON_TYPES].sort());
	});

	test('clicking the button opens the list, and a type runs the callout action with it', () => {
		// jsdom has no ResizeObserver; the toolbar measures its width with one.
		const previousObserver = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
		onTestFinished(() => { globalThis.ResizeObserver = previousObserver; });
		// Nor Web Animations; the list's fly transition asks for one.
		const previousAnimate = Element.prototype.animate;
		Element.prototype.animate = function () {
			return { cancel() {}, finish() {}, onfinish: null, finished: Promise.resolve(), currentTime: 0 } as unknown as Animation;
		};
		onTestFinished(() => { Element.prototype.animate = previousAnimate; });
		const calls: [string, unknown][] = [];
		const target = document.body.appendChild(document.createElement('div'));
		const app = mount(EditorToolbar, {
			target,
			props: { onaction: (id: string, payload?: unknown) => calls.push([id, payload]) },
			intro: false,
		});
		onTestFinished(() => {
			unmount(app);
			target.remove();
		});
		flushSync();

		const button = target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
		assert.ok(button, 'the callout button');
		button.click();
		flushSync();
		const items = [...target.querySelectorAll<HTMLButtonElement>('[data-callout-type]')];
		assert.deepEqual(items.map((item) => item.dataset.calloutType), [...CALLOUT_TYPES]);
		assert.deepEqual(calls, [], 'opening the list writes nothing');

		items.find((item) => item.dataset.calloutType === 'warning')!.click();
		flushSync();
		assert.deepEqual(calls, [['fmt-callout', { type: 'warning' }]]);
		assert.equal(button.getAttribute('aria-expanded'), 'false', 'the list closes');
	});
});
