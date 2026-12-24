/** Reads the front of a gallery file. The files are ours and tested, so this knows only the keys they use, one in a line. */
export interface StarterFile {
  name: string;
  description: string;
  skills: string[];
  /** The text below the front, as the catalog reads it back. */
  body: string;
}

const FRONT = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/;

export function readStarterFile(raw: string): StarterFile {
  // A checkout with CRLF endings must not change what is written.
  const [, front, body] = FRONT.exec(raw.replaceAll('\r\n', '\n')) ?? [];
  if (front === undefined) throw new Error('A gallery file needs a front.');
  const value = (key: string): string => new RegExp(`^${key}: (.+)$`, 'm').exec(front)?.[1].trim() ?? '';
  return { name: value('name'), description: value('description'), skills: [...front.matchAll(/^ {2}- (.+)$/gm)].map((line) => line[1].trim()), body: body.trimEnd() };
}
