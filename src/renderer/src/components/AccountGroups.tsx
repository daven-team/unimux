// 1.3.1: the groups of accounts on the page "Konta i limity": what each one uses now, when its accounts reset, and their editor.
import { useId, useState } from 'react';
import { groupKeys, MAX_ACCOUNT_GROUPS, MAX_GROUP_NAME, normalizeAccountGroups, ruleOf, withGroup, withoutGroup, type AccountGroup, type GroupRule } from '../../../shared/accountGroups';
import { groupCandidates } from '../../../shared/accountGroupState';
import { accountKey, resetClock } from '../../../shared/autoSwitch';
import { updateSettings } from '../../../shared/state';
import { cardState, effectivePercent, type ProviderUsage, type UsageProvider } from '../../../shared/usage';
import { accountLeft } from '../../../shared/usageRings';
import { useI18n } from '../i18n';
import { useGroupNow } from '../shell/usageActions';
import { getS, update, useStore } from '../store';
import { useUsage } from '../usage';
import { canExchange } from '../usage/accountMenu';
import { useWaitClock } from '../waitClock';
import { Badge, Button, Checkbox, Dialog, Field, IconButton, Input, Item, PanelList, Radio, SegmentedControl, Select } from '../ui';
import { MoreButton } from '../ui/MoreButton';
import { SettingRow, SettingsGroup, SettingsRowSection } from './SettingRow';
import { switchAccounts } from './UsageAutoSwitch';
import './accountGroups.css';

const PROVIDERS: readonly UsageProvider[] = ['claude', 'codex'];
const NAMES: Record<UsageProvider, string> = { claude: 'Claude', codex: 'Codex' };
const RULES: Record<GroupRule, { title: 'Jedno konto do końca limitu, potem następne' | 'Po równo'; note: 'W kolejności z listy.' | 'Zmienia konto, gdy na innym zostało wyraźnie więcej.' }> = {
  order: { title: 'Jedno konto do końca limitu, potem następne', note: 'W kolejności z listy.' },
  spread: { title: 'Po równo', note: 'Zmienia konto, gdy na innym zostało wyraźnie więcej.' },
};

const setSwitch = (change: (current: ReturnType<typeof getS>['settings']['accountSwitch']) => ReturnType<typeof getS>['settings']['accountSwitch']) =>
  update((st) => updateSettings(st, { accountSwitch: change(st.settings.accountSwitch) }));

/** When the limit with the least left is whole again (epoch s); null while nothing of it is used up or nobody knows. */
function resetOf(card: ProviderUsage, now: number): number | null {
  const ahead = card.windows.filter((w) => w.resetsAt * 1000 > now && effectivePercent(w, now) > 0);
  ahead.sort((a, b) => effectivePercent(b, now) - effectivePercent(a, now) || a.resetsAt - b.resetsAt);
  return ahead[0]?.resetsAt ?? null;
}

