// Third interception attempt, and the first one anchored to hard evidence rather
// than an assumption about *how* Flow fetches the asset. See
// docs/superpowers/plans/2026-08-01-flow-integration-plan.md, Phase 2.
//
// What's confirmed live:
//   1. chrome.downloads.onCreated sees `blob:https://labs.google/<uuid>` -- so the
//      download is a blob created by a labs.google document, not a network URL.
//   2. A MAIN-world window.fetch + XMLHttpRequest hook on the top frame logs NOTHING
//      for the asset URLs (not even the tRPC `getMediaUrlRedirect` call we know
//      fires) -- so those requests do not go through the top frame's fetch/XHR.
//
// Whatever fetched the bytes (worker, iframe, cache), the *download itself* still
// has to hand the browser a blob: URL, and that URL is same-origin-fetchable from
// any labs.google document -- including ours. So instead of racing to catch the
// bytes in flight, catch the download gesture: cancel it, re-fetch the blob by its
// own URL, process it, and re-issue the download. This is mechanism-agnostic.

const BLOB_HREF_PATTERN = /^blob:/i;

function resolveMediaKindFromBlob(blob) {
  const type = typeof blob?.type === 'string' ? blob.type : '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  return null;
}

export function findDownloadAnchorFromEventTarget(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const anchor = target.closest('a[href]');
  if (!anchor) return null;
  const href = anchor.getAttribute?.('href') || '';
  if (!BLOB_HREF_PATTERN.test(href)) return null;
  return anchor;
}

/**
 * Capture-phase click interceptor for blob-backed download anchors.
 *
 * `processBlob(blob, { mediaKind, fileName })` should return the blob to actually
 * save. Any throw falls back to saving the original blob unchanged -- the user must
 * never lose their download to a processing failure (AGENTS.md "Best-Effort Product
 * Principle").
 */
export function createFlowBlobDownloadClickInterceptor({
  processBlob,
  fetchImpl,
  documentRef,
  createObjectURL,
  revokeObjectURL,
  // Optional: (blobUrl) => Blob | null, from createFlowObjectUrlRegistry. Preferred
  // over re-fetching, because the page often revokes the URL right after clicking.
  resolveRetainedBlob = () => null,
  logger = console
} = {}) {
  if (typeof processBlob !== 'function') {
    throw new TypeError('processBlob must be a function');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }

  // Anchors this interceptor synthesizes itself, so re-issuing the download can't
  // re-enter the interceptor and loop forever.
  const selfIssuedAnchors = new WeakSet();

  function triggerDownload(blob, fileName) {
    const objectUrl = createObjectURL(blob);
    const anchor = documentRef.createElement('a');
    selfIssuedAnchors.add(anchor);
    anchor.href = objectUrl;
    if (fileName) {
      anchor.download = fileName;
    }

    let appended = false;
    try {
      if (documentRef.body?.appendChild) {
        documentRef.body.appendChild(anchor);
        appended = true;
      }
      anchor.click();
    } finally {
      if (typeof anchor.remove === 'function') {
        anchor.remove();
      } else if (appended && documentRef.body?.removeChild) {
        documentRef.body.removeChild(anchor);
      }
      revokeObjectURL?.(objectUrl);
    }
  }

  async function readOriginalBlob(blobUrl) {
    // Prefer the retained Blob -- the page may have already revoked the URL.
    const retained = resolveRetainedBlob(blobUrl);
    if (retained) {
      return retained;
    }
    const response = await fetchImpl(blobUrl);
    return response.blob();
  }

  async function takeOverAnchorDownload(anchor) {
    const blobUrl = anchor.getAttribute('href') || anchor.href || '';
    const fileName = anchor.getAttribute('download') || '';

    let originalBlob = null;
    try {
      originalBlob = await readOriginalBlob(blobUrl);
    } catch (error) {
      logger?.warn?.('[Gemini Watermark Remover · Flow] Could not read the download blob; letting the original download proceed:', error);
      // Nothing was saved and we can't recover the bytes -- re-issue the click
      // without our interception so the user still gets their file.
      selfIssuedAnchors.add(anchor);
      anchor.click();
      return;
    }

    const mediaKind = resolveMediaKindFromBlob(originalBlob);
    let blobToSave = originalBlob;
    try {
      blobToSave = await processBlob(originalBlob, { mediaKind, fileName });
    } catch (error) {
      logger?.warn?.('[Gemini Watermark Remover · Flow] Watermark processing failed; saving the original file instead:', error);
      blobToSave = originalBlob;
    }

    triggerDownload(blobToSave, fileName);
  }

  /**
   * Entry point for the `HTMLAnchorElement.prototype.click` patch: synchronously
   * decides whether to take over (so the original click can be suppressed), then
   * does the actual work asynchronously.
   */
  function handleAnchorClick(anchor) {
    const href = anchor?.getAttribute?.('href') || anchor?.href || '';
    if (!BLOB_HREF_PATTERN.test(href) || selfIssuedAnchors.has(anchor)) {
      return false;
    }
    logger?.log?.('[Gemini Watermark Remover · Flow] Taking over blob download:', {
      download: anchor?.getAttribute?.('download') || null
    });
    void takeOverAnchorDownload(anchor);
    return true;
  }

  async function handleDownloadAnchorClick(event) {
    const anchor = findDownloadAnchorFromEventTarget(event?.target);
    if (!anchor || selfIssuedAnchors.has(anchor)) {
      return false;
    }

    // Stop the browser's own save of the unprocessed blob. Deliberately does NOT
    // stopPropagation -- Flow's own React handlers on this anchor (analytics, menu
    // dismissal, etc.) should still run; only the default download action is ours.
    event?.preventDefault?.();

    await takeOverAnchorDownload(anchor);
    return true;
  }

  handleDownloadAnchorClick.handleAnchorClick = handleAnchorClick;
  return handleDownloadAnchorClick;
}

