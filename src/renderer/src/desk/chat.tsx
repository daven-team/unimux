/** The small chat on the desktop. Its state is the cut-down one of `desk:chatState`; the conversation comes with its own track. */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DeskChatState } from '../../../shared/desk';
import '../theme/tokens.css';
import './chat.css';

function SmallChat() {
  const [state, setState] = useState<DeskChatState | null>(null);
  useEffect(() => {
    const off = window.mc.on('desk:chatState', setState);
    void window.mc.desk.chatState().then(setState);
    return off;
  }, []);
  useEffect(() => {
    if (state?.language) document.documentElement.lang = state.language;
  }, [state?.language]);
  return <main data-testid="desk-chat" aria-busy={!state} />;
}

createRoot(document.getElementById('root')!).render(<SmallChat />);
