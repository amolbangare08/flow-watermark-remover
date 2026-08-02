import {
  GWR_EXTENSION_STATE_REQUEST,
  GWR_EXTENSION_STATE_RESPONSE
} from './messageTypes.js';
import { installFlowUpscaledAssetFetchHook } from '../flow/flowFetchHook.js';
import { installFlowBlobDownloadClickInterceptor } from '../flow/flowBlobDownloadHook.js';
import { removeWatermarkFromImage } from '../sdk/browser.js';
// The engine can return an OffscreenCanvas (convertToBlob) rather than an
// HTMLCanvasElement (toBlob) -- this repo's own helper handles both.
import { canvasToBlob } from '../core/canvasBlob.js';
import { createFlowProgressOverlay, waitForNextPaint } from '../flow/flowProgressOverlay.js';
import { removeAllFlowWatermarksFromImageData } from '../flow/flowWatermarkRemoval.js';
import { removeGeminiVideoWatermark } from '../video/videoExport.js';

// Watermark removal only rewrites a ~54px square, but saving the result re-encodes
// the WHOLE image, so the encoder setting decides how much unrelated detail is lost.
// Measured on a real 2752x1536 Flow download (PSNR against the decoded original):
//   q=0.92 (browser default) -> 627 KB, 49.5 dB   q=0.95 -> 734 KB, 50.7 dB
//   q=0.98                   -> 894 KB, 52.8 dB   q=1.00 -> 1311 KB, 53.4 dB
// The browser default is why processed files came out much smaller than Flow's own
// (Flow encodes at a higher quality). 0.98 keeps the loss negligible while staying
// far smaller than lossless PNG (8 MB on the same image).
const JPEG_REENCODE_QUALITY = 0.98;

function encodeCanvas(canvas, mimeType) {
  const type = mimeType && /^image\//i.test(mimeType) ? mimeType : 'image/png';
  if (type === 'image/png') {
    return canvasToBlob(canvas, type);
  }
  // canvasToBlob() does not forward a quality argument, so encode directly here.
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type, quality: JPEG_REENCODE_QUALITY });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error('canvas.toBlob returned null'))),
      type,
      JPEG_REENCODE_QUALITY
    );
  });
}

const LOG_PREFIX = '[Gemini Watermark Remover · Flow]';
// Injected by build.js. Printed on load so it is always obvious whether the browser
// is running the current build or a stale unpacked-extension copy.
const BUILD_ID = typeof __GWR_FLOW_BUILD_ID__ === 'string' ? __GWR_FLOW_BUILD_ID__ : 'dev';
let nextStateRequestId = 1;

// Mirrors contentMain.js's resolveExtensionEnabled -- same message types, relayed by
// this tab's own isolated-world bridge (flowIsolatedBridge.js), which checks the
// `gwrFlowEnabled` storage key instead of Gemini's `gwrEnabled`. Fails open (treats
// as enabled) on timeout, matching the Gemini path.
function resolveFlowExtensionEnabled({
  targetWindow = window,
  timeoutMs = 500
} = {}) {
  if (!targetWindow || typeof targetWindow.postMessage !== 'function') {
    return Promise.resolve(true);
  }

  const requestId = `gwr-flow-extension-state-${Date.now()}-${nextStateRequestId++}`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (enabled) => {
      if (settled) return;
      settled = true;
      targetWindow.removeEventListener('message', handleMessage);
      targetWindow.clearTimeout?.(timeoutId);
      resolve(enabled !== false);
    };
    const handleMessage = (event) => {
      if (event.source !== targetWindow) return;
      const data = event.data || {};
      if (data.type !== GWR_EXTENSION_STATE_RESPONSE || data.requestId !== requestId) {
        return;
      }
      finish(data.enabled);
    };
    const timeoutId = targetWindow.setTimeout?.(() => {
      finish(true);
    }, timeoutMs);

    targetWindow.addEventListener('message', handleMessage);
    targetWindow.postMessage({
      type: GWR_EXTENSION_STATE_REQUEST,
      requestId
    }, '*');
  });
}

