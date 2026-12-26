import { useI18n } from '../../i18n';
import { useAccountActions } from '../../shell/usageActions';
import { Problem } from '../../ui/Problem';
import type { LimitSwitchProps } from '../chatHost';

/** With the question of the account switcher behind its second button. */
export function LimitSwitch({ to, children, ...props }: LimitSwitchProps) {
  const { tr } = useI18n();
  const { makeMain, swapping } = useAccountActions();
  return <Problem {...props} second={{ label: tr('Przełącz konto'), loading: swapping !== null, testId: 'chat-limit-switch', onClick: () => void makeMain(to) }}>{children}</Problem>;
}
