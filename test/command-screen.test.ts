// What the windows of an install and a sign-in read from a terminal that is not on screen (shared/commandScreen.ts).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { typedInstallCommand, type ShellFamily } from '../src/shared/cliInstall';
import {
  ASK_IDLE_MS, ASK_SILENCE_MS, ASK_SURE_MS, AUX_TERMINAL, cleanCode, installReader, needsTerminal, signInAddress, signInReader, withoutLinkSecrets, type ScreenText,
} from '../src/shared/commandScreen';

const COLS = 100;
/** Text as a terminal of 100 columns holds it: long lines go on in wrapped rows, the cursor is at the end of the text. */
function screen(text: string, quietMs = 1000, cols = COLS): ScreenText {
  const rows = text.split('\n').flatMap((line) => {
    const parts = line.match(new RegExp(`.{1,${cols}}`, 'g')) ?? [''];
    return parts.map((part, i) => ({ text: i < parts.length - 1 ? part : part.trimEnd(), wrapped: i > 0 }));
  });
  return { rows, cols, cursorRow: rows.length - 1, cursorCol: text.length - text.lastIndexOf('\n') - 1, quietMs };
}
/** The first look at a terminal. */
const readInstall = (text: ScreenText) => installReader()(text);
const readSignIn = (text: ScreenText) => signInReader()(text);

it('gives the hidden terminal the size its pty has', () => {
  const rust = (file: string) => readFileSync(resolve(__dirname, '../src-tauri/crates/unimux-app/src/commands', file), 'utf8');
  const size = (text: string, cols: string, rows: string) => [cols, rows].map((name) => Number(new RegExp(`const ${name}: u16 = (\\d+);`).exec(text)?.[1]));
  expect(size(rust('agents/install.rs'), 'AUX_COLS', 'AUX_ROWS')).toEqual([AUX_TERMINAL.cols, AUX_TERMINAL.rows]);
});

