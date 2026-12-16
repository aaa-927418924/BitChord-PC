import { describe, expect, it } from 'vitest';
import {
  loudnessGain,
  loudnessGainDb,
  MASTER_OUTPUT_GAIN,
  masterOutputLevel,
  MAX_LOUDNESS_GAIN_DB,
  MIN_LOUDNESS_GAIN_DB,
} from './loudness';

describe('loudness helpers', () => {
  it('calibrates 80% to the loudness 20% used to be', () => {
    expect(MASTER_OUTPUT_GAIN).toBe(0.25);
    expect(masterOutputLevel(0.8)).toBeCloseTo(0.2, 6);
    expect(masterOutputLevel(1)).toBeCloseTo(0.25, 6);
    expect(masterOutputLevel(0.2)).toBeCloseTo(0.05, 6);
    expect(masterOutputLevel(0.8, 1, true)).toBe(0);
    expect(masterOutputLevel(0.8, 0.5)).toBeCloseTo(0.1, 6);
    expect(masterOutputLevel(Number.NaN)).toBe(0);
  });

  it('attenuates loud tracks and never boosts quiet ones', () => {
    expect(loudnessGainDb(7, true)).toBe(-7);
    expect(loudnessGainDb(-7, true)).toBe(0);
    expect(loudnessGainDb(0, true)).toBe(0);
    expect(loudnessGainDb(20, true)).toBe(MIN_LOUDNESS_GAIN_DB);
    expect(loudnessGainDb(-20, true)).toBe(MAX_LOUDNESS_GAIN_DB);
    expect(loudnessGainDb(7, false)).toBe(0);
    expect(loudnessGainDb(null, true)).toBe(0);
    expect(loudnessGainDb(Number.NaN, true)).toBe(0);
    expect(loudnessGain(7, true)).toBeCloseTo(10 ** (-7 / 20), 6);
    expect(loudnessGain(null, true)).toBe(1);
  });
});
