import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { FACE_IDS } from '../src/shared/agentFaces';

const gen = (name: string) => JSON.parse(readFileSync(join(__dirname, '../src-tauri/gen', name), 'utf8'));

// What unimux-catalog knows an unchanged ready agent by, in whatever language it was made. That it has the texts of today is up to `gen:check`.
describe('src-tauri/gen/ready-agents.json', () => {
  it('names only texts that the table beside it has in all languages', () => {
    const { agents, faces } = gen('ready-agents.json') as { agents: Record<string, { title: string; job: string; starters: string[] }>; faces: Record<string, string> };
    expect(Object.keys(faces)).toEqual([...FACE_IDS]);
    expect(Object.keys(agents)).toContain('organizer');
    const table = gen('messages.json') as Record<string, string[]>;
    const keys = [...Object.values(agents).flatMap(({ title, job, starters }) => [title, job, ...starters]), ...Object.values(faces)];
    expect(keys.filter((key) => table[key]?.filter(Boolean).length !== 5)).toEqual([]);
  });
});
