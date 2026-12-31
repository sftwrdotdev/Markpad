export type TooltipAlign = 'top' | 'left' | 'right' | 'below';

export interface TooltipRect {
	top: number;
	right: number;
	bottom: number;
	left: number;
	width: number;
	height: number;
}

export interface TooltipSize {
	width: number;
	height: number;
}

export interface TooltipViewport {
	width: number;
	height: number;
}

export interface TooltipPlacement {
	x: number;
	y: number;
	align: TooltipAlign;
}

export interface TooltipPositionOptions {
	tooltipSize: TooltipSize;
	viewport: TooltipViewport;
	preferred?: TooltipAlign;
	gap?: number;
	margin?: number;
}

const DEFAULT_GAP = 8;
const DEFAULT_MARGIN = 4;
const MAX_TOOLTIP_WIDTH = 400;

/**
 * Estimate rendered dimensions synchronously before Svelte flushes the updated
 * tooltip text, avoiding a stale measurement from the previous button or a jump
 * after mount.
 */
export function estimateTooltipSize(text: string, shortcut = ''): TooltipSize {
	const textWidth = text.length * 7;
	const shortcutWidth = shortcut.length * 6.5;
	const width = Math.min(MAX_TOOLTIP_WIDTH, Math.ceil(Math.max(textWidth, shortcutWidth) + 18));
	const height = shortcut ? 40 : 26;
	return { width, height };
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * Choose a tooltip placement that avoids sitting beneath the hovered button
 * (where the downward mouse cursor body obscures it). Prefers above, then left
 * (clear of the up-left arrow cursor tail), then right, and falls back below
 * only when no other side fits in the viewport.
 */
export function positionTooltip(
	targetRect: TooltipRect,
	options: TooltipPositionOptions,
): TooltipPlacement {
	const {
		tooltipSize,
		viewport,
		preferred = 'top',
		gap = DEFAULT_GAP,
		margin = DEFAULT_MARGIN,
	} = options;

	const fits: Record<TooltipAlign, boolean> = {
		top: targetRect.top - gap - margin >= tooltipSize.height,
		left: targetRect.left - gap - margin >= tooltipSize.width,
		right: viewport.width - targetRect.right - gap - margin >= tooltipSize.width,
		below: viewport.height - targetRect.bottom - gap - margin >= tooltipSize.height,
	};

	const order: TooltipAlign[] =
		preferred === 'left'
			? ['left', 'right', 'top', 'below']
			: preferred === 'right'
				? ['right', 'left', 'top', 'below']
				: ['top', 'left', 'right', 'below'];

	const align = order.find((candidate) => fits[candidate]) ?? 'below';

	if (align === 'left' || align === 'right') {
		const maxY = Math.max(margin, viewport.height - margin - tooltipSize.height);
		const idealY = targetRect.top + (targetRect.height - tooltipSize.height) / 2;
		return {
			x: align === 'left' ? targetRect.left - gap : targetRect.right + gap,
			y: Math.round(clamp(idealY, margin, maxY)),
			align,
		};
	}

	const halfWidth = tooltipSize.width / 2;
	const minX = margin + halfWidth;
	const maxX = viewport.width - margin - halfWidth;
	const idealX = targetRect.left + targetRect.width / 2;
	const x = minX <= maxX ? Math.round(clamp(idealX, minX, maxX)) : Math.round(viewport.width / 2);

	return {
		x,
		y: align === 'top' ? targetRect.top - gap : targetRect.bottom + gap,
		align,
	};
}
