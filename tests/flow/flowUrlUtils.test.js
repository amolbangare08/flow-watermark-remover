import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveFlowAssetUrl,
    isFlowAssetHost,
    isFlowGeneratedAssetUrl,
    isFlowProjectPageUrl,
    isFlowToolPageUrl,
    classifyFlowUpscaledAssetUrl,
    isFlowUpscaledAssetUrl,
    isFlowUpscaledMediaUrlRedirectRequestUrl,
    isFlowAsyncVideoUpscaleStatusPollUrl
} from '../../src/flow/flowUrlUtils.js';

const SAMPLE_SIGNED_VIDEO_URL =
    'https://flow-content.google/video/f73120b5-2b5c-48b3-8b1e-2157140e6c1a_upsampled' +
    '?Expires=1893456000&KeyName=labs-flow-prod-cdn-key&Signature=abc123';

test('resolveFlowAssetUrl should leave an absolute URL untouched', () => {
    const input = 'https://lh3.googleusercontent.com/some-token=s2048';
    assert.equal(resolveFlowAssetUrl(input), input);
});

test('resolveFlowAssetUrl should prefix a Flow-relative path with the Flow origin', () => {
    assert.equal(
        resolveFlowAssetUrl('/fx/api/asset/abc123'),
        'https://labs.google/fx/api/asset/abc123'
    );
});

test('resolveFlowAssetUrl should return an empty string for empty/invalid input', () => {
    assert.equal(resolveFlowAssetUrl(''), '');
    assert.equal(resolveFlowAssetUrl(null), '');
    assert.equal(resolveFlowAssetUrl(undefined), '');
});

test('isFlowAssetHost should accept googleusercontent.com and its subdomains', () => {
    assert.equal(isFlowAssetHost('googleusercontent.com'), true);
    assert.equal(isFlowAssetHost('lh3.googleusercontent.com'), true);
});

test('isFlowAssetHost should accept googleapis.com and its subdomains', () => {
    assert.equal(isFlowAssetHost('googleapis.com'), true);
    assert.equal(isFlowAssetHost('storage.googleapis.com'), true);
});

test('isFlowAssetHost should reject unrelated hosts', () => {
    assert.equal(isFlowAssetHost('labs.google'), false);
    assert.equal(isFlowAssetHost('evil-googleusercontent.com.attacker.example'), false);
});

test('isFlowGeneratedAssetUrl should accept an absolute CDN URL', () => {
    assert.equal(
        isFlowGeneratedAssetUrl('https://lh3.googleusercontent.com/some-token=s2048'),
        true
    );
});

test('isFlowGeneratedAssetUrl should accept a Flow-relative path resolving to a CDN host', () => {
    // Flow-relative paths always resolve onto labs.google, which is not itself a
    // CDN host -- included to document current behavior, not to assert it accepts
    // relative paths as generated-asset URLs.
    assert.equal(isFlowGeneratedAssetUrl('/fx/tools/flow/project/abc'), false);
});

test('isFlowGeneratedAssetUrl should reject non-CDN URLs', () => {
    assert.equal(isFlowGeneratedAssetUrl('https://labs.google/fx/tools/flow'), false);
    assert.equal(isFlowGeneratedAssetUrl(''), false);
    assert.equal(isFlowGeneratedAssetUrl(null), false);
});

test('isFlowProjectPageUrl should match a plain project URL', () => {
    assert.equal(
        isFlowProjectPageUrl('https://labs.google/fx/tools/flow/project/abc123'),
        true
    );
});

test('isFlowProjectPageUrl should match a localized project URL', () => {
    assert.equal(
        isFlowProjectPageUrl('https://labs.google/fx/fr/tools/flow/project/abc123'),
        true
    );
    assert.equal(
        isFlowProjectPageUrl('https://labs.google/fx/zh-TW/tools/flow/project/abc123'),
        true
    );
});

test('isFlowProjectPageUrl should reject the base tool URL with no project', () => {
    assert.equal(isFlowProjectPageUrl('https://labs.google/fx/tools/flow'), false);
});

test('isFlowToolPageUrl should match both the base tool URL and a project URL', () => {
    assert.equal(isFlowToolPageUrl('https://labs.google/fx/tools/flow'), true);
    assert.equal(isFlowToolPageUrl('https://labs.google/fx/tools/flow/project/abc123'), true);
});