export function installFlowBlobDownloadClickInterceptor(targetWindow, options = {}) {
  if (!targetWindow?.document?.addEventListener) {
    throw new TypeError('targetWindow must have a document that supports addEventListener');
  }

  const documentRef = options.documentRef || targetWindow.document;

  // Install the registry FIRST, so it captures createObjectURL calls that happen
  // before (or during) the download click.
  const registry = createFlowObjectUrlRegistry({ urlApi: targetWindow.URL });
  // Bind after the registry patch so our own re-issued download URLs are retained
  // too -- harmless, and keeps behaviour uniform.
  const createObjectURL = options.createObjectURL
    || ((blob) => targetWindow.URL.createObjectURL(blob));

  const handleClick = createFlowBlobDownloadClickInterceptor({
    fetchImpl: options.fetchImpl || targetWindow.fetch.bind(targetWindow),
    documentRef,
    createObjectURL,
    revokeObjectURL: options.revokeObjectURL || targetWindow.URL.revokeObjectURL.bind(targetWindow.URL),
    resolveRetainedBlob: (blobUrl) => registry.get(blobUrl),
    ...options
  });

  const listener = (event) => {
    void handleClick(event);
  };
  documentRef.addEventListener('click', listener, true);

  // Catches the detached-anchor case that never reaches `document`.
  const anchorPatch = installFlowAnchorClickPatch(targetWindow, {
    handleAnchor: handleClick.handleAnchorClick,
    logger: options.logger
  });

  return {
    handleClick,
    registry,
    dispose() {
      documentRef.removeEventListener('click', listener, true);
      anchorPatch?.dispose();
      registry.dispose();
    }
  };
}

// --- Detached-anchor download path -------------------------------------------
//
// The document-level listener above only sees clicks that reach `document`. The
// canonical "save a blob from JS" idiom does NOT:
//
//   const a = document.createElement('a');
//   a.href = URL.createObjectURL(blob);
//   a.download = name;
//   a.click();                       // never appended -- no bubbling to document
//   URL.revokeObjectURL(a.href);     // often revoked immediately afterwards
//
// Two consequences, both handled here:
//   1. Interception has to patch `HTMLAnchorElement.prototype.click` to see it.
//   2. By the time our async processing runs, the blob: URL may already be revoked,
//      so re-fetching it can fail -- hence the registry below, which retains the
//      Blob object itself at createObjectURL time.

const DEFAULT_RETAINED_BLOB_LIMIT = 24;

export function createFlowObjectUrlRegistry({
  urlApi,
  maxEntries = DEFAULT_RETAINED_BLOB_LIMIT,
  isBlob = (value) => typeof Blob !== 'undefined' && value instanceof Blob
} = {}) {
  if (typeof urlApi?.createObjectURL !== 'function') {
    throw new TypeError('urlApi must provide createObjectURL');
  }

  const blobsByUrl = new Map();
  // Keep the original reference itself for dispose(); call it through `urlApi` so
  // `this` stays correct without wrapping it in a bound function.
  const originalCreateObjectURL = urlApi.createObjectURL;

  urlApi.createObjectURL = function gwrFlowCreateObjectURL(source) {
    const objectUrl = originalCreateObjectURL.call(urlApi, source);
    if (isBlob(source)) {
      // Deliberately retained past revokeObjectURL -- that's the whole point.
      // Bounded so a long session can't grow without limit.
      blobsByUrl.set(objectUrl, source);
      while (blobsByUrl.size > maxEntries) {
        blobsByUrl.delete(blobsByUrl.keys().next().value);
      }
    }
    return objectUrl;
  };

  return {
    get(objectUrl) {
      return blobsByUrl.get(objectUrl) || null;
    },
    get size() {
      return blobsByUrl.size;
    },
    dispose() {
      urlApi.createObjectURL = originalCreateObjectURL;
      blobsByUrl.clear();
    }
  };
}

/**
 * Patches `HTMLAnchorElement.prototype.click` so programmatic clicks on detached
 * blob-backed download anchors can be intercepted. `handleAnchor(anchor)` should
 * return true if it took over the download (in which case the original click is
 * suppressed), false to let it proceed normally.
 */
export function installFlowAnchorClickPatch(targetWindow, {
  handleAnchor,
  logger = console
} = {}) {
  const AnchorCtor = targetWindow?.HTMLAnchorElement;
  if (typeof AnchorCtor !== 'function' || typeof AnchorCtor.prototype?.click !== 'function') {
    return null;
  }
  if (typeof handleAnchor !== 'function') {
    throw new TypeError('handleAnchor must be a function');
  }

  const originalClick = AnchorCtor.prototype.click;

  AnchorCtor.prototype.click = function gwrFlowAnchorClick(...args) {
    let takeOver = false;
    try {
      takeOver = handleAnchor(this) === true;
    } catch (error) {
      logger?.warn?.('[Gemini Watermark Remover · Flow] Anchor click handler failed; letting the click proceed:', error);
    }

    if (takeOver) {
      return undefined;
    }
    return originalClick.apply(this, args);
  };

  return {
    originalClick,
    dispose() {
      AnchorCtor.prototype.click = originalClick;
    }
  };
}
