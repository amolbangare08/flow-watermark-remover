import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveFlowWatermarkAnchor,
    calculateFlowWatermarkPosition,
    listKnownFlowWatermarkDimensions
} from '../../src/flow/flowWatermarkAnchors.js';
import { removeFlowWatermarkFromImageData } from '../../src/flow/flowWatermarkRemoval.js';
import { resolveOfficialGeminiSearchConfigEntries } from '../../src/core/geminiSizeCatalog.js';

function makeImageData(width, height, fill = 8) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = fill; data[i + 1] = fill; data[i + 2] = fill; data[i + 3] = 255;
    }
    return { data, width, height };
}

test('resolveFlowWatermarkAnchor should return the confirmed 2752x1536 anchor', () => {
    const anchor = resolveFlowWatermarkAnchor(2752, 1536);
    assert.equal(anchor.logoSize, 54);
    assert.equal(anchor.marginRight, 86);
    assert.equal(anchor.marginBottom, 86);
    assert.equal(anchor.alphaGain, 0.6);
});

test('resolveFlowWatermarkAnchor should return null for unconfirmed dimensions', () => {
    assert.equal(resolveFlowWatermarkAnchor(1024, 1024), null);
    assert.equal(resolveFlowWatermarkAnchor(2816, 1536), null);
});

test('calculateFlowWatermarkPosition should place the mark at the measured centroid', () => {
    const anchor = resolveFlowWatermarkAnchor(2752, 1536);
    const position = calculateFlowWatermarkPosition(2752, 1536, anchor);
    assert.deepEqual(position, { x: 2612, y: 1396, width: 54, height: 54 });
    // Measured centroid of the real mark was (2638.26, 1422.41).
    assert.ok(Math.abs((position.x + position.width / 2) - 2638.26) < 1.5);
    assert.ok(Math.abs((position.y + position.height / 2) - 1422.41) < 1.5);
});

test('calculateFlowWatermarkPosition should reject anchors that fall outside the image', () => {
    assert.equal(calculateFlowWatermarkPosition(100, 100, { logoSize: 54, marginRight: 86, marginBottom: 86 }), null);
    assert.equal(calculateFlowWatermarkPosition(2752, 1536, null), null);
});

test('removeFlowWatermarkFromImageData should apply at the confirmed anchor and report what it did', () => {
    const imageData = makeImageData(2752, 1536);
    const result = removeFlowWatermarkFromImageData(imageData);

    assert.equal(result.applied, true);
    assert.equal(result.logoSize, 54);
    assert.equal(result.alphaGain, 0.6);
    assert.deepEqual(result.position, { x: 2612, y: 1396, width: 54, height: 54 });
});

test('removeFlowWatermarkFromImageData should only modify pixels inside the mark region', () => {
    const imageData = makeImageData(2752, 1536, 120);
    const before = Uint8ClampedArray.from(imageData.data);
    removeFlowWatermarkFromImageData(imageData);

    const idx = (x, y) => (y * 2752 + x) * 4;
    // far from the mark -> untouched
    assert.equal(imageData.data[idx(10, 10)], before[idx(10, 10)]);
    assert.equal(imageData.data[idx(2700, 1500)], before[idx(2700, 1500)]);
    // mark centre -> changed
    assert.notEqual(imageData.data[idx(2639, 1423)], before[idx(2639, 1423)]);
});

test('removeFlowWatermarkFromImageData should return null for unconfirmed dimensions so the caller can fall back', () => {
    assert.equal(removeFlowWatermarkFromImageData(makeImageData(1024, 1024)), null);
    assert.equal(removeFlowWatermarkFromImageData(null), null);
    assert.equal(removeFlowWatermarkFromImageData({ width: 0, height: 0 }), null);
});

test('removeFlowWatermarkFromImageData should honour an explicit alphaGain override', () => {
    const a = makeImageData(2752, 1536, 120);
    const b = makeImageData(2752, 1536, 120);
    removeFlowWatermarkFromImageData(a, { alphaGain: 0.2 });
    const strong = removeFlowWatermarkFromImageData(b, { alphaGain: 0.9 });

    assert.equal(strong.alphaGain, 0.9);
    const idx = (2639 * 1 + 1423 * 2752) * 4;
    assert.notEqual(a.data[idx], b.data[idx], 'different gains must produce different output');
});

test('listKnownFlowWatermarkDimensions should expose the confirmed set', () => {
    assert.deepEqual(listKnownFlowWatermarkDimensions(), ['2752x1536']);
});

test('Flow anchors must NOT leak into the shared Gemini catalog for the same dimension', () => {
    // Regression guard: adding Flow's anchor to geminiSizeCatalog.js was tried and
    // broke "should keep 2752x1536 official 2K sample on the canonical 96px anchor".
    // Gemini's own 2K config must stay first and unpolluted by Flow's 54px anchor.
    const entries = resolveOfficialGeminiSearchConfigEntries(2752, 1536);
    assert.equal(entries[0].config.logoSize, 96);
    assert.equal(entries[0].config.marginRight, 64);
    assert.ok(
        !entries.some((entry) => entry.config.logoSize === 54 && entry.config.marginRight === 86),
        'the Flow anchor must not appear as a Gemini catalog candidate'
    );
});
