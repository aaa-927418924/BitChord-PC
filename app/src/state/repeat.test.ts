// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeRepeat, usePlayer } from './player';

describe('repeat modes', () => {
  afterEach(() => {
    usePlayer.getState().setRepeat('all');
  });

  it('only offers playlist repeat and repeat one', () => {
    expect(normalizeRepeat('off')).toBe('all');
    expect(normalizeRepeat(undefined)).toBe('all');
    expect(normalizeRepeat('one')).toBe('one');
    expect(normalizeRepeat('all')).toBe('all');
    const player = usePlayer.getState();
    expect(player.repeat).toBe('all');
    player.setRepeat('one');
    expect(usePlayer.getState().repeat).toBe('one');
    player.cycleRepeat();
    expect(usePlayer.getState().repeat).toBe('all');
    player.cycleRepeat();
    expect(usePlayer.getState().repeat).toBe('one');
    player.setRepeat('off');
    expect(usePlayer.getState().repeat).toBe('all');
  });
});