describe('an install', () => {
  /** A profile that talks and asks nothing, the prompt with the typed line, and the output. */
  const typed = (family: ShellFamily = 'powershell', command = 'npm.cmd install -g @openai/codex') => typedInstallCommand(command, family);
  const PROFILE = 'Loading personal and system profiles took 5123ms.\nInstalling modules... Downloading theme\n';
  const install = (output: string, quietMs?: number) => readInstall(screen(`${PROFILE}PS C:\\Users\\me> ${typed()}\n${output}`, quietMs));

  it.each<ShellFamily>(['powershell', 'cmd', 'posix'])('takes neither the profile nor the typed line for a step or a question (%s)', (family) => {
    const seen = readInstall(screen(`${PROFILE}~ ${typed(family)}\n`, 60_000));
    expect(seen).toEqual({ step: null, ask: null });
  });

  it('also when the line editor broke the typed line itself', () => {
    const line = `PS C:\\Users\\me> ${typed()}`;
    const hard = `${line.slice(0, 92)}\n${line.slice(92)}`;
    expect(readInstall(screen(`${PROFILE}${hard}\n`, 60_000))).toEqual({ step: null, ask: null });
    expect(readInstall(screen(`${PROFILE}${hard}\nDownloading https://x.y/z.msi`)).step).toBe('download');
  });

  it('names a step only when the output says it', () => {
    expect(install('\\')).toEqual({ step: null, ask: null });
    expect(install('Found Codex [OpenAI.Codex] Version 1.0\nDownloading https://x.y/codex.msi').step).toBe('download');
    expect(install('Downloading https://x.y/codex.msi\nSuccessfully verified installer hash\nStarting package install...').step).toBe('install');
    expect(install('added 2 packages in 9s\n__AJZ_DONE__0\nPS C:\\Users\\me>')).toEqual({ step: 'check', ask: null });
  });

  it.each([
    ['[sudo] password for me:', 'password'], ['Password:', 'password'], ['[sudo] hasło użytkownika me:', 'password'], ['Mot de passe :', 'password'],
    ['Do you want to continue? [Y/n]', 'question'], ['Proceed (y/n)?', 'question'], ['Need to install the following packages: x\nOk to proceed? (y)', 'question'],
    ['Do you agree to all the source agreements terms?\n[Y] Yes  [N] No:', 'question'], ['Czy zgadzasz się na wszystkie warunki?\n[Y] Tak  [N] Nie:', 'question'],
    ['Zakończyć zadanie wsadowe (T/N)?', 'question'],
    ['Press any key to continue . . .', 'key'], ['Aby kontynuować, naciśnij dowolny klawisz . . .', 'key'], ['Press RETURN/ENTER to continue or any other key to abort:', 'key'],
    ['Proceed? (y/n) [n]: ', 'question'], ['Overwrite the existing install? y/N ', 'question'], ['Install to C:\\Tools (Y/n, default Y): ', 'question'],
    ['Are you sure you want to continue connecting (yes/no/[fingerprint])? ', 'question'], ['[sudo] wachtwoord voor me: ', 'password'],
    ['◆  Install the tools?\n│  ● Yes / ○ No\n└', 'choice'],
    ['How would you like to install?\n❯ 1. For me only\n  2. For everyone', 'choice'], ['◆  Pick a channel\n│  ● Stable\n│  ○ Nightly', 'choice'],
  ])('knows that %j waits for the user', (output, kind) => {
    expect(install(output).ask?.kind).toBe(kind);
  });

  it('waits for the screen to rest, and for silence before a question it does not know', () => {
    expect(install('Do you want to continue? [Y/n]', 100).ask).toBeNull();
    expect(install('Where should it go?', 1000).ask).toBeNull();
    expect(install('Where should it go?', ASK_SILENCE_MS).ask?.kind).toBe('question');
    // Output that goes on is no question, whatever it says.
    expect(install('Reset your password:\nadded 2 packages\n', 60_000).ask).toBeNull();
    expect(install('● Checked the disk\n● Checked the network\n', 60_000).ask).toBeNull();
  });

  it.each([
    ['Your choice [1]: ', ASK_SILENCE_MS, 'question'], ['Installation directory [/usr/local/bin]: ', ASK_SILENCE_MS, 'question'],
    ["Username for 'https://github.com': ", ASK_SILENCE_MS, 'maybe'], ['Give it a name ', ASK_IDLE_MS, 'maybe'],
    ['◇  Folder\n│  tools\n│\n◆  Name of the profile\n│  default\n└', ASK_SURE_MS, 'question'],
  ])('takes %j for a question once the command rests', (output, silence, kind) => {
    expect(install(output, silence - 1).ask).toBeNull();
    expect(install(output, silence).ask?.kind).toBe(kind);
  });

  it.each([
    'Give it a name\n', 'Downloading 45%', 'codex.msi  12.3 MB / 120 MB', 'Fetching [3/5]:', '[=====>', 'Waiting for the disk...', '\u28f7', '◆  Done\n└  See you\n',
  ])('takes %j for work that goes on, however long it is silent', (output) => {
    expect(install(output, 120_000).ask).toBeNull();
  });

  it.each(['Password:', 'Press RETURN/ENTER to continue or any other key to abort:', 'Your choice [1]:'])('does not ask %j again once it was answered', (prompt) => {
    const read = installReader();
    const look = (output: string, quietMs: number) => read(screen(`$ ${typed()}\n${output}`, quietMs)).ask;
    const first = look(prompt, ASK_SILENCE_MS);
    expect(first).not.toBeNull();
    // A redraw is no answer: the question stays, and stays the same one.
    expect(look(prompt, 0)).toEqual(first);
    for (const quietMs of [0, ASK_SURE_MS, 60_000]) expect(look(`${prompt}\n`, quietMs)).toBeNull();
    expect(look(`${prompt}\n${prompt}`, ASK_SILENCE_MS)?.id).not.toBe(first!.id);
  });

  it('knows a question that ended its line itself, until the output goes on', () => {
    const read = installReader();
    const look = (output: string, quietMs: number) => read(screen(`$ ${typed()}\nPress RETURN/ENTER to continue or any other key to abort:\n${output}`, quietMs)).ask?.kind;
    expect([look('', 1000), look('', ASK_SURE_MS), look('', 0), look('==> Downloading', 0)]).toEqual([undefined, 'key', 'key', undefined]);
  });

  it('tells the next question from the one before, whatever the width', () => {
    const first = install('Password:').ask?.id;
    expect(install('Password:').ask?.id).toBe(first);
    expect(readInstall(screen(`${PROFILE}PS C:\\Users\\me> ${typed()}\nPassword:`, 1000, 40)).ask?.id).toBe(first);
    expect(install('Password:\nSorry, try again.\nPassword:').ask?.id).not.toBe(first);
  });
});

