import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createFlowUpscaledAssetFetchHook,
    installFlowUpscaledAssetFetchHook
} from '../../src/flow/flowFetchHook.js';

const SIGNED_VIDEO_URL =
    'https://flow-content.google/video/f73120b5-2b5c-48b3-8b1e-2157140e6c1a_upsampled' +
    '?Expires=1893456000&KeyName=labs-flow-prod-cdn-key&Signature=abc123';

function makeOriginalFetch(response) {
    const calls = [];
    const fetchImpl = async (...args) => {
        calls.push(args);
        return response;
    };
    fetchImpl.calls = calls;
    return fetchImpl;
}

test('createFlowUpscaledAssetFetchHook should pass through requests to unrelated URLs untouched', async () => {
    const response = new Response('hello', { status: 200 });
    const originalFetch = makeOriginalFetch(response);
    const processBlob = async () => { throw new Error('should not be called'); };

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob });
    const result = await hook('https://example.com/unrelated');

    assert.equal(result, response);
    assert.equal(originalFetch.calls.length, 1);
});

test('createFlowUpscaledAssetFetchHook should replace the response body with the processed blob on a match', async () => {
    const originalBlob = new Blob(['original-bytes'], { type: 'image/png' });
    const response = new Response(originalBlob, {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'image/png' }
    });
    const originalFetch = makeOriginalFetch(response);

    const processedBlob = new Blob(['processed-bytes'], { type: 'image/png' });
    let receivedArgs = null;
    const processBlob = async (blob, context) => {
        receivedArgs = { blobText: await blob.text(), context };
        return processedBlob;
    };

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob });
    const result = await hook(SIGNED_VIDEO_URL);

    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'image/png');
    assert.equal(await result.text(), 'processed-bytes');
    assert.equal(receivedArgs.blobText, 'original-bytes');
    assert.equal(receivedArgs.context.mediaKind, 'image');
    assert.equal(receivedArgs.context.url, SIGNED_VIDEO_URL);
});

test('createFlowUpscaledAssetFetchHook should match a Request object input the same as a string URL', async () => {
    const response = new Response(new Blob(['bytes'], { type: 'video/mp4' }), { status: 200 });
    const originalFetch = makeOriginalFetch(response);
    const processedBlob = new Blob(['still-bytes'], { type: 'video/mp4' });
    const processBlob = async () => processedBlob;

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob });
    const request = new Request(SIGNED_VIDEO_URL);
    const result = await hook(request);

    assert.equal(await result.text(), 'still-bytes');
});

test('createFlowUpscaledAssetFetchHook should resolve mediaKind from the response content-type', async () => {
    const response = new Response(new Blob(['bytes'], { type: 'video/mp4' }), { status: 200 });
    const originalFetch = makeOriginalFetch(response);
    let seenMediaKind = null;
    const processBlob = async (blob, { mediaKind }) => {
        seenMediaKind = mediaKind;
        return blob;
    };

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob });
    await hook(SIGNED_VIDEO_URL);

    assert.equal(seenMediaKind, 'video');
});

test('createFlowUpscaledAssetFetchHook should fall back to the original response if processing throws', async () => {
    const response = new Response(new Blob(['original-bytes'], { type: 'image/png' }), { status: 200 });
    const originalFetch = makeOriginalFetch(response);
    const processBlob = async () => { throw new Error('boom'); };

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob, logger: { warn: () => {} } });
    const result = await hook(SIGNED_VIDEO_URL);

    assert.equal(await result.text(), 'original-bytes');
});

test('createFlowUpscaledAssetFetchHook should pass through a non-ok response untouched', async () => {
    const response = new Response('not found', { status: 404 });
    const originalFetch = makeOriginalFetch(response);
    const processBlob = async () => { throw new Error('should not be called'); };

    const hook = createFlowUpscaledAssetFetchHook({ originalFetch, processBlob });
    const result = await hook(SIGNED_VIDEO_URL);

    assert.equal(result, response);
});

test('createFlowUpscaledAssetFetchHook should throw when originalFetch is not a function', () => {
    assert.throws(() => createFlowUpscaledAssetFetchHook({ processBlob: async (b) => b }), TypeError);
});

test('createFlowUpscaledAssetFetchHook should throw when processBlob is not a function', () => {
    assert.throws(() => createFlowUpscaledAssetFetchHook({ originalFetch: async () => new Response() }), TypeError);
});

test('installFlowUpscaledAssetFetchHook should replace targetWindow.fetch and use it as the default originalFetch', async () => {
    const response = new Response('hello', { status: 200 });
    const fakeWindow = { fetch: async () => response };
    const processBlob = async (blob) => blob;

    const hook = installFlowUpscaledAssetFetchHook(fakeWindow, { processBlob });

    assert.equal(fakeWindow.fetch, hook);
    const result = await fakeWindow.fetch('https://example.com/unrelated');
    assert.equal(result, response);
});

test('installFlowUpscaledAssetFetchHook should throw when targetWindow is missing', () => {
    assert.throws(() => installFlowUpscaledAssetFetchHook(null, { processBlob: async (b) => b }), TypeError);
});
