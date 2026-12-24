/** What a click on a notification of the app opens. It only shows: the user decides in the window. */
import type { NoticeTarget } from '../../shared/noticeTarget';
import { openRoutine, openWorkflowRun } from './routines/openRuns';
import { showRunThread } from './routines/routineActions';

export function openNotice(target: NoticeTarget): void {
  switch (target.kind) {
    case 'thread': void showRunThread(target.threadId); break;
    case 'routine': openRoutine(target.routineId); break;
    case 'workflow': openWorkflowRun(target); break;
  }
}
