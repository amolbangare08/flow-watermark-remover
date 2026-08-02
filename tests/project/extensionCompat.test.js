import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function readText(relativePath) {
  return readFile(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

test('extension main world compat should expose the userscript globals used by the shared userscript entry', async () => {
  const compatSource = await readText('src/extension/tampermonkeyCompat.js');
  const contentMainSource = await readText('src/extension/contentMain.js');

  assert.match(compatSource, /unsafeWindow/);
  assert.match(compatSource, /GM_xmlhttpRequest/);
  assert.match(compatSource, /GWR_EXTENSION_GM_XHR_REQUEST/);
  assert.match(compatSource, /GWR_EXTENSION_GM_XHR_RESPONSE/);
  assert.match(contentMainSource, /GWR_EXTENSION_STATE_REQUEST/);
  assert.match(contentMainSource, /installTampermonkeyCompat/);
  assert.match(contentMainSource, /tampermonkeyCompat/);
  assert.match(contentMainSource, /userscript\/index\.js/);
});

test('extension isolated bridge should forward GM_xmlhttpRequest messages and enabled state', async () => {
  const isolatedSource = await readText('src/extension/isolatedBridge.js');
  const serviceWorkerSource = await readText('src/extension/serviceWorker.js');

  assert.match(isolatedSource, /chrome\.runtime\.sendMessage/);
  assert.match(isolatedSource, /chrome\.storage\.local\.get/);
  assert.match(isolatedSource, /GWR_EXTENSION_GM_XHR_REQUEST/);
  assert.match(isolatedSource, /GWR_EXTENSION_STATE_REQUEST/);
  assert.match(isolatedSource, /GWR_EXTENSION_STATE_RESPONSE/);
  assert.match(serviceWorkerSource, /fetch\(/);
  assert.match(serviceWorkerSource, /credentials:\s*'omit'/);
  assert.match(serviceWorkerSource, /arrayBuffer\(\)/);
});

test('service worker should intercept Flow downloads via chrome.downloads.onCreated and hand them off for processing', async () => {
  const serviceWorkerSource = await readText('src/extension/serviceWorker.js');

  assert.match(serviceWorkerSource, /isInterceptableFlowDownloadItem/);
  assert.match(serviceWorkerSource, /chrome\.downloads\?\.onCreated/);
  assert.match(serviceWorkerSource, /chrome\.downloads\.cancel/);
  assert.match(serviceWorkerSource, /chrome\.tabs\.query/);
  assert.match(serviceWorkerSource, /chrome\.tabs\.sendMessage/);
  assert.match(serviceWorkerSource, /GWR_FLOW_PROCESS_DOWNLOAD_REQUEST/);
});

test('flow isolated bridge should process image downloads through the watermark engine, relay enabled state, and fall back to the original on failure', async () => {
  const flowBridgeSource = await readText('src/extension/flowIsolatedBridge.js');

  assert.match(flowBridgeSource, /removeWatermarkFromImage/);
  assert.match(flowBridgeSource, /GWR_FLOW_PROCESS_DOWNLOAD_REQUEST/);
  assert.match(flowBridgeSource, /GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE/);
  assert.match(flowBridgeSource, /chrome\.runtime\.onMessage\.addListener/);
  assert.match(flowBridgeSource, /processFlowUnsupportedMediaDownload/);
  assert.match(flowBridgeSource, /URL\.createObjectURL/);
  assert.match(flowBridgeSource, /URL\.revokeObjectURL/);
  assert.match(flowBridgeSource, /GWR_EXTENSION_STATE_REQUEST/);
  assert.match(flowBridgeSource, /GWR_EXTENSION_STATE_RESPONSE/);
  assert.match(flowBridgeSource, /gwrFlowEnabled/);
  assert.match(flowBridgeSource, /chrome\.storage\.local\.get/);
});

test('flow content main should install the upscaled-asset fetch hook after checking the Flow enabled state', async () => {
  const flowContentMainSource = await readText('src/extension/flowContentMain.js');

  assert.match(flowContentMainSource, /installFlowUpscaledAssetFetchHook/);
  assert.match(flowContentMainSource, /GWR_EXTENSION_STATE_REQUEST/);
  assert.match(flowContentMainSource, /GWR_EXTENSION_STATE_RESPONSE/);
  assert.match(flowContentMainSource, /removeWatermarkFromImage/);
  assert.match(flowContentMainSource, /targetWindow\.postMessage/);
});

test('flow content main should route video downloads through the video pipeline with progress and a safe fallback', async () => {
  const flowContentMainSource = await readText('src/extension/flowContentMain.js');

  assert.match(flowContentMainSource, /removeGeminiVideoWatermark/);
  assert.match(flowContentMainSource, /yieldToMainThread/);
  assert.match(flowContentMainSource, /onProgress/);
  // A failed/low-confidence video detection must return Flow's original file rather
  // than a half-processed export.
  assert.match(flowContentMainSource, /Could not remove video watermark/);
});

test('flow fetch hook should only replace matched signed-asset responses and fail closed to the original on error', async () => {
  const flowFetchHookSource = await readText('src/flow/flowFetchHook.js');

  assert.match(flowFetchHookSource, /isFlowUpscaledAssetUrl/);
  assert.match(flowFetchHookSource, /response\.clone\(\)/);
  assert.match(flowFetchHookSource, /new Response\(/);
});
