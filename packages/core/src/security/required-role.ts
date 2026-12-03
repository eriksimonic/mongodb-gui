import type { BUILTIN_ROLES, PRIVILEGE_ACTIONS } from './data';

export type PrivilegeActionName =
  (typeof PRIVILEGE_ACTIONS)[keyof typeof PRIVILEGE_ACTIONS][number];
export type BuiltinRoleName = (typeof BUILTIN_ROLES)[keyof typeof BUILTIN_ROLES][number];

export interface RequiredRole {
  action: PrivilegeActionName;
  role: BuiltinRoleName;
}

// The lowest built-in role that grants the privilege action a command needs, from the MongoDB
// built-in roles reference. A command with no single clear role is left out.
const REQUIRED_ROLES = {
  serverStatus: { action: 'serverStatus', role: 'clusterMonitor' },
  replSetGetStatus: { action: 'replSetGetStatus', role: 'clusterMonitor' },
  replSetGetConfig: { action: 'replSetGetConfig', role: 'clusterMonitor' },
  getLog: { action: 'getLog', role: 'clusterMonitor' },
  hostInfo: { action: 'hostInfo', role: 'clusterMonitor' },
  getCmdLineOpts: { action: 'getCmdLineOpts', role: 'clusterMonitor' },
  getParameter: { action: 'getParameter', role: 'clusterMonitor' },
  top: { action: 'top', role: 'clusterMonitor' },
  listShards: { action: 'listShards', role: 'clusterMonitor' },
  listDatabases: { action: 'listDatabases', role: 'clusterMonitor' },
  $listSessions: { action: 'listSessions', role: 'clusterMonitor' },
  $currentOp: { action: 'inprog', role: 'clusterMonitor' },
  $collStats: { action: 'collStats', role: 'read' },
  collStats: { action: 'collStats', role: 'read' },
  dbStats: { action: 'dbStats', role: 'read' },
  $indexStats: { action: 'indexStats', role: 'clusterMonitor' },
  profile: { action: 'enableProfiler', role: 'dbAdmin' },
  usersInfo: { action: 'viewUser', role: 'userAdmin' },
  rolesInfo: { action: 'viewRole', role: 'userAdmin' },
  killOp: { action: 'killop', role: 'hostManager' },
  setParameter: { action: 'setParameter', role: 'hostManager' },
  replSetStepDown: { action: 'replSetStateChange', role: 'clusterManager' },
  replSetReconfig: { action: 'replSetConfigure', role: 'clusterManager' },
} as const satisfies Record<string, RequiredRole>;

export function requiredRole(command: string): RequiredRole | undefined {
  return Object.hasOwn(REQUIRED_ROLES, command)
    ? REQUIRED_ROLES[command as keyof typeof REQUIRED_ROLES]
    : undefined;
}
