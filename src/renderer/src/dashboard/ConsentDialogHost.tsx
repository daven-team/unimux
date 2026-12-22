// Shows the oldest question about a script over whatever the main window shows. The dialog loads with the first question.
import { lazy, Suspense } from 'react';
import { answerConsent, useConsentQueue } from './consentQueue';

const ConsentDialog = lazy(() => import('./ConsentDialog').then((m) => ({ default: m.ConsentDialog })));

export function ConsentDialogHost() {
  const queue = useConsentQueue();
  const request = queue[0];
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <ConsentDialog request={request} waiting={queue.length - 1} onAnswer={(allow) => answerConsent(request.id, allow)} />
    </Suspense>
  );
}
