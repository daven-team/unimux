/** One node of the canvas: its name above, its card with what it does and the one thing to do with it, or with its form while it is open. */
import { memo, type ReactNode } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import type { Step } from '../../../../shared/workflows';
import { AgentAvatar, type AvatarAgent } from '../../agent/AgentAvatar';
import { useI18n } from '../../i18n';
import { Button, Icon, IconButton } from '../../ui';
import { cx } from '../../ui/cx';
import type { IconName } from '../../ui/types';
import { RunState } from '../RunState';
import { stepLook } from '../runText';
import { scriptText, STEP_KINDS } from '../workflowForm';
import type { StepState } from './runOnFlow';

/** What stands in a card while it is closed. */
export interface NodeText {
  /** Who does it, or when it starts. */
  who?: string;
  agent?: AvatarAgent;
  /** What it does; `isHint`: nothing is written yet, so it says what to write. */
  text: string;
  isHint?: boolean;
  isMono?: boolean;
}

const EMPTY: Readonly<Record<Step['kind'], MessageKey>> = {
  prompt: 'Napisz, co ma zrobić.', condition: 'Podaj warunek.', branch: 'Podaj warunek.', approval: 'Napisz, o co zapytać.', notify: 'Napisz treść powiadomienia.', script: 'Podaj program.',
};

/** What a step does, in its card and in the list. */
export function textOfStep(step: Step, tr: ReturnType<typeof useI18n>['tr']): NodeText {
  const text = (step.kind === 'prompt' ? step.template : step.kind === 'script' ? scriptText(step.script).replaceAll('\n', ' ') : 'expr' in step ? step.expr : step.text).trim();
  return text ? { text, isMono: 'expr' in step || step.kind === 'script' } : { text: tr(EMPTY[step.kind]), isHint: true };
}

export interface NodeAction { label: string; icon: IconName; testId: string; isPrimary?: boolean; isBusy?: boolean; isOff?: boolean; onClick: () => void }

export interface FlowNodeProps {
  id: string;
  /** Of the closed card; an open one is as high as its form. */
  height: number;
  name: string;
  icon: IconName;
  content: NodeText;
  state?: StepState;
  /** The first line of why it failed. */
  failure?: string | null;
  action?: NodeAction | null;
  isCurrent: boolean;
  onOpen: (id: string) => void;
  onClose: () => void;
  /** The form; the node is open while it has one. */
  children?: ReactNode;
}

const STATE_WORDS = new Set(['running', 'completed', 'failed', 'rejected', 'cancelled']);

export function FlowNode({ id, height, name, icon, content, state, failure, action, isCurrent, onOpen, onClose, children }: FlowNodeProps) {
  const { tr } = useI18n();
  const isOpen = children != null && children !== false;
  const isTrigger = id === 'trigger';
  return (
    <div
      className="flow-node"
      role="group"
      aria-label={name}
      data-flow-node={id}
      data-testid={`flow-node-${id}`}
      data-status={state?.isAsking ? 'asking' : state?.status}
      data-open={isOpen || undefined}
      data-start={isTrigger || undefined}
    >
      <div className="flow-node__label">
        <Icon name={icon} size={14} />
        <span className="flow-node__name">{name}</span>
        {state && (state.isAsking ? <RunState look={{ state: 'permission' }} status="asking" /> : STATE_WORDS.has(state.status) && <RunState look={stepLook(state.status)} status={state.status} />)}
      </div>
      <div className="ui-card flow-node__card" style={isOpen ? undefined : { height }}>
        {isOpen ? (
          <div className="flow-node__form" data-testid={`flow-form-${id}`}>
            <IconButton icon="collapse" size="sm" label={tr('Zwiń')} className="flow-node__fold" testId={`flow-close-${id}`} onClick={onClose} />
            {children}
          </div>
        ) : (
          <>
            <button
              type="button"
              className="flow-node__main"
              tabIndex={isCurrent ? 0 : -1}
              aria-expanded={false}
              aria-keyshortcuts={isTrigger ? undefined : 'Alt+ArrowLeft Alt+ArrowRight Delete'}
              data-testid={`flow-open-${id}`}
              onClick={() => onOpen(id)}
            >
              {content.who && <span className="flow-node__who">{content.agent && <AgentAvatar agent={content.agent} />}<span>{content.who}</span></span>}
              <span className={cx('flow-node__text', content.isHint && 'is-hint', content.isMono && 'is-mono')}>{content.text}</span>
              {failure && <span className="flow-node__failure">{failure}</span>}
            </button>
            {action && (
              <Button
                variant={action.isPrimary ? 'primary' : 'secondary'}
                size={action.isPrimary ? 'lg' : 'md'}
                iconRight={action.icon}
                tabIndex={isCurrent ? 0 : -1}
                loading={action.isBusy}
                disabled={action.isOff}
                testId={action.testId}
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const sameContent = (a: NodeText, b: NodeText): boolean => a.who === b.who && a.text === b.text && a.isHint === b.isHint && a.agent?.face === b.agent?.face && a.agent?.color === b.agent?.color;
const sameAction = (a: NodeAction | null | undefined, b: NodeAction | null | undefined): boolean =>
  a === b || (!!a && !!b && a.label === b.label && a.testId === b.testId && a.isBusy === b.isBusy && a.isOff === b.isOff && a.isPrimary === b.isPrimary);

/** Drawn again only when something on it changed: a letter in one form leaves the other ninety-nine alone. Its handlers read what they need when they run. */
export const FlowNodeMemo = memo(FlowNode, (a, b) => (
  a.id === b.id && a.height === b.height && a.name === b.name && a.icon === b.icon && a.isCurrent === b.isCurrent && a.failure === b.failure
  && a.state?.status === b.state?.status && a.state?.isAsking === b.state?.isAsking && a.children == null && b.children == null
  && sameContent(a.content, b.content) && sameAction(a.action, b.action)
));

/** The name of a step on its node and in the list. */
export const nameOfStep = (step: Step, tr: ReturnType<typeof useI18n>['tr']): string => step.title.trim() || tr(STEP_KINDS[step.kind].label);
