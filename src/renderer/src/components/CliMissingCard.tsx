import { useState } from 'react';
import { providerProgram, type ProviderId } from '../../../shared/providers';
import { offerInstall, recheckCli, showCliInstructions, startCellAnyway } from '../actions';
import { useI18n } from '../i18n';
import { getUi, toast, useStore } from '../store';
import { Button } from '../ui/Button';

/**
 * Shown instead of the terminal in a cell whose agent CLI is not installed. It degrades with the cell size
 * (container queries in terminalCell.css): explanation first, then the secondary buttons, finally just the title.
 * The user's own command (a custom provider) has no installer and no instructions: the card only offers the rest.
 */
export function CliMissingCard({ cli, cellId, onChangeProfile }: { cli: ProviderId; cellId: string; onChangeProfile: (anchor: HTMLElement) => void }) {
  const { tr } = useI18n();
  const [checking, setChecking] = useState(false);
  const settings = useStore((st) => st.s.settings);
  const { name, command, vendor } = providerProgram(cli, settings);
  const title = tr('{name} nie jest zainstalowany', { name });

  const recheck = async () => {
    setChecking(true);
    await recheckCli(cli);
    setChecking(false);
    if (getUi().cliStatus[cli]?.state === 'missing') toast(tr('Nadal nie znaleziono: {name}', { name }));
  };

  return (
    <div data-testid="cli-missing" className="cli-missing" role="group" aria-label={title} data-cli={cli} title={tr('Jeśli {name} działa w Twoim terminalu (np. jako alias albo z PATH z profilu powłoki), uruchom komórkę mimo to.', { name })}>
      <div className="cli-missing-inner">
        <div className="cli-missing-title" title={title}>{title}</div>
        <div className="cli-missing-text">{tr('Nie znaleziono polecenia „{command}”. Zainstaluj {name} albo użyj innego profilu.', { command, name })}</div>
        <div className="cli-missing-actions">
          {vendor && <>
            <Button variant="primary" size="sm" className="cli-btn-install" onClick={() => offerInstall(cli)}>{tr('Zainstaluj')}</Button>
            <Button size="sm" className="cli-btn-docs" onClick={() => showCliInstructions(cli)}>{tr('Pokaż instrukcję')}</Button>
          </>}
          <Button size="sm" className="cli-btn-profile" onClick={(e) => onChangeProfile(e.currentTarget)}>{tr('Zmień profil')}</Button>
          <Button size="sm" className="cli-btn-force" onClick={() => startCellAnyway(cellId)}>{tr('Uruchom mimo to')}</Button>
          <Button size="sm" className="cli-btn-check" disabled={checking} onClick={() => void recheck()}>{checking ? tr('Sprawdzam…') : tr('Sprawdź ponownie')}</Button>
        </div>
      </div>
    </div>
  );
}
