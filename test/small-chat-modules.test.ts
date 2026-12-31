import { describe, expect, it } from 'vitest';
import { reachableFrom, wayTo } from './helpers/modules';

const page = reachableFrom('src/renderer/src/desk/chat.tsx');
const SRC = 'src/renderer/src/';

describe('what the small chat loads', () => {
  it('loads no terminals, no files, no settings and nothing of the app around the chat', () => {
    const forbidden = [
      /^src\/renderer\/src\/(App|main|actions|files|detach|sftpStore|terminalLinks|openNotice)\.tsx?$/,
      /^src\/renderer\/src\/(terminals|settings|sidebar|db|redis|ssh|sftp|git\/(?!.*(diff|Diff)))\//,
      /^src\/renderer\/src\/agent\/(agentUi|mainHost|ChatView|ChatHeader|firstSend|folderTrust|chatAlertHook|chatBoot|AgentMain|AgentList|MediaViewer|fromDesk|projectFacts|aside\/.*|message\/.*|trace\/.*|voice\/(readAloud|talk|player|answerFeed|VoiceBar|VoiceBarHost))\.tsx?$/,
      /^src\/renderer\/src\/(models\/ModelPicker|shell\/appModeActions|catalog\/agentEditorHost)\.tsx?$/,
    ];
    const found = [...page.modules.keys()].filter((path) => forbidden.some((one) => one.test(path)));
    expect(found.map((path) => wayTo(page, path))).toEqual([]);
    expect([...page.packages].filter((name) => /xterm|@codemirror\/(view|state|commands|autocomplete)/.test(name))).toEqual([]);
  });

  it('stays as small as it is: whoever adds to it says so here', () => {
    const own = [...page.modules.keys()].filter((path) => path.startsWith(SRC) && /\.tsx?$/.test(path));
    expect(own.length).toBeGreaterThan(100);
    expect(own.length).toBeLessThanOrEqual(LIMIT);
  });
});

/** Modules of the renderer; the main window has more than a thousand. The last ones are the way out of the start screen, which the card of a crash needs, the six new parts of `ui/index.ts` (code, group names, suggestions, radios, sliders, colours) and the living face (LiveFace.tsx, faceLife.ts), whose engine the pages of the desktop are built without. Of the round of the voice: the menu of the plus and what its rows call, the ring of the context, dictation, sending and inserting taken out of Composer.tsx, room for the microphone and the picture of the screen; and since 1.3.1 the words while they are said and the level that is drawn without React, and the rule for the id of an account group (1.3.1). The last one is the field of the quick question (QuickAsk.tsx). Three more keep a long text from holding up the window (longWords, Words, LongText). Two are the agents that work for the chat, above the message field (HelperStrip), and the agents of a team in a question (TeamAgents). */
const LIMIT = 265;
