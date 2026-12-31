/** The pinned messages of a chat, behind a button in its head; none while nothing is pinned. */
import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { IconButton } from '../../ui/IconButton';
import { Item } from '../../ui/Item';
import { PanelList } from '../../ui/Panel';
import { Popover } from '../../ui/Popover';
import { stampText } from '../chatText';
import { useDay } from '../ledgerCosts';
import { useThread } from '../threadIndex';
import { useAgent } from '../useAgent';
import { changeMark, pinsOf, useThreadMarks } from './marks';
import { revealItem } from './reveal';
import './message.css';

export function PinsButton({ threadId }: { threadId: string }) {
  const { tr, language } = useI18n();
  const pins = pinsOf(useThreadMarks(threadId));
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const thread = useThread(threadId);
  const agent = useAgent(thread?.agentRef ?? '', thread?.provider);
  const today = useDay();
  // The popover leaves the focus where it is, and the list is for the keyboard too.
  useLayoutEffect(() => { if (isOpen) list.current?.querySelector<HTMLElement>('.chat-pins__row')?.focus(); }, [isOpen]);
  if (pins.length === 0) return null;
  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  const unpin = (at: number, itemId: string): void => {
    void changeMark(threadId, itemId, { pinned: false });
    // The row goes, and the focus with it.
    if (pins.length === 1) return setOpen(false);
    list.current?.querySelectorAll<HTMLElement>('.chat-pins__row')[at === 0 ? 1 : at - 1]?.focus();
  };
  return (
    <>
      <Button
        ref={button} variant="ghost" size="sm" icon="pin" testId="chat-pins" aria-haspopup="dialog" aria-expanded={isOpen}
        aria-label={tr('Przypięte wiadomości: {count}', { count: pins.length })} title={tr('Przypięte wiadomości: {count}', { count: pins.length })}
        onClick={() => setOpen(!isOpen)}
      >
        {pins.length}
      </Button>
      <Popover open={isOpen} anchor={button.current} placement="bottom-end" onClose={close} ariaLabel={tr('Przypięte wiadomości: {count}', { count: pins.length })} testId="chat-pins-list" className="chat-pins">
        <PanelList ref={list} ariaLabel={tr('Przypięte wiadomości: {count}', { count: pins.length })} flows>
          {pins.map(([itemId, { said }], at) => (
            <Item
              key={itemId} density="two" className="chat-pins__row" testId={`chat-pin-${itemId}`}
              title={said?.text || tr('Wiadomość bez tekstu')}
              description={[said?.from === 'user' ? tr('Ty') : agent.name, said && stampText(said.at, today, language)].filter(Boolean).join(' · ')}
              actions={<IconButton icon="unpin" size="sm" label={tr('Odepnij')} testId={`chat-unpin-${itemId}`} onClick={() => unpin(at, itemId)} />}
              onClick={() => { setOpen(false); void revealItem(threadId, itemId); }}
            />
          ))}
        </PanelList>
      </Popover>
    </>
  );
}