async function decodeImageElement(blob) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    if (typeof image.decode === 'function') {
      await image.decode();
    } else {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
      });
    }
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const progressOverlay = createFlowProgressOverlay({ documentRef: document });

async function processFlowUpscaledAssetBlob(blob, { mediaKind }) {
  if (mediaKind === 'video') {
    return processFlowVideoBlob(blob);
  }

  if (mediaKind !== 'image') {
    console.warn(`${LOG_PREFIX} Unsupported media kind "${mediaKind}" -- saving the original download unprocessed.`);
    return blob;
  }

  console.log(`${LOG_PREFIX} Removing watermark from a ${blob.size}-byte ${blob.type} download...`);
  progressOverlay.show('Removing watermark…');
  // The pass below blocks the main thread, so yield once to let the toast paint --
  // otherwise it would only appear after the work it is announcing.
  await waitForNextPaint(window);

  try {
    const image = await decodeImageElement(blob);

    // Flow anchors its watermark differently from Gemini, and the shared engine
    // mis-ranks candidates on Flow images (it picked a near-no-op false positive
    // over the genuinely correct removal). Detect Flow's own mark first; only fall
    // back to the Gemini engine when nothing is confidently located.
    const flowResult = await tryFlowAnchorRemoval(image, blob);
    if (flowResult) return flowResult;

    const { canvas, meta } = await removeWatermarkFromImage(image);

    // Logged as flat primitives on one line -- console collapses nested objects,
    // which hid the position field exactly when it mattered most.
    const position = meta?.position || {};
    console.log(
      `${LOG_PREFIX} Engine result: image=${image.naturalWidth}x${image.naturalHeight}`
      + ` applied=${meta?.applied} tier=${meta?.decisionTier} skip=${meta?.skipReason}`
      + ` markSize=${meta?.size} markPos=(${position.x},${position.y})`
      + ` ${position.width}x${position.height}`
      + ` confidence=${meta?.selectionConfidence} alphaGain=${meta?.alphaGain}`
    );

    // If the engine did not actually remove anything, return the ORIGINAL bytes
    // untouched. Re-encoding a JPEG that we did not change only degrades quality
    // and inflates the file (observed 540KB -> 2.1MB) for no benefit.
    if (!meta?.applied) {
      console.warn(`${LOG_PREFIX} No watermark was removed (${meta?.skipReason || 'unknown reason'}) — saving Flow's original file unchanged.`);
      progressOverlay.finish('No matching watermark found — saved original', { tone: 'error' });
      return blob;
    }

    const processed = await encodeCanvas(canvas, blob.type);
    console.log(`${LOG_PREFIX} Watermark removed (${blob.size} -> ${processed.size} bytes).`);
    progressOverlay.finish('Watermark removed — downloading');
    return processed;
  } catch (error) {
    progressOverlay.finish('Watermark removal failed — saved the original', { tone: 'error' });
    throw error;
  }
}

