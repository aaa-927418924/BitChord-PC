// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_OPACITY_DEFAULT,
  BACKGROUND_OPACITY_MAX,
  BACKGROUND_OPACITY_MIN,
  BACKGROUND_STORAGE_KEY,
  resetBackgroundForTests,
  useBackgroundSettings,
} from './background';

let urlCounter = 0;

beforeEach(() => {
  localStorage.clear();
  resetBackgroundForTests();
  urlCounter = 0;
  URL.createObjectURL = vi.fn(() => `blob:bitchord-test-${++urlCounter}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  resetBackgroundForTests();
  vi.restoreAllMocks();
});

describe('background settings store', () => {
  it('clamps and persists opacity and blur', () => {
    const state = useBackgroundSettings.getState();
    state.setOpacity(140);
    state.setBlur(-10);
    expect(useBackgroundSettings.getState().opacity).toBe(BACKGROUND_OPACITY_MAX);
    expect(useBackgroundSettings.getState().blur).toBe(BACKGROUND_BLUR_MIN);
    expect(JSON.parse(localStorage.getItem(BACKGROUND_STORAGE_KEY)!)).toEqual({
      opacity: BACKGROUND_OPACITY_MAX,
      blur: BACKGROUND_BLUR_MIN,
    });

    state.setOpacity(55);
    state.setBlur(44);
    expect(useBackgroundSettings.getState().opacity).toBe(55);
    expect(useBackgroundSettings.getState().blur).toBe(BACKGROUND_BLUR_MAX);
    expect(JSON.parse(localStorage.getItem(BACKGROUND_STORAGE_KEY)!)).toEqual({
      opacity: 55,
      blur: BACKGROUND_BLUR_MAX,
    });

    state.setOpacity(-1);
    expect(useBackgroundSettings.getState().opacity).toBe(BACKGROUND_OPACITY_MIN);
  });

  it('rejects non-image files and previews a chosen image until it is removed', async () => {
    const store = useBackgroundSettings.getState();
    await expect(store.setImage(new File(['hello'], 'notes.txt', { type: 'text/plain' }))).rejects.toThrow(
      /image file/,
    );
    expect(useBackgroundSettings.getState().imageUrl).toBeNull();

    await store.setImage(new File([new Uint8Array([1, 2, 3])], 'wallpaper.png', { type: 'image/png' }));
    expect(useBackgroundSettings.getState().imageUrl).toBe('blob:bitchord-test-1');
    expect(useBackgroundSettings.getState().imageName).toBe('wallpaper.png');

    await useBackgroundSettings.getState().clearImage();
    expect(useBackgroundSettings.getState().imageUrl).toBeNull();
    expect(useBackgroundSettings.getState().imageName).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:bitchord-test-1');
  });

  it('keeps the default opacity when nothing was saved', () => {
    expect(useBackgroundSettings.getState().opacity).toBe(BACKGROUND_OPACITY_DEFAULT);
  });
});
