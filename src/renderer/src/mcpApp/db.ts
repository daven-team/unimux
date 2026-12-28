// 1.2.8 MCP app tools, group `databases`, the main window's part (Task 8): `open` (a DB tab of the connection, like the Databases
// panel opens it, shown). Connections, test and query run in the core.
import { dbDefaultDatabase, isSqlKind } from '../../../shared/db';
import { openSqlTab } from '../db/tabs';
import { activateFile, useFileStore } from '../files';
import { openRedisTab } from '../redis/redisClient';
import { getS } from '../store';
import { leaveMainViews } from '../shell/railView';
import { leaveSettings } from '../settings/openSettings';
import type { GroupHandlers } from './types';

export const dbActions: GroupHandlers = {
  /**
   * A SQL editor of a SQL connection (Postgres, MySQL, SQLite) or the key browser of a Redis one, as the panel's menu opens
   * them. A SQL editor or key browser of the connection that is already open is shown instead of one more "SQL n" tab.
   */
  open: async (args) => {
    const id = typeof args.connectionId === 'string' ? args.connectionId : '';
    const c = getS().dbConnections?.find((x) => x.id === id);
    if (!c) throw new Error('Database connection not found. Use databases list for the IDs.');
    const existing = useFileStore.getState().documents.find((d) =>
      (d.db?.kind === 'sql' && d.db.connectionId === id) || (d.redis?.connectionId === id && d.redis.view === 'keys'));
    if (existing) {
      leaveSettings();
      leaveMainViews();
      activateFile(existing.id);
      return { opened: true, connectionId: id, name: c.name, tabId: existing.id, reused: true };
    }
    if (isSqlKind(c.kind)) {
      const tabId = openSqlTab(c.id, dbDefaultDatabase(c));
      return { opened: true, connectionId: id, name: c.name, tabId };
    }
    const tabId = openRedisTab(c.id, 'keys');
    if (!tabId) throw new Error('The connection could not be opened.');
    return { opened: true, connectionId: id, name: c.name, tabId };
  },
};