export function AccountGroups() {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const usage = useUsage();
  const now = useWaitClock(true);
  const takeOver = useGroupNow();
  const [edited, setEdited] = useState<AccountGroup | 'new' | null>(null);
  const own = settings.accountSwitch;
  const groups = own.groups ?? [];
  const offered = PROVIDERS.filter(canExchange);
  const isDefault = (group: AccountGroup) => own.group?.[group.provider] === group.id;
  const setDefault = (group: AccountGroup, on: boolean) => setSwitch((current) => {
    const { [group.provider]: _old, ...others } = current.group ?? {};
    const next = on ? { ...others, [group.provider]: group.id } : others;
    return { ...current, group: Object.keys(next).length ? next : undefined };
  });

  const stateOf = (card: ProviderUsage | undefined): string => {
    if (!card) return tr('Tego konta nie ma już w unimux');
    const state = cardState(card);
    if (state === 'expired') return tr('Logowanie wygasło');
    if (state === 'lapsed') return tr('Subskrypcja wygasła');
    const left = accountLeft(card, now);
    if (left === null) return '?';
    const reset = resetOf(card, now);
    return [tr('Zostało {percent}%', { percent: left }), reset !== null && tr('reset {time}', { time: resetClock(reset, language, now, tr) })].filter(Boolean).join(' · ');
  };

  const rows = (group: AccountGroup) => {
    const cards = usage.providers.filter((card) => card.provider === group.provider);
    const inUse = usage.switchGroups?.[group.provider] === group.id;
    const next = inUse ? groupCandidates(cards, group, own, now)[0] : undefined;
    return (
      <div key={group.id} className="account-group" data-testid={`account-group-${group.id}`}>
        <Item
          title={group.name}
          description={[NAMES[group.provider], tr(RULES[ruleOf(group)].title)].join(' · ')}
          meta={isDefault(group) ? <Badge>{tr('domyślna')}</Badge> : undefined}
          keepsActions
          actions={<>
            {!isDefault(group) && group.accounts.length > 0 && <Button size="sm" testId={`account-group-use-${group.id}`} aria-label={tr('Używaj grupy {group}', { group: group.name })} onClick={() => void takeOver(group, () => setDefault(group, true))}>{tr('Używaj')}</Button>}
            <MoreButton size="sm" label={`${tr('Menu grupy')}: ${group.name}`} testId={`account-group-menu-${group.id}`} items={[
              { id: 'edit', label: tr('Edytuj…'), icon: 'edit', onSelect: () => setEdited(group) },
              ...(isDefault(group) ? [{ id: 'stop', label: tr('Nie używaj domyślnie'), onSelect: () => setDefault(group, false) }] : []),
              { separator: true as const },
              { id: 'remove', label: tr('Usuń grupę'), danger: true, icon: 'trash', testId: `account-group-remove-${group.id}`, onSelect: () => setSwitch((current) => withoutGroup(current, group.id)) },
            ]} />
          </>}
        />
        <PanelList ariaLabel={tr('Konta grupy {group}', { group: group.name })}>
          {groupKeys(group).map((key) => {
            const card = cards.find((c) => accountKey(c) === key);
            const word = card?.active ? 'w użyciu' : card && card === next ? 'następne' : key === group.reserve ? 'rezerwa' : null;
            return <Item key={key} density="sub" testId={`account-group-account-${key}`} title={card?.email ?? key} value={stateOf(card)} meta={word ? <Badge>{tr(word)}</Badge> : undefined} />;
          })}
        </PanelList>
      </div>
    );
  };

  if (!offered.length) return null;
  return (
    <SettingsRowSection rowId="account-groups">
      <SettingsGroup
        title={tr('Grupy kont')}
        description={tr('Konta z grupy pracują na zmianę, zawsze jedno naraz. Dodawaj tylko własne konta: dostawcy zabraniają dzielenia się logowaniem z innymi, a ich regulaminy mogą też ograniczać używanie kilku kont.')}
      >
        {groups.filter((group) => offered.includes(group.provider)).map(rows)}
        <SettingRow rowId="account-groups-add" title={tr(groups.length ? 'Nowa grupa' : 'Nie masz jeszcze grup')}
          hint={groups.length > 0 && !own.enabled ? tr('W trakcie pracy konta zmieniają się tylko wtedy, gdy przełączanie po końcu limitu jest włączone.') : undefined}>
          <Button icon="plus" testId="account-group-add" disabled={groups.length >= MAX_ACCOUNT_GROUPS} onClick={() => setEdited('new')}>{tr('Dodaj grupę')}</Button>
        </SettingRow>
      </SettingsGroup>
      {edited && <GroupForm group={edited === 'new' ? undefined : edited} offered={offered} onClose={() => setEdited(null)} />}
    </SettingsRowSection>
  );
}

