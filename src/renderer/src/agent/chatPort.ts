/**
 * The renderer's end of the `chat` port. It arrives as a window message once per page load, long before the lazy chat chunks
 * run, so this module sits in the main bundle and only keeps it (it must not import anything of the chat).
 */
let capture: (port: MessagePort) => void;
const captured = new Promise<MessagePort>((resolve) => { capture = resolve; });

if (typeof window !== 'undefined') {
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data === 'mc:chat-port' && e.ports[0]) capture(e.ports[0]);
  });
}

/** The port, not started: its messages wait in its queue until the taker sets `onmessage`. */
export function takeChatPort(): Promise<MessagePort> {
  return captured;
}
