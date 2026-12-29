// Saved data for the scripts that open Agent mode on existing threads (verify-chat.mjs, perf-chat.mjs): a state.json and
// threads in the formats of `src/shared/chat.ts`. The app must not run on the folder meanwhile.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const js = JSON.stringify;
const PROJECT_ID = 'chat';

/** Writes `<data>/state.json` as 1.2.8 left it, with one project; `settings`: what differs from the defaults. */
export function seedState(dataDir, { projectPath, settings = {} }) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: PROJECT_ID,
    projects: [{ id: PROJECT_ID, name: 'Chat check', path: projectPath, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
      cells: [{ id: 'chat-cell', name: 'Shell', profileId: 'shell' }],
    }] }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    snippets: [], presets: [],
    settings: { language: 'en', appearance: { theme: 'dark' }, fontSize: 13, shell: process.platform === 'win32' ? 'cmd' : 'zsh', lastProfileId: 'shell', backgroundLoad: 'off', ...settings },
  }));
  return { projectId: PROJECT_ID };
}

/** The user said yes to these folders (`unimux-chat/src/trust.rs`): agents start in them without a question. */
export function seedTrust(dataDir, ...folders) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'trusted-folders.json'), js({ version: 1, folders: folders.map((folder) => realpathSync.native(folder)) }));
}

/** A made-up login of Claude in the scratch home; the app has to run with `NO_LIMITS`. */
export function seedClaudeLogin(home) {
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', '.credentials.json'), js({
    claudeAiOauth: { accessToken: 'fake-access-chat', refreshToken: 'fake-refresh-chat', expiresAt: Date.now() + 24 * 3_600_000, scopes: ['user:inference'], subscriptionType: 'max' },
  }));
  writeFileSync(join(home, '.claude.json'), js({
    oauthAccount: { emailAddress: 'chat@example.com', organizationName: 'Chat', accountUuid: 'fake-uuid-chat', organizationUuid: 'fake-org-chat' }, projects: {},
  }));
}

/** A made-up login of Codex in the scratch home; the app has to run with `NO_LIMITS`. */
export function seedCodexLogin(home) {
  mkdirSync(join(home, '.codex'), { recursive: true });
  const jwt = (claims) => `h.${Buffer.from(js(claims)).toString('base64url')}.s`;
  const claim = { 'https://api.openai.com/auth': { chatgpt_user_id: 'fake-user-chat', chatgpt_account_id: 'fake-ws-chat', chatgpt_plan_type: 'plus' } };
  const tokens = { id_token: jwt({ email: 'chat@example.com', ...claim }), access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 30 * 86_400, ...claim }), refresh_token: 'fake-refresh-chat', account_id: 'fake-ws-chat' };
  writeFileSync(join(home, '.codex', 'auth.json'), js({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens, last_refresh: new Date().toISOString() }));
}

/** Nobody answers here: the limits of the made-up logins are never asked for at the vendor. */
export const NO_LIMITS = { MC_USAGE_CLAUDE_URL: 'http://127.0.0.1:9/usage', MC_USAGE_CLAUDE_TOKEN_URL: 'http://127.0.0.1:9/token', MC_USAGE_CODEX_URL: 'http://127.0.0.1:9/codex' };

/** The Markdown of the message at `index`; every tenth has a code block. */
function answerText(index) {
  const text = `Answer ${index}: the **parser** reads \`src/lines.ts\` once and keeps\n\n- the first part\n- the second part\n`;
  return index % 10 === 9 ? `${text}\n\`\`\`ts\nexport const step${index} = (line: string) => line.trim();\n\`\`\`\n` : text;
}

/**
 * Adds a stopped thread of `items` messages, the user's and the agent's in turn, to `<data>/chat`. With a `sessionId` its next
 * message resumes that session. Of the open tabs the app shows the one with the newest `updatedAt`.
 */
export function seedThread(dataDir, { threadId, projectId, cwd, provider = 'claude', items = 5000, title = 'Seeded thread', sessionId, updatedAt = Date.now() }) {
  const logs = join(dataDir, 'chat', 'threads');
  mkdirSync(logs, { recursive: true });
  const createdAt = updatedAt - items * 1000;
  const lines = [];
  const add = (at, event) => lines.push(js({ seq: lines.length + 1, at, event }));
  for (let index = 0, turn = 1; index < items; index += 2, turn++) {
    const at = createdAt + index * 1000;
    const turnId = `${threadId}:${turn}`;
    add(at, { type: 'turnStarted', turnId, origin: 'user' });
    add(at, { type: 'userMessage', itemId: `${turnId}:0`, text: `Question ${index}`, attachments: [] });
    if (index + 1 < items) {
      add(at + 900, { type: 'itemCompleted', item: { id: `${turnId}:1`, turnId, startedAt: at, endedAt: at + 900, kind: 'agentMessage', text: answerText(index + 1) } });
    }
    add(at + 1000, { type: 'turnEnded', turnId, status: { status: 'completed' }, durationMs: 1000 });
  }
  writeFileSync(join(logs, `${threadId}.jsonl`), `${lines.join('\n')}\n`);

  const index = join(dataDir, 'chat', 'threads.json');
  const threads = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')).threads : [];
  const thread = {
    id: threadId, agentRef: `builtin:${provider}`, projectId, cwd, title, titleSource: 'user', provider, model: null,
    ...(sessionId ? { providerSessionId: sessionId } : {}),
    permission: 'ask', status: 'stopped', createdAt, updatedAt, archived: false, unread: 0, needsYou: false,
  };
  writeFileSync(index, js({ version: 1, threads: [...threads.filter((t) => t.id !== threadId), thread] }));
}
