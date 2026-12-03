import { describe, expect, it } from 'vitest';
import { BUILTIN_ROLES, PRIVILEGE_ACTIONS } from './data';
import { requiredRole } from './required-role';

const EXPECTED: ReadonlyArray<readonly [string, string, string]> = [
  ['serverStatus', 'serverStatus', 'clusterMonitor'],
  ['replSetGetStatus', 'replSetGetStatus', 'clusterMonitor'],
  ['replSetGetConfig', 'replSetGetConfig', 'clusterMonitor'],
  ['getLog', 'getLog', 'clusterMonitor'],
  ['hostInfo', 'hostInfo', 'clusterMonitor'],
  ['getCmdLineOpts', 'getCmdLineOpts', 'clusterMonitor'],
  ['getParameter', 'getParameter', 'clusterMonitor'],
  ['top', 'top', 'clusterMonitor'],
  ['listShards', 'listShards', 'clusterMonitor'],
  ['listDatabases', 'listDatabases', 'clusterMonitor'],
  ['$listSessions', 'listSessions', 'clusterMonitor'],
  ['$currentOp', 'inprog', 'clusterMonitor'],
  ['$collStats', 'collStats', 'read'],
  ['collStats', 'collStats', 'read'],
  ['dbStats', 'dbStats', 'read'],
  ['$indexStats', 'indexStats', 'clusterMonitor'],
  ['profile', 'enableProfiler', 'dbAdmin'],
  ['usersInfo', 'viewUser', 'userAdmin'],
  ['rolesInfo', 'viewRole', 'userAdmin'],
  ['killOp', 'killop', 'hostManager'],
  ['setParameter', 'setParameter', 'hostManager'],
  ['replSetStepDown', 'replSetStateChange', 'clusterManager'],
  ['replSetReconfig', 'replSetConfigure', 'clusterManager'],
];

describe('requiredRole', () => {
  it.each(EXPECTED)('%s needs the %s action from the %s role', (command, action, role) => {
    expect(requiredRole(command)).toEqual({ action, role });
  });

  it.each(EXPECTED)('%s names an action and a role that the catalog knows', (command) => {
    const actions: readonly string[] = Object.values(PRIVILEGE_ACTIONS).flatMap((names) => names);
    const roles: readonly string[] = Object.values(BUILTIN_ROLES).flatMap((names) => names);
    const found = requiredRole(command);
    expect(actions).toContain(found?.action);
    expect(roles).toContain(found?.role);
  });

  it('returns undefined for an unknown command', () => {
    expect(requiredRole('find')).toBeUndefined();
    expect(requiredRole('')).toBeUndefined();
  });

  it('returns undefined for an inherited object property', () => {
    expect(requiredRole('constructor')).toBeUndefined();
    expect(requiredRole('toString')).toBeUndefined();
  });
});
