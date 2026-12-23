import test from 'node:test';
import assert from 'node:assert/strict';
import { selectAbrTier } from './abrEngine';

test('selectAbrTier adapts upward on high bandwidth + healthy buffer', () => {
  const decision = selectAbrTier({
    mode: 'auto',
    measuredBandwidthKbps: 9000,
    bufferAheadSec: 5.0,
    currentTier: '480p',
    availableTiers: ['360p', '480p', '720p', '1080p'],
  });
  assert.equal(decision.selectedTier, '1080p');
  assert.equal(decision.switched, true);
});

test('selectAbrTier holds tier while buffer is below step-up threshold', () => {
  const decision = selectAbrTier({
    mode: 'auto',
    measuredBandwidthKbps: 9000,
    bufferAheadSec: 2.2,
    currentTier: '480p',
    availableTiers: ['360p', '480p', '720p', '1080p'],
  });
  assert.equal(decision.selectedTier, '480p');
  assert.equal(decision.switched, false);
});

test('selectAbrTier drops immediately on low buffer (< 1.5s)', () => {
  const decision = selectAbrTier({
    mode: 'auto',
    measuredBandwidthKbps: 8000,
    bufferAheadSec: 0.9,
    currentTier: '1080p',
    availableTiers: ['360p', '480p', '720p', '1080p'],
  });
  assert.equal(decision.selectedTier, '360p');
  assert.equal(decision.switched, true);
});

test('selectAbrTier respects manual tier selection and partial available renditions', () => {
  const manual = selectAbrTier({
    mode: '720p',
    measuredBandwidthKbps: 400,
    bufferAheadSec: 1.0,
    currentTier: '360p',
    availableTiers: ['360p', '480p', '720p', '1080p'],
  });
  assert.equal(manual.selectedTier, '720p');

  const partial = selectAbrTier({
    mode: 'auto',
    measuredBandwidthKbps: 12000,
    bufferAheadSec: 8.0,
    currentTier: '360p',
    availableTiers: ['360p', '480p'],
  });
  assert.equal(partial.selectedTier, '480p');
});
