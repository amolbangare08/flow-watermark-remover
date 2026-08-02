// Watermark removal runs on the page's main thread, so a large image visibly
// freezes Flow's UI for a moment. Without any feedback that reads as "the site
// broke". This renders a small status toast so the pause is explained.
//
// Rendered into a shadow root so none of Flow's own styles (or ours) leak either
// way. Falls back to a plain element if attachShadow is unavailable.

const HOST_STYLE = [
  'position:fixed',
  'z-index:2147483647',
  'right:16px',
  'bottom:16px',
  'pointer-events:none'
].join(';');

const PANEL_CSS = `
  .panel {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 10px;
    background: rgba(24, 24, 27, 0.94);
    color: #fafafa;
    font: 500 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
    background: #a1a1aa;
  }
  .panel[data-tone="busy"] .dot { background: #60a5fa; }
  .panel[data-tone="success"] .dot { background: #4ade80; }
  .panel[data-tone="error"] .dot { background: #f87171; }
`;

export function createFlowProgressOverlay({
  documentRef,
  autoHideMs = 2500,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
} = {}) {
  if (!documentRef?.createElement) {
    throw new TypeError('documentRef must support createElement');
  }

  let host = null;
  let panel = null;
  let label = null;
  let hideTimer = null;

  function ensureMounted() {
    if (host) return;

    host = documentRef.createElement('div');
    host.setAttribute('data-gwr-flow-overlay', '');
    if (host.style) {
      host.style.cssText = HOST_STYLE;
    }

    const root = typeof host.attachShadow === 'function'
      ? host.attachShadow({ mode: 'open' })
      : host;

    const style = documentRef.createElement('style');
    style.textContent = PANEL_CSS;
    root.appendChild(style);

    panel = documentRef.createElement('div');
    panel.setAttribute('class', 'panel');

    const dot = documentRef.createElement('span');
    dot.setAttribute('class', 'dot');
    panel.appendChild(dot);

    label = documentRef.createElement('span');
    panel.appendChild(label);

    root.appendChild(panel);
    documentRef.body?.appendChild?.(host);
  }

  function cancelPendingHide() {
    if (hideTimer != null) {
      clearTimeoutImpl(hideTimer);
      hideTimer = null;
    }
  }

  function render(message, tone) {
    ensureMounted();
    cancelPendingHide();
    label.textContent = message;
    panel.setAttribute('data-tone', tone);
    if (host.style) {
      host.style.display = 'block';
    }
  }

  function hide() {
    cancelPendingHide();
    if (host?.style) {
      host.style.display = 'none';
    }
  }

  return {
    show(message) {
      render(message, 'busy');
    },
    finish(message, { tone = 'success' } = {}) {
      render(message, tone);
      hideTimer = setTimeoutImpl(() => {
        hideTimer = null;
        hide();
      }, autoHideMs);
    },
    hide,
    dispose() {
      cancelPendingHide();
      host?.remove?.();
      host = null;
      panel = null;
      label = null;
    },
    // Test/debug seam.
    get currentMessage() {
      return label?.textContent ?? null;
    },
    get currentTone() {
      return panel?.getAttribute?.('data-tone') ?? null;
    }
  };
}

/**
 * Resolves after the browser has had a chance to paint. Needed because the
 * watermark pass blocks the main thread -- without yielding first, the "working"
 * toast would not appear until after the work it was meant to announce.
 */
export function waitForNextPaint(targetWindow) {
  return new Promise((resolve) => {
    const raf = targetWindow?.requestAnimationFrame;
    if (typeof raf !== 'function') {
      setTimeout(resolve, 0);
      return;
    }
    raf.call(targetWindow, () => {
      raf.call(targetWindow, () => resolve());
    });
  });
}
