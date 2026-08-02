import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildFlowWatermarkCandidates,
    detectFlowWatermark,
    estimateFlowAlphaGain,
    removeAllFlowWatermarksFromImageData,
    removeFlowWatermarkFromImageData
} from '../../src/flow/flowWatermarkRemoval.js';
import { getEmbeddedAlphaMap } from '../../src/core/embeddedAlphaMaps.js';
import { interpolateAlphaMap } from '../../src/core/adaptiveDetector.js';
import { resolveOfficialGeminiSearchConfigEntries } from '../../src/core/geminiSizeCatalog.js';

function makeImageData(width, height, fill = 40) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = fill; data[i + 1] = fill; data[i + 2] = fill; data[i + 3] = 255;
    }
    return { data, width, height };
}

/** Composites the diamond template at `position` so a real mark can be detected. */
function paintWatermark(imageData, position, alpha = 0.5) {
    const base = getEmbeddedAlphaMap(96);
    const map = position.width === 96 ? base : interpolateAlphaMap(base, 96, position.width);
    for (let row = 0; row < position.height; row++) {
        for (let col = 0; col < position.width; col++) {
            const a = Math.abs(map[row * position.width + col]) * alpha;
            if (a <= 0) continue;
            const i = ((position.y + row) * imageData.width + (position.x + col)) * 4;
            for (let c = 0; c < 3; c++) {
                imageData.data[i + c] = a * 255 + (1 - a) * imageData.data[i + c];
            }
        }
    }
    return imageData;
}

test('buildFlowWatermarkCandidates should span the anchor space Flow has actually been seen to use', () => {
    const candidates = buildFlowWatermarkCandidates(2752, 1536);
    // Both real-world layouts observed at this dimension must be reachable.
    assert.ok(candidates.some((c) => c.size === 48 && c.marginRight === 88), 'pocket-watch layout');
    assert.ok(candidates.some((c) => c.size === 92 && c.marginRight === 148), 'grass layout');
    assert.ok(candidates.every((c) => c.x >= 0 && c.y >= 0));
});

test('buildFlowWatermarkCandidates should not emit candidates that fall outside a small image', () => {
    for (const c of buildFlowWatermarkCandidates(300, 300)) {
        assert.ok(c.x >= 0 && c.y >= 0, `${c.id} is outside the image`);
    }
});

test('detectFlowWatermark should locate a mark at the small-anchor layout', () => {
    const position = { x: 2616, y: 1400, width: 48, height: 48 };
    const image = paintWatermark(makeImageData(2752, 1536, 40), position, 0.45);

    const detected = detectFlowWatermark(image);
    assert.ok(detected, 'expected a detection');
    assert.equal(detected.logoSize, 48);
    assert.ok(Math.abs(detected.position.x - position.x) <= 4);
    assert.ok(Math.abs(detected.position.y - position.y) <= 4);
});

test('detectFlowWatermark should locate a mark at the larger, further-inset layout', () => {
    const position = { x: 2512, y: 1296, width: 92, height: 92 };
    const image = paintWatermark(makeImageData(2752, 1536, 120), position, 0.5);

    const detected = detectFlowWatermark(image);
    assert.ok(detected, 'expected a detection');
    assert.equal(detected.logoSize, 92);
    assert.ok(Math.abs(detected.position.x - position.x) <= 4);
});

test('detectFlowWatermark should return null on an image with no watermark', () => {
    assert.equal(detectFlowWatermark(makeImageData(2752, 1536, 40)), null);
});

test('estimateFlowAlphaGain should recover a stronger gain for a stronger mark', () => {
    const position = { x: 2512, y: 1296, width: 92, height: 92 };
    const alphaMap = interpolateAlphaMap(getEmbeddedAlphaMap(96), 96, 92);

    const faint = estimateFlowAlphaGain(paintWatermark(makeImageData(2752, 1536, 120), position, 0.25), position, alphaMap);
    const strong = estimateFlowAlphaGain(paintWatermark(makeImageData(2752, 1536, 120), position, 0.6), position, alphaMap);

    assert.ok(strong.alphaGain > faint.alphaGain,
        `a more opaque mark must need more gain (faint ${faint.alphaGain}, strong ${strong.alphaGain})`);
});

test('removeFlowWatermarkFromImageData should neutralise the mark it detects', () => {
    const position = { x: 2512, y: 1296, width: 92, height: 92 };
    const image = paintWatermark(makeImageData(2752, 1536, 120), position, 0.5);

    const lumAt = (d, x, y) => { const i = (y * 2752 + x) * 4; return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; };
    const before = lumAt(image.data, 2558, 1342);

    const result = removeFlowWatermarkFromImageData(image);
    assert.ok(result?.applied);
    assert.equal(result.logoSize, 92);

    const after = lumAt(image.data, 2558, 1342);
    assert.ok(Math.abs(after - 120) < Math.abs(before - 120),
        `centre should move back toward the background (was ${before.toFixed(1)}, now ${after.toFixed(1)}, background 120)`);
});

