import test from 'node:test';
import assert from 'node:assert/strict';

import {
    isInterceptableFlowDownloadItem,
    resolveFlowDownloadFilename
} from '../../src/flow/flowDownloadInterception.js';

const SIGNED_VIDEO_URL =
    'https://flow-content.google/video/f73120b5-2b5c-48b3-8b1e-2157140e6c1a_upsampled' +
    '?Expires=1893456000&KeyName=labs-flow-prod-cdn-key&Signature=abc123';

test('isInterceptableFlowDownloadItem should accept the confirmed signed upscaled-asset URL', () => {
    assert.equal(isInterceptableFlowDownloadItem({ url: SIGNED_VIDEO_URL }), true);
});

test('isInterceptableFlowDownloadItem should prefer finalUrl over url when both are present', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({
            url: 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=abc',
            finalUrl: SIGNED_VIDEO_URL
        }),
        true
    );
});

test('isInterceptableFlowDownloadItem should reject a blob: URL even on the right host pattern', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({ url: 'blob:https://labs.google/9c1e...' }),
        false
    );
});

test('isInterceptableFlowDownloadItem should reject a data: URL', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({ url: 'data:image/png;base64,abc' }),
        false
    );
});

test('isInterceptableFlowDownloadItem should reject an unrelated host', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({ url: 'https://example.com/some-file.mp4' }),
        false
    );
});

test('isInterceptableFlowDownloadItem should accept a base-resolution CDN URL when referred from Flow', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({
            url: 'https://lh3.googleusercontent.com/some-token=s2048',
            referrer: 'https://labs.google/fx/tools/flow/project/abc123'
        }),
        true
    );
});

test('isInterceptableFlowDownloadItem should reject a base-resolution CDN URL with no Flow referrer', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({
            url: 'https://lh3.googleusercontent.com/some-token=s2048',
            referrer: ''
        }),
        false
    );
});

test('isInterceptableFlowDownloadItem should reject a base-resolution CDN URL referred from Gemini (no double-processing)', () => {
    assert.equal(
        isInterceptableFlowDownloadItem({
            url: 'https://lh3.googleusercontent.com/some-token=s2048',
            referrer: 'https://gemini.google.com/app'
        }),
        false
    );
});

test('isInterceptableFlowDownloadItem should reject a missing/empty item', () => {
    assert.equal(isInterceptableFlowDownloadItem(null), false);
    assert.equal(isInterceptableFlowDownloadItem({}), false);
    assert.equal(isInterceptableFlowDownloadItem({ url: '' }), false);
});

test('resolveFlowDownloadFilename should prefer item.filename', () => {
    assert.equal(
        resolveFlowDownloadFilename({ filename: 'flow-video.mp4', suggestedFilename: 'other.mp4' }),
        'flow-video.mp4'
    );
});

test('resolveFlowDownloadFilename should fall back to suggestedFilename', () => {
    assert.equal(
        resolveFlowDownloadFilename({ suggestedFilename: 'other.mp4' }),
        'other.mp4'
    );
});

test('resolveFlowDownloadFilename should return an empty string when neither is present', () => {
    assert.equal(resolveFlowDownloadFilename({}), '');
    assert.equal(resolveFlowDownloadFilename(null), '');
});
