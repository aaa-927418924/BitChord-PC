import { openDB } from 'idb';
import { create } from 'zustand';

export const BACKGROUND_STORAGE_KEY = 'bitchord:background';
export const BACKGROUND_OPACITY_DEFAULT = 40;
export const BACKGROUND_OPACITY_MIN = 0;
export const BACKGROUND_OPACITY_MAX = 100;
export const BACKGROUND_BLUR_DEFAULT = 0;
export const BACKGROUND_BLUR_MIN = 0;
export const BACKGROUND_BLUR_MAX = 40;

const DB_NAME = 'bitchord-background';
const STORE_NAME = 'images';
const IMAGE_KEY = 'background';

interface StoredImage {
  blob: Blob;
  name: string;
}

interface BackgroundSettings {
  opacity: number;
  blur: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readSettings(): BackgroundSettings {
  try {
    const parsed = JSON.parse(localStorage.getItem(BACKGROUND_STORAGE_KEY) ?? '{}') as Partial<BackgroundSettings>;
    const opacity = typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity) ? parsed.opacity : BACKGROUND_OPACITY_DEFAULT;
    const blur = typeof parsed.blur === 'number' && Number.isFinite(parsed.blur) ? parsed.blur : BACKGROUND_BLUR_DEFAULT;
    return {
      opacity: clamp(opacity, BACKGROUND_OPACITY_MIN, BACKGROUND_OPACITY_MAX),
      blur: clamp(blur, BACKGROUND_BLUR_MIN, BACKGROUND_BLUR_MAX),
    };
  } catch {
    return { opacity: BACKGROUND_OPACITY_DEFAULT, blur: BACKGROUND_BLUR_DEFAULT };
  }
}

function saveSettings(settings: BackgroundSettings): void {
  try {
    localStorage.setItem(BACKGROUND_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // The slider still moves for this session when storage is unavailable.
  }
}

let dbPromise: ReturnType<typeof openDB> | null = null;

function database() {
  dbPromise ??= openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    },
  }).catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

async function readStoredImage(): Promise<StoredImage | null> {
  const db = await database();
  return ((await db.get(STORE_NAME, IMAGE_KEY)) as StoredImage | undefined) ?? null;
}

async function writeStoredImage(image: StoredImage): Promise<void> {
  const db = await database();
  await db.put(STORE_NAME, image, IMAGE_KEY);
}

async function deleteStoredImage(): Promise<void> {
  const db = await database();
  await db.delete(STORE_NAME, IMAGE_KEY);
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(avif|bmp|gif|jpe?g|png|webp)$/i.test(file.name);
}

function revoke(url: string | null): void {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

interface BackgroundState extends BackgroundSettings {
  imageUrl: string | null;
  imageName: string | null;
  ready: boolean;
  setImage: (file: File) => Promise<void>;
  clearImage: () => Promise<void>;
  setOpacity: (opacity: number) => void;
  setBlur: (blur: number) => void;
}

/**
 * The app-wide background image and its display settings.
 * The image blob lives in IndexedDB (so it survives restarts without hitting the
 * small localStorage quota); opacity and blur are tiny and stay in localStorage.
 */
export const useBackgroundSettings = create<BackgroundState>()((set, get) => ({
  ...readSettings(),
  imageUrl: null,
  imageName: null,
  ready: false,
  setImage: async (file) => {
    if (!isImageFile(file)) throw new Error('Choose an image file (PNG, JPG, WebP, GIF or AVIF).');
    // Save first so a storage failure doesn't silently lose the choice on restart.
    let stored = false;
    try {
      await writeStoredImage({ blob: file, name: file.name || 'Custom image' });
      stored = true;
    } catch {
      // Private mode or a blocked IndexedDB: still preview it for this session.
    }
    const previous = get().imageUrl;
    const imageUrl = URL.createObjectURL(file);
    revoke(previous);
    set({ imageUrl, imageName: file.name || 'Custom image', ready: true });
    if (!stored) console.warn('Background image could not be saved for the next launch.');
  },
  clearImage: async () => {
    const previous = get().imageUrl;
    try {
      await deleteStoredImage();
    } catch {
      // Nothing stored or storage blocked: clearing the preview is enough.
    }
    revoke(previous);
    set({ imageUrl: null, imageName: null });
  },
  setOpacity: (opacity) => {
    const next = clamp(opacity, BACKGROUND_OPACITY_MIN, BACKGROUND_OPACITY_MAX);
    const { blur } = get();
    saveSettings({ opacity: next, blur });
    set({ opacity: next });
  },
  setBlur: (blur) => {
    const next = clamp(blur, BACKGROUND_BLUR_MIN, BACKGROUND_BLUR_MAX);
    const { opacity } = get();
    saveSettings({ opacity, blur: next });
    set({ blur: next });
  },
}));

let loading: Promise<void> | null = null;

/** Loads the saved background once per app start. Safe to call from several mounts. */
export function initBackground(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    try {
      const stored = await readStoredImage();
      if (stored?.blob && !useBackgroundSettings.getState().imageUrl) {
        const imageUrl = URL.createObjectURL(stored.blob);
        useBackgroundSettings.setState({ imageUrl, imageName: stored.name || 'Custom image' });
      }
    } catch {
      // First run, private mode, or IndexedDB unavailable: no saved background.
    } finally {
      useBackgroundSettings.setState({ ready: true });
    }
  })();
  return loading;
}

/** Test helper: resets module state between tests. */
export function resetBackgroundForTests(): void {
  loading = null;
  dbPromise = null;
  const previous = useBackgroundSettings.getState().imageUrl;
  revoke(previous);
  useBackgroundSettings.setState({
    imageUrl: null,
    imageName: null,
    ready: false,
    opacity: BACKGROUND_OPACITY_DEFAULT,
    blur: BACKGROUND_BLUR_DEFAULT,
  });
}