test('removeFlowWatermarkFromImageData should leave an unwatermarked image untouched', () => {
    const image = makeImageData(2752, 1536, 40);
    const before = Uint8ClampedArray.from(image.data);

    assert.equal(removeFlowWatermarkFromImageData(image), null);
    assert.deepEqual(image.data, before, 'nothing may be modified when nothing is detected');
});

test('removeFlowWatermarkFromImageData should reject unusable input', () => {
    assert.equal(removeFlowWatermarkFromImageData(null), null);
    assert.equal(removeFlowWatermarkFromImageData({ width: 0, height: 0 }), null);
});

test('removeFlowWatermarkFromImageData should honour an explicit alphaGain override', () => {
    const position = { x: 2512, y: 1296, width: 92, height: 92 };
    const image = paintWatermark(makeImageData(2752, 1536, 120), position, 0.5);
    const result = removeFlowWatermarkFromImageData(image, { alphaGain: 0.42 });
    assert.equal(result.alphaGain, 0.42);
});

test('removeAllFlowWatermarksFromImageData should clear BOTH marks on an upscaled-style image', () => {
    // Mirrors a real "2K Upscaled" download: the enlarged original mark plus a second
    // freshly-stamped one. Flow's on-page preview only ever shows the first.
    const big = { x: 2508, y: 1292, width: 100, height: 100 };
    const small = { x: 2616, y: 1400, width: 48, height: 48 };
    let image = makeImageData(2752, 1536, 120);
    image = paintWatermark(image, big, 0.5);
    image = paintWatermark(image, small, 0.5);

    const removals = removeAllFlowWatermarksFromImageData(image);
    assert.equal(removals.length, 2, 'both marks must be removed');
    const sizes = removals.map((r) => r.logoSize).sort((a, b) => a - b);
    assert.ok(sizes[0] <= 52 && sizes[1] >= 96, `unexpected sizes ${sizes}`);
});

test('removeAllFlowWatermarksFromImageData should not clean the same spot twice', () => {
    // Guard against the observed failure where the detector re-fires on an
    // already-cleaned mark at a slightly different size and over-corrects it dark.
    const position = { x: 2616, y: 1400, width: 48, height: 48 };
    const image = paintWatermark(makeImageData(2752, 1536, 120), position, 0.45);

    const removals = removeAllFlowWatermarksFromImageData(image);
    assert.equal(removals.length, 1, `only one mark exists, got ${removals.length} removals`);
});

test('textured pixels with no watermark must be left completely alone', () => {
    // Regression guard for the reported bug: a build that removed at a fixed anchor
    // without checking evidence stamped a diamond-shaped artifact into clean corners.
    // Real marks correlate 0.56-0.91 against the template; a corner carrying only
    // detail scored 0.24 and -0.28, so it must fall below the gate.
    //
    // Deliberately textured rather than flat: correlation is amplitude-invariant, so
    // the interesting question is whether *detail* can masquerade as a watermark, not
    // whether a faint one can (a faint real mark should still be removed).
    const image = makeImageData(2752, 1536, 120);
    let seed = 12345;
    for (let i = 0; i < image.data.length; i += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const n = 120 + ((seed >> 16) % 60) - 30;
        image.data[i] = n; image.data[i + 1] = n; image.data[i + 2] = n;
    }
    const before = Uint8ClampedArray.from(image.data);

    assert.deepEqual(removeAllFlowWatermarksFromImageData(image), []);
    assert.deepEqual(image.data, before, 'clean pixels must never be modified');
});

test('a removal that survives the gate should report the evidence it was accepted on', () => {
    const position = { x: 2616, y: 1400, width: 48, height: 48 };
    const image = paintWatermark(makeImageData(2752, 1536, 40), position, 0.45);
    const result = removeFlowWatermarkFromImageData(image);
    assert.ok(result.spatialCorrelation >= 0.45, `expected a strong match, got ${result.spatialCorrelation}`);
});

test('removeAllFlowWatermarksFromImageData should return an empty list for a clean image', () => {
    const image = makeImageData(2752, 1536, 40);
    const before = Uint8ClampedArray.from(image.data);
    assert.deepEqual(removeAllFlowWatermarksFromImageData(image), []);
    assert.deepEqual(image.data, before);
});

test('Flow detection must NOT alter the shared Gemini catalog for the same dimension', () => {
    // Regression guard: an earlier attempt put Flow's anchor into geminiSizeCatalog.js
    // and broke "should keep 2752x1536 official 2K sample on the canonical 96px anchor".
    const entries = resolveOfficialGeminiSearchConfigEntries(2752, 1536);
    assert.equal(entries[0].config.logoSize, 96);
    assert.equal(entries[0].config.marginRight, 64);
});
