/** The key that sends in every field of a chat (`settings.agentMode.sendKey`), and its name. */
import { agentModeSettingsOf, type AgentModeSettings } from '../../../shared/chat';
import { displayCombo, parseDefault } from '../../../shared/shortcuts';
import { useStore } from '../store';

export type SendKey = AgentModeSettings['sendKey'];

export const useSendKey = (): SendKey => useStore((st) => agentModeSettingsOf(st.s.settings).sendKey);

/** A key as this computer writes it: `Mod+Enter` is Ctrl+Enter, on a Mac with its own sign. */
export const modText = (keys: string): string => displayCombo(parseDefault(keys, window.mc.platform)!, window.mc.platform);

export const sendKeyText = (key: SendKey): string => modText(key === 'modEnter' ? 'Mod+Enter' : 'Enter');

/** Whether this Enter sends; else it starts a new line. */
export const isSending = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, key: SendKey): boolean =>
  (key === 'modEnter' ? (window.mc.platform === 'darwin' ? e.metaKey : e.ctrlKey) : !e.shiftKey);
