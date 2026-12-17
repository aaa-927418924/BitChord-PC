/** Whether this environment currently has a network connection. */
export function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/** Notify on browser online/offline transitions; returns an unsubscribe. */
export function watchConnectivity(handler: (online: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const notify = () => handler(isOnline());
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}
