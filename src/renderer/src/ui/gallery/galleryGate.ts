// The component gallery opens only in a check build (`VITE_MC_GALLERY=1`, set by build:check through msvc-run's flavourEnv)
// and only for a `?gallery=1` query. A release build never contains the gallery: main.tsx tests the env value first, so the
// bundler drops the lazy import.

/** Whether the gallery should replace the app: env `'1'` and a `gallery=1` query parameter, nothing else. */
export function galleryRequested(env: string | undefined, search: string): boolean {
  if (env !== '1') return false;
  return new URLSearchParams(search).get('gallery') === '1';
}
