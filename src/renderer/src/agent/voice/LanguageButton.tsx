/** The language the user speaks in two letters, where they speak: that is where one notices that it is the wrong one. */
import { tr, useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { openMenuAt } from '../../ui/ContextMenu';
import { cx } from '../../ui/cx';
import type { Size } from '../../ui/types';
import { chatHost } from '../chatHost';
import { languageItems, nameOfSpeech, useSpokenLanguage } from './language';
import './voiceApp.css';

/** The small chat writes no settings: the row of it opens in the main window. */
const open = (at: HTMLElement): void => {
  if (chatHost().isSmall) void window.mc.desk.openAttention({ kind: 'settings', row: 'voice-language' });
  else openMenuAt(at, languageItems(), { label: tr('Język mowy') });
};

export function LanguageButton({ size = 'md', className }: { size?: Size; className?: string }) {
  const { tr } = useI18n();
  const language = useSpokenLanguage();
  const label = tr('Język mowy: {name}', { name: nameOfSpeech(language) });
  return (
    <Button
      variant="ghost" size={size} className={cx('voice-language', className)} aria-label={label} title={label} aria-haspopup={chatHost().isSmall ? undefined : 'menu'}
      testId="voice-language" onClick={(e) => open(e.currentTarget)}
    >
      {language === 'auto' ? tr('Auto') : language.toUpperCase()}
    </Button>
  );
}