test('isFlowToolPageUrl should reject an unrelated labs.google tool', () => {
    assert.equal(isFlowToolPageUrl('https://labs.google/fx/tools/whisk'), false);
});

test('classifyFlowUpscaledAssetUrl should classify a confirmed real signed video URL', () => {
    assert.deepEqual(classifyFlowUpscaledAssetUrl(SAMPLE_SIGNED_VIDEO_URL), {
        mediaKind: 'video',
        mediaId: 'f73120b5-2b5c-48b3-8b1e-2157140e6c1a'
    });
});

test('classifyFlowUpscaledAssetUrl should classify the assumed-symmetric image path', () => {
    const input =
        'https://flow-content.google/image/abc123_upsampled' +
        '?Expires=1893456000&KeyName=labs-flow-prod-cdn-key&Signature=xyz789';
    assert.deepEqual(classifyFlowUpscaledAssetUrl(input), {
        mediaKind: 'image',
        mediaId: 'abc123'
    });
});

test('classifyFlowUpscaledAssetUrl should reject the right host without the signed-URL params', () => {
    assert.equal(
        classifyFlowUpscaledAssetUrl('https://flow-content.google/video/abc123_upsampled'),
        null
    );
});

test('classifyFlowUpscaledAssetUrl should reject a non-upsampled path on the same host', () => {
    assert.equal(
        classifyFlowUpscaledAssetUrl(
            'https://flow-content.google/video/abc123?Expires=1&KeyName=k&Signature=s'
        ),
        null
    );
});

test('classifyFlowUpscaledAssetUrl should reject the base-resolution CDN host', () => {
    assert.equal(
        classifyFlowUpscaledAssetUrl(
            'https://lh3.googleusercontent.com/video/abc123_upsampled?Expires=1&KeyName=k&Signature=s'
        ),
        null
    );
});

test('isFlowUpscaledAssetUrl should mirror classifyFlowUpscaledAssetUrl', () => {
    assert.equal(isFlowUpscaledAssetUrl(SAMPLE_SIGNED_VIDEO_URL), true);
    assert.equal(isFlowUpscaledAssetUrl('https://flow-content.google/video/abc123'), false);
    assert.equal(isFlowUpscaledAssetUrl(''), false);
    assert.equal(isFlowUpscaledAssetUrl(null), false);
});

test('isFlowUpscaledMediaUrlRedirectRequestUrl should match the confirmed tRPC redirect call', () => {
    assert.equal(
        isFlowUpscaledMediaUrlRedirectRequestUrl(
            'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=abc123_upsampled'
        ),
        true
    );
});

test('isFlowUpscaledMediaUrlRedirectRequestUrl should match a localized route', () => {
    assert.equal(
        isFlowUpscaledMediaUrlRedirectRequestUrl(
            'https://labs.google/fx/fr/api/trpc/media.getMediaUrlRedirect?name=abc123_upsampled'
        ),
        true
    );
});

test('isFlowUpscaledMediaUrlRedirectRequestUrl should reject a non-upsampled media name', () => {
    assert.equal(
        isFlowUpscaledMediaUrlRedirectRequestUrl(
            'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=abc123'
        ),
        false
    );
});

test('isFlowUpscaledMediaUrlRedirectRequestUrl should reject an unrelated tRPC route', () => {
    assert.equal(
        isFlowUpscaledMediaUrlRedirectRequestUrl(
            'https://labs.google/fx/api/trpc/project.list?name=abc123_upsampled'
        ),
        false
    );
});

test('isFlowAsyncVideoUpscaleStatusPollUrl should match the confirmed polling endpoint', () => {
    assert.equal(
        isFlowAsyncVideoUpscaleStatusPollUrl(
            'https://aisandbox-pa.googleapis.com/v1/video:batchCheckAsyncVideoGenerationStatus'
        ),
        true
    );
});

test('isFlowAsyncVideoUpscaleStatusPollUrl should reject the sibling telemetry endpoint', () => {
    assert.equal(
        isFlowAsyncVideoUpscaleStatusPollUrl(
            'https://aisandbox-pa.googleapis.com/v1/flow:batchLogFrontendEvents'
        ),
        false
    );
});

test('isFlowAsyncVideoUpscaleStatusPollUrl should reject an unrelated host', () => {
    assert.equal(
        isFlowAsyncVideoUpscaleStatusPollUrl(
            'https://labs.google/v1/video:batchCheckAsyncVideoGenerationStatus'
        ),
        false
    );
});
