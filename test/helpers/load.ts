/**
 * Loads modules of the renderer one after another.
 *
 * Asked for at once (`Promise.all`), two of them can ask the test server for a third one that both need. When its cache is empty
 * and the first answer comes late, the second makes the test runner load that module again: the test then holds one copy and the
 * page another, and what the test does to its store reaches nobody. test/module-loads.test.ts keeps such loads out.
 */
export async function loadInOrder(load: (path: string) => Promise<any>, paths: readonly string[]): Promise<any[]> {
  const modules: any[] = [];
  for (const path of paths) modules.push(await load(path));
  return modules;
}
