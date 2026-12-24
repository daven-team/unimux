import { providerSignInMethods, type ProviderId } from '../../../../shared/providers';
import { useI18n } from '../../i18n';
import { startProviderSignIn } from '../../providers/signIn';
import { openSettings } from '../../settings/openSettings';
import { useStore } from '../../store';
import { Button } from '../../ui/Button';

/** The sign-in of the settings; a provider without one of ours has its settings page. */
export function SignInButton({ provider }: { provider: ProviderId }) {
  const { tr } = useI18n();
  const methods = providerSignInMethods(provider, useStore((st) => st.s.settings.customProviders));
  return methods.length > 0
    ? <Button size="sm" testId="chat-sign-in" onClick={(e) => startProviderSignIn(e.currentTarget, provider, methods)}>{tr('Zaloguj')}</Button>
    : <Button size="sm" testId="chat-sign-in" onClick={() => openSettings('providers', { provider })}>{tr('Otwórz ustawienia dostawcy')}</Button>;
}
