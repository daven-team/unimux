import { providerProgram, type ProviderId } from '../../../shared/providers';
import { offerInstall, recheckCli, showCliInstructions, startCellAnyway } from '../actions';
import { useI18n } from '../i18n';
import { getUi, toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { MoreButton } from '../ui/MoreButton';
import { CellCard } from './CellCard';

export interface CliMissingCardProps {
  cli: ProviderId;
  cellId: string;
  /** Opens the agents that could take the cell over. */
  onChangeAgent(anchor: HTMLElement): void;
}

/**
 * Shown instead of the terminal in a cell whose agent CLI is not installed. The user's own command (a custom provider) has no
 * installer and no instructions: the card only offers the rest.
 */
export function CliMissingCard({ cli, cellId, onChangeAgent }: CliMissingCardProps) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { name, vendor } = providerProgram(cli, settings);
  const title = tr('{name} nie jest zainstalowany', { name });

  const recheck = async () => {
    await recheckCli(cli);
    if (getUi().cliStatus[cli]?.state === 'missing') toast(tr('Nadal nie znaleziono: {name}', { name }));
  };

  return (
    <CellCard testId="cli-missing" role="group" aria-label={title} data-cli={cli} title={title} actions={<>
      {vendor && <Button variant="primary" size="sm" testId="cli-missing-install" onClick={() => offerInstall(cli)}>{tr('Zainstaluj')}</Button>}
      <Button size="sm" testId="cli-missing-agent" aria-haspopup="menu" onClick={(e) => onChangeAgent(e.currentTarget)}>{tr('Inny agent')}</Button>
      <MoreButton size="sm" testId="cli-missing-more" items={[
        ...(vendor ? [{ id: 'docs', label: tr('Pokaż instrukcję'), testId: 'cli-missing-docs', onSelect: () => showCliInstructions(cli) }] : []),
        { id: 'force', label: tr('Uruchom mimo to'), testId: 'cli-missing-force', onSelect: () => startCellAnyway(cellId) },
        { id: 'check', label: tr('Sprawdź ponownie'), testId: 'cli-missing-check', onSelect: () => void recheck() },
      ]} />
    </>} />
  );
}
