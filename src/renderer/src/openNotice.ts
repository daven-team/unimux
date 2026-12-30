/** What a click on a notification of the app opens. It only shows: the user decides in the window. */
import { askNewChat } from './agent/wantedNewChat';
import type { NoticeTarget } from '../../shared/noticeTarget';
import { openRoutine, openWorkflowRun } from './routines/openRuns';
import { showRunThread } from './routines/routineActions';
import { leaveSettings, openSettings } from './settings/openSettings';

export function openNotice(target: NoticeTarget): void {
  if (target.kind !== 'settings') leaveSettings();
  switch (target.kind) {
    case 'thread': void showRunThread(target.threadId); break;
    case 'routine': openRoutine(target.routineId); break;
    case 'workflow': openWorkflowRun(target); break;
    case 'newChat': askNewChat(target.agentRef, target.projectId); break;
    case 'settings':
      if (target.row === 'voice-language') openSettings('voice', { row: target.row });
      else openSettings(target.row);
      break;
  }
}
