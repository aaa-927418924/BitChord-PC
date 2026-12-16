/**
 * Playback loudness helpers shared by the player's audio graph.
 *
 * - [MASTER_OUTPUT_GAIN] calibrates the volume slider: 80% on the slider is
 *   about what 20% used to be (20% × 1 / 80% = 0.25, i.e. -12 dB headroom).
 * - [loudnessGain] evens out track-to-track loudness using the source's
 *   relative loudness figure (YouTube's `audioConfig.loudnessDb`, same sign
 *   and limits as BitChord's Apple engine): a track marked louder than the
 *   target is turned down by up to 15 dB; quieter tracks are left alone so
 *   normalization never pushes a master into clipping.
 */

export const MASTER_OUTPUT_GAIN = 0.25;
export const MIN_LOUDNESS_GAIN_DB = -15;
export const MAX_LOUDNESS_GAIN_DB = 0;

/** The volume after calibration (0–1), before any per-track normalization. */
export function masterOutputLevel(volume: number, sleepGain = 1, muted = false): number {
  if (muted) return 0;
  const v = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0));
  const s = Math.min(1, Math.max(0, Number.isFinite(sleepGain) ? sleepGain : 1));
  return v * s * MASTER_OUTPUT_GAIN;
}

/** The gain in dB to apply to a track with [loudnessDb]; 0 when off or unknown. */
export function loudnessGainDb(loudnessDb: number | null | undefined, enabled: boolean): number {
  if (!enabled || loudnessDb == null || !Number.isFinite(loudnessDb)) return 0;
  const db = Math.max(MIN_LOUDNESS_GAIN_DB, Math.min(MAX_LOUDNESS_GAIN_DB, -loudnessDb));
  return db === 0 ? 0 : db;
}

/** The linear gain for [loudnessDb] (1 when off, unknown, or no attenuation needed). */
export function loudnessGain(loudnessDb: number | null | undefined, enabled: boolean): number {
  return 10 ** (loudnessGainDb(loudnessDb, enabled) / 20);
}
