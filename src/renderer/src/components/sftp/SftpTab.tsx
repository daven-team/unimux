// The SFTP tab of the strip: at its end, out of the stored order, because it lives only in this run of the app.
import { SFTP_TAB } from '../../../../shared/workspaceOrder';
import { useI18n } from '../../i18n';
import { closeSftp, openSftp, useSftpTitle } from '../../sftp';
import { Icon, IconButton } from '../../ui';
import { cx } from '../../ui/cx';

export function SftpTab({ isActive, order }: { isActive: boolean; order: number }) {
  const { tr } = useI18n();
  const title = useSftpTitle();
  return (
    <div data-workspace-id={SFTP_TAB} data-testid="workspace-tab-sftp" data-kind="sftp" aria-selected={isActive} title={title} style={{ order }}
      className={cx('workspace-tab ui-window-tabs__tab', isActive && 'is-active is-selected')} onClick={() => openSftp()} onAuxClick={(e) => { if (e.button === 1) void closeSftp(); }}>
      <span data-testid="tab-type-icon" className="tab-type-icon"><Icon name="server" size={14} /></span><span data-testid="tab-label" className="workspace-tab-label">{title}</span>
      <IconButton icon="close" size="xs" testId="tab-close" className="workspace-tab-close" label={tr('Zamknij')} onClick={(e) => { e.stopPropagation(); void closeSftp(); }} />
    </div>
  );
}