/** The dialog of a group: a new one, or `group` being edited. */
function GroupForm({ group, offered, onClose }: { group?: AccountGroup; offered: readonly UsageProvider[]; onClose: () => void }) {
  const { tr } = useI18n();
  const formId = useId();
  const { providers: cards } = useUsage();
  const [name, setName] = useState(group?.name ?? '');
  const [provider, setProvider] = useState<UsageProvider>(group?.provider ?? offered[0]);
  const [rule, setRule] = useState<GroupRule>(group ? ruleOf(group) : 'order');
  const [accounts, setAccounts] = useState<string[]>(group?.accounts ?? []);
  const [reserve, setReserve] = useState(group?.reserve ?? '');
  const [sent, setSent] = useState(false);
  const known = switchAccounts(cards, provider);
  const labelOf = (key: string) => known.find((account) => account.key === key)?.label ?? key;
  /** The chosen ones in their order, then the rest; a saved one that is gone stays until it is taken out. */
  const listed = [...accounts, ...known.map(({ key }) => key).filter((key) => !accounts.includes(key))];
  const free = [...new Set([...known.map(({ key }) => key), ...(reserve ? [reserve] : [])])].filter((key) => !accounts.includes(key));

  const move = (key: string, by: -1 | 1) => setAccounts((now) => {
    const from = now.indexOf(key);
    const next = [...now];
    next.splice(from, 1);
    next.splice(from + by, 0, key);
    return next;
  });
  const save = () => {
    setSent(true);
    const id = group?.id ?? `g-${crypto.randomUUID().slice(0, 8)}`;
    const [item] = normalizeAccountGroups([{ id, provider, name, accounts, rule: rule === 'spread' ? 'spread' : undefined, reserve: accounts.includes(reserve) ? undefined : reserve }]) ?? [];
    if (!item?.accounts.length) return;
    setSwitch((current) => withGroup(current, item));
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title={tr(group ? 'Edytuj grupę kont' : 'Nowa grupa kont')} testId="dialog-account-group"
      footer={<>
        <Button onClick={onClose}>{tr('Anuluj')}</Button>
        <Button variant="primary" type="submit" form={formId} testId="account-group-save">{tr(group ? 'Zapisz' : 'Dodaj')}</Button>
      </>}>
      <form id={formId} className="account-group-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={tr('Nazwa')} error={sent && !name.trim() ? tr('Podaj nazwę') : null}>
          <Input value={name} maxLength={MAX_GROUP_NAME} testId="account-group-name" onChange={setName} />
        </Field>
        {!group && offered.length > 1 && (
          <SegmentedControl value={provider} ariaLabel={tr('Dostawca')} options={offered.map((value) => ({ value, label: NAMES[value] }))}
            onChange={(next) => { setProvider(next); setAccounts([]); setReserve(''); }} />
        )}
        <fieldset className="account-group-form__part">
          <legend>{tr('Konta w kolejności')}</legend>
          {listed.length === 0 && <p className="settings-note">{tr('Najpierw dodaj konto {provider}.', { provider: NAMES[provider] })}</p>}
          {listed.map((key) => {
            const at = accounts.indexOf(key);
            return (
              <div key={key} className="account-group-form__account">
                <Checkbox checked={at >= 0} label={labelOf(key)} testId={`account-group-pick-${key}`} onChange={(on) => setAccounts((now) => (on ? [...now, key] : now.filter((k) => k !== key)))} />
                {at >= 0 && accounts.length > 1 && <span className="account-group-form__order">
                  <IconButton icon="arrow-up" size="sm" label={tr('Przesuń wyżej: {name}', { name: labelOf(key) })} testId={`account-group-up-${key}`} disabled={at === 0} onClick={() => move(key, -1)} />
                  <IconButton icon="arrow-down" size="sm" label={tr('Przesuń niżej: {name}', { name: labelOf(key) })} testId={`account-group-down-${key}`} disabled={at === accounts.length - 1} onClick={() => move(key, 1)} />
                </span>}
              </div>
            );
          })}
          {sent && !accounts.length && <p className="account-group-form__error" role="alert">{tr('Wybierz co najmniej jedno konto')}</p>}
        </fieldset>
        <fieldset className="account-group-form__part">
          <legend>{tr('Kiedy zmieniać konto')}</legend>
          {(['order', 'spread'] as const).map((value) => <Radio key={value} name={`${formId}-rule`} checked={rule === value} label={tr(RULES[value].title)} description={tr(RULES[value].note)} testId={`account-group-rule-${value}`} onChange={() => setRule(value)} />)}
        </fieldset>
        <Field label={tr('Konto rezerwowe')} hint={tr('Pracuje tylko wtedy, gdy na pozostałych kontach z grupy skończył się limit.')}>
          <Select value={free.includes(reserve) ? reserve : ''} testId="account-group-reserve" onChange={(e) => setReserve(e.target.value)}>
            <option value="">{tr('Brak')}</option>
            {free.map((key) => <option key={key} value={key}>{labelOf(key)}</option>)}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}