// Video removal is far heavier than images: the whole file is demuxed, every frame
// decoded, cleaned and re-encoded, then remuxed with the original audio. On a 10s
// 1080p clip that is 240 frames and takes appreciably longer than an image, so this
// path reports real progress and yields to the event loop instead of freezing Flow.
//
// Geometry needs no Flow-specific work here (unlike images): the repo's existing
// video catalog already carries `veo-1080p-inset` (72px @ 144px margins), which was
// verified against a real Flow 1080p download -- the diamond fills that predicted
// box almost exactly.
async function processFlowVideoBlob(blob) {
  console.log(`${LOG_PREFIX} Removing watermark from a ${(blob.size / 1024 / 1024).toFixed(1)}MB ${blob.type} video...`);
  progressOverlay.show('Analysing video…');
  await waitForNextPaint(window);

  const startedAt = Date.now();
  try {
    const result = await removeGeminiVideoWatermark(blob, {
      // Keeps Flow's UI from locking up for the whole export.
      yieldToMainThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
      onProgress: ({ phase, progress }) => {
        const pct = Math.round((Number(progress) || 0) * 100);
        if (phase === 'detect') {
          progressOverlay.show(`Analysing video… ${pct}%`);
        } else if (phase === 'export') {
          progressOverlay.show(`Removing watermark… ${pct}%`);
        }
      }
    });

    const detection = result?.detection;
    console.log(
      `${LOG_PREFIX} Video watermark removed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s:`
      + ` ${result.metadata?.width}x${result.metadata?.height}`
      + ` candidate=${detection?.candidate?.id ?? detection?.id ?? 'n/a'}`
      + ` confident=${detection?.isConfident}`
      + ` frames=${result.processedFrames}/${result.processedFrames + (result.skippedFrames || 0)}`
      + ` audio=${result.audioCopied ? result.audioCodec : 'not copied'}`
      + ` (${blob.size} -> ${result.blob.size} bytes)`
    );
    progressOverlay.finish('Watermark removed — downloading');
    return result.blob;
  } catch (error) {
    // Best-Effort Product Principle (AGENTS.md) applied conservatively: for video a
    // wrong removal would corrupt every frame, so a low-confidence detection means
    // we hand back Flow's untouched file rather than guessing.
    console.warn(`${LOG_PREFIX} Video watermark removal failed — saving Flow's original file instead:`, error);
    progressOverlay.finish('Could not remove video watermark — saved original', { tone: 'error' });
    return blob;
  }
}

/** @returns {Promise<Blob|null>} null when no Flow watermark is confidently located */
async function tryFlowAnchorRemoval(image, blob) {
  const width = image.naturalWidth;
  const height = image.naturalHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);

  const imageData = ctx.getImageData(0, 0, width, height);
  // Upscaled Flow downloads carry more than one mark, so remove every one found.
  const removals = removeAllFlowWatermarksFromImageData(imageData);
  if (removals.length === 0) {
    console.log(`${LOG_PREFIX} No Flow watermark confidently located in ${width}x${height} — falling back to the Gemini engine.`);
    return null;
  }

  ctx.putImageData(imageData, 0, 0);
  const processed = await encodeCanvas(canvas, blob.type);
  console.log(
    `${LOG_PREFIX} Flow removal: ${width}x${height}, ${removals.length} mark(s) — `
    + removals.map((r) => `${r.logoSize}px @${r.marginRight} at (${r.position.x},${r.position.y}) gain=${r.alphaGain.toFixed(2)}`).join('; ')
    + ` (${blob.size} -> ${processed.size} bytes)`
  );
  progressOverlay.finish('Watermark removed — downloading');
  return processed;
}

async function initFlowContentMain() {
  const enabled = await resolveFlowExtensionEnabled();
  if (!enabled) {
    console.info(`${LOG_PREFIX} Extension disabled for Flow`);
    return;
  }

  // Kept as a safety net rather than the primary path: Flow currently never routes
  // the download through the page's own window.fetch (confirmed live -- the bytes
  // arrive as an already-built blob), but if that ever changes this catches it.
  installFlowUpscaledAssetFetchHook(window, {
    processBlob: processFlowUpscaledAssetBlob
  });

  // The primary interception path, now confirmed working end-to-end on a real Flow
  // download: Flow builds the file as a Blob and saves it by calling .click() on a
  // DETACHED anchor whose href is a blob: URL. Because that anchor is never in the
  // DOM, the click never reaches document -- only the prototype patch inside
  // installFlowBlobDownloadClickInterceptor sees it. We suppress that click, take
  // the retained Blob, process it, and re-issue the download ourselves.
  installFlowBlobDownloadClickInterceptor(window, {
    processBlob: (blob, { mediaKind }) => processFlowUpscaledAssetBlob(blob, { mediaKind })
  });

  console.log(`${LOG_PREFIX} Ready — build ${BUILD_ID}`);
}

void initFlowContentMain();