describe('a sign-in', () => {
  const CLAUDE_URL = `https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key&code_challenge=${'a'.repeat(43)}&state=${'b'.repeat(43)}`;

  it('finds the page and the question for the code of Claude Code', () => {
    const output = `Opening browser to sign in…\nIf the browser didn't open, visit: ${CLAUDE_URL}\nPaste code here if prompted > `;
    const read = signInReader();
    expect(read(screen(output))).toMatchObject({ link: CLAUDE_URL, code: null, codeUnread: false, wantsCode: true, codePrompts: 1, ask: null });
    // It asked: a typed code, or a redraw, changes nothing about that.
    expect(read(screen(`${output}abc#def`, 60_000))).toMatchObject({ wantsCode: true, codeUnread: false, codePrompts: 1, ask: null });
    expect(read(screen(`${output}abc#def\nInvalid code\nPaste code here if prompted > `, 0))).toMatchObject({ wantsCode: true, codePrompts: 2, ask: null });
  });

  it('never takes its own question for a code to type on the page, nor the typed code for one of the page', () => {
    const read = signInReader();
    const output = 'Open https://accounts.x.ai/oauth/authorize?state=1 in your browser\nEnter the code from the browser: ';
    expect(read(screen(output, 0))).toMatchObject({ wantsCode: false, codeUnread: false });
    expect(read(screen(output))).toMatchObject({ wantsCode: true, codeUnread: false, codePrompts: 1 });
    expect(read(screen(`${output}ABC123\nChecking`, 0))).toMatchObject({ wantsCode: true, code: null, codeUnread: false, codePrompts: 1 });
  });

  it('puts an address together that the program broke itself at the edge', () => {
    const parts = CLAUDE_URL.match(/.{1,100}/g)!;
    expect(readSignIn(screen(`Open this address to sign in:\n${parts.join('\n')}\n\nWaiting`)).link).toBe(CLAUDE_URL);
  });

  it.each([86, 110])('keeps the whole address when the terminal gets %i columns', (cols) => {
    const output = `Open this address to sign in:\n${CLAUDE_URL.match(/.{1,100}/g)!.join('\n')}\n\nWaiting`;
    const read = signInReader();
    expect(read(screen(output)).link).toBe(CLAUDE_URL);
    expect(read(screen(output, 1000, cols)).link).toBe(CLAUDE_URL);
    expect(read(screen('Open https://x.y/login', 1000, cols)).link).toBe('https://x.y/login');
  });

  it('finds the page of Codex, not its server on this computer', () => {
    const url = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&state=abc';
    const seen = readSignIn(screen(`$ codex login\nStarting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n${url}\n\nOn a remote or headless machine? Use \`codex login --device-auth\` instead.`));
    expect([seen.link, seen.code, seen.codeUnread]).toEqual([url, null, false]);
  });

  it.each([
    ['To authenticate, visit https://github.com/login/device and enter code 1A2B-3C4D.\nWaiting for authorization...', 'https://github.com/login/device', '1A2B-3C4D'],
    ['1. Open this link in your browser and sign in\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code (expires in 15 minutes)\n   ABCD-12345', 'https://auth.openai.com/codex/device', 'ABCD-12345'],
    ['Open https://accounts.x.ai/device?user_code=WDJB-MJHT to sign in', 'https://accounts.x.ai/device?user_code=WDJB-MJHT', 'WDJB-MJHT'],
    ['Go to https://auth.example.com/activate\nYour code: 48F2KQ', 'https://auth.example.com/activate', '48F2KQ'],
  ])('finds the page and the code in %j', (output, link, code) => {
    expect(readSignIn(screen(output))).toMatchObject({ link, code, codeUnread: false, wantsCode: false, ask: null });
  });

  it('says that a code is there which it cannot read', () => {
    expect(readSignIn(screen('Visit https://x.y/device and enter the code shown:\nblue horse 7'))).toMatchObject({ link: 'https://x.y/device', code: null, codeUnread: true });
  });

  it('knows the menus of the programs that ask in the terminal', () => {
    expect(readSignIn(screen('┌  Add credential\n│\n◆  Select provider\n│  ● OpenCode Zen (recommended)\n│  ○ Anthropic\n│  ○ OpenAI\n└')).ask?.kind).toBe('choice');
    expect(readSignIn(screen('Press Enter to open https://github.com/login/device in your browser...')).ask?.kind).toBe('key');
  });

  it('opens only https pages without a login in the address', () => {
    expect(signInAddress('https://x.y/login).')).toBe('https://x.y/login');
    expect([signInAddress('http://x.y/login'), signInAddress('https://github.com@evil.example/login'), signInAddress(`https://x.y/${'a'.repeat(5000)}`)]).toEqual([null, null, null]);
    expect(readSignIn(screen('Open http://x.y/login in your browser')).link).toBeNull();
    expect(readSignIn(screen('Read https://docs.x.y/login or https://x.y/terms before you open the browser')).link).toBeNull();
  });

  it('takes a pasted code as one word and keeps codes out of an error text', () => {
    expect(cleanCode('  abc#\r\n de\tf\u0003 ')).toBe('abc#def');
    expect(withoutLinkSecrets('failed at https://x.y/callback?code=SECRET&state=S2: denied')).toBe('failed at https://x.y/callback denied');
  });

  it('knows which ways need the terminal from the start', () => {
    expect(needsTerminal({ command: 'gemini', hint: '/auth' })).toBe(true);
    expect(needsTerminal({ command: 'opencode auth login', hint: null })).toBe(true);
    expect(needsTerminal({ command: 'grok login', hint: null })).toBe(false);
  });
});
