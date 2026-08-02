// Confirmed live (docs/superpowers/plans/2026-08-01-flow-integration-plan.md, Phase 0):
// Flow's "Download upscaled" options are `button[role="menuitem"]` entries inside a
// Radix UI `div[role="menu"][data-radix-menu-content]` popup. Each item's visible
// label is two <span>s -- a resolution ("2K", "1080p", ...) and a quality tag
// ("Upscaled", "Original Size", "Animated GIF", ...). A locked/paywalled item (e.g.
// "4K" at the time of writing) carries aria-disabled="true" and must never be acted
// on. The wrapping styled-components class names (e.g. "sc-d5e0baee-6 fXOfzG") are
// unstable build hashes -- deliberately not matched on anywhere in this file.

const MENU_ITEM_SELECTOR = 'button[role="menuitem"]';
const UPSCALED_QUALITY_TAG_PATTERN = /^upscaled/i;

function isDisabledMenuItem(menuItem) {
  if (!menuItem) return true;
  if (menuItem.disabled === true) return true;
  return menuItem.getAttribute?.('aria-disabled') === 'true';
}

function collectMenuItemSpanTexts(menuItem) {
  if (!menuItem || typeof menuItem.querySelectorAll !== 'function') return [];
  return Array.from(menuItem.querySelectorAll('span'))
    .map((span) => (span.textContent || '').trim())
    .filter(Boolean);
}

/**
 * Resolves the enclosing Radix menuitem (if any) for an event target, and reads its
 * two-span label. Returns null if `target` isn't inside a recognizable menu item, or
 * the item doesn't carry the expected two-span label shape.
 */
export function resolveFlowDownloadMenuItemLabel(target) {
  const menuItem = typeof target?.closest === 'function'
    ? target.closest(MENU_ITEM_SELECTOR)
    : null;
  if (!menuItem) return null;

  const texts = collectMenuItemSpanTexts(menuItem);
  if (texts.length < 2) return null;

  const [resolution, qualityTag] = texts;
  return { menuItem, resolution, qualityTag };
}

/** True for an enabled menu item whose quality tag starts with "Upscaled". */
export function isFlowUpscaledDownloadMenuItemTarget(target) {
  const label = resolveFlowDownloadMenuItemLabel(target);
  if (!label) return false;
  if (isDisabledMenuItem(label.menuItem)) return false;
  return UPSCALED_QUALITY_TAG_PATTERN.test(label.qualityTag);
}

const DEFAULT_INTENT_WINDOW_MS = 15 * 60 * 1000; // Flow's own toast: "may take several minutes"

/**
 * Unlike Gemini's short (~30s) sticky download window (downloadHook.js), Flow's
 * upscale is a genuinely long-running async job -- observed several polling round
 * trips over 15s+ for video, with Flow's own UI copy warning it can take "several
 * minutes". `arm()` starts the window; `refresh()` extends it (call this every time
 * an in-flight `batchCheckAsyncVideoGenerationStatus` poll is observed, so a
 * legitimately slow job doesn't get dropped) without ever starting a window on its
 * own. `windowMs` is deliberately a single generous absolute cap rather than
 * unbounded, so an abandoned/failed job doesn't stay armed forever.
 */
export function createFlowUpscaleDownloadIntentGate({
  now = () => Date.now(),
  windowMs = DEFAULT_INTENT_WINDOW_MS
} = {}) {
  let armedUntil = 0;

  function arm() {
    armedUntil = now() + windowMs;
  }

  function refresh() {
    if (armedUntil === 0) return;
    armedUntil = Math.max(armedUntil, now() + windowMs);
  }

  function hasRecentIntent() {
    return armedUntil > 0 && now() <= armedUntil;
  }

  function release() {
    armedUntil = 0;
  }

  return {
    arm,
    refresh,
    hasRecentIntent,
    release
  };
}
