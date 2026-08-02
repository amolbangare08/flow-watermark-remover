import { removeWatermark } from '../core/blendModes.js';
import { getEmbeddedAlphaMap } from '../core/embeddedAlphaMaps.js';
import { interpolateAlphaMap } from '../core/adaptiveDetector.js';
import {
  calculateFlowWatermarkPosition,
  resolveFlowWatermarkAnchor
} from './flowWatermarkAnchors.js';

// Applies removal at Flow's KNOWN anchor instead of running Gemini's candidate
// search. This exists because the shared engine, given a real Flow image, ranks a
// near-no-op false positive above the genuinely correct removal: on the confirmed
// sample the correct candidate had the best evidence of any candidate (evidenceLoss
// 0.23) but lost to one with evidenceLoss 0.94 because real removal over a dark
// background scores as "damage". Rather than retune shared scoring that all Gemini
// paths depend on, Flow uses its own confirmed geometry.
//
// Deliberately conservative: if the image's dimensions are not a confirmed Flow
// anchor, this returns null and the caller falls back to the normal engine.

const FALLBACK_ALPHA_GAIN = 0.6;

function resolveAlphaMapForSize(logoSize) {
  const embedded = getEmbeddedAlphaMap(logoSize);
  if (embedded) return embedded;
  const base = getEmbeddedAlphaMap(96);
  return base ? interpolateAlphaMap(base, 96, logoSize) : null;
}

/**
 * @returns {{applied: true, position, logoSize, alphaGain}|null}
 *          null when this image is not a known Flow anchor (caller should fall back)
 */
export function removeFlowWatermarkFromImageData(imageData, options = {}) {
  if (!imageData?.width || !imageData?.height) return null;

  const anchor = resolveFlowWatermarkAnchor(imageData.width, imageData.height);
  if (!anchor) return null;

  const position = calculateFlowWatermarkPosition(imageData.width, imageData.height, anchor);
  if (!position) return null;

  const alphaMap = resolveAlphaMapForSize(anchor.logoSize);
  if (!alphaMap || alphaMap.length !== position.width * position.height) return null;

  const alphaGain = Number.isFinite(options.alphaGain)
    ? options.alphaGain
    : (anchor.alphaGain ?? FALLBACK_ALPHA_GAIN);

  removeWatermark(imageData, alphaMap, position, { alphaGain });

  return {
    applied: true,
    position,
    logoSize: anchor.logoSize,
    alphaGain
  };
}
