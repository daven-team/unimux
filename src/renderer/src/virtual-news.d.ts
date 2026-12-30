// The release notes of this version, one module for each language (vite.news.ts).
declare module 'virtual:mc-news/*' {
  const own: { version: string; notes: string };
  export default own;
}
