/** Gives the last answer of a thread to the main chat of its agent, which goes on from it. */
import { tr } from '../i18n';
import { toast } from '../store';
import { failureOf, failureText, type ChatFailure } from './chatErrors';
import { chatHost } from './chatHost';

/** It may start the agent, so a folder nobody trusts yet is asked about first. Whether it went. */
export async function passOn(threadId: string): Promise<boolean> {
  let failure: ChatFailure;
  try {
    const result = await chatHost().withFolderTrust(() => window.mc.chat.passOn(threadId));
    if (result.ok) {
      chatHost().openThread(result.threadId);
      return true;
    }
    failure = result;
  } catch (error) {
    failure = failureOf(error);
  }
  toast(tr(failureText(failure)), 'error');
  return false;
}
