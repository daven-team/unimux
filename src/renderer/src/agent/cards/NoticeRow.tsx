import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Callout } from '../../ui/Callout';
import { signInNotice } from '../nextStep';
import { useThread } from '../threadIndex';
import type { Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { SignInButton } from './SignInButton';
import { useRowThread } from './threadContext';

export function NoticeRow({ entry: { id, level, key, params } }: { entry: Extract<Entry, { kind: 'notice' }> }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const provider = useThread(threadId)?.provider;
  const asksSignIn = useThreadValue(threadId, (m) => signInNotice(m) === id);
  // The service sends keys of the message tables; one it does not know yet shows as it is.
  const text = tr(key as MessageKey, params);
  if (level === 'info') return <div className="chat-notice-line">{text}</div>;
  return <Callout tone={level === 'error' ? 'danger' : 'warning'} actions={asksSignIn && provider ? <SignInButton provider={provider} /> : undefined}>{text}</Callout>;
}
