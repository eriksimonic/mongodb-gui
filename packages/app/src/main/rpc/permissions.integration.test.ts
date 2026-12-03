import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AppError,
  ConnectionStatus,
  IndexInfo,
  ReplicaSetStatus,
  RpcEvent,
  RpcResult,
  StorageDatabases,
} from '@mongo-gui/core';
import { MIN_MONITOR_INTERVAL_MS } from '@mongo-gui/core';
import { readBackupServerInfo } from '@mongo-gui/mongo-adapter';
import { createRouter, type Router } from './router';
import { createAppServices, type AppServices } from './app-services';
// The Testcontainers harnesses live with the adapter tests. They are not exported from the
// adapter package, so this test reads them from the workspace source.
import {
  startAuthReplicaSet,
  type AuthReplicaSet,
} from '../../../../mongo-adapter/src/test/auth-replica-set';
import {
  CONTAINER_STARTUP_TIMEOUT_MS,
  SEED_DB,
} from '../../../../mongo-adapter/src/test/mongo-container';

// The floating mongo:8.0 tag refuses to start on Linux kernels 6.19 and newer (SERVER-121912).
const IMAGES = ['mongo:4.4', 'mongo:8.0.17'] as const;
const USERS = ['reader', 'writer', 'statusOnly'] as const;
type UserName = (typeof USERS)[number];

const SUITE_TIMEOUT_MS = CONTAINER_STARTUP_TIMEOUT_MS + 180_000;
const CALL_TIMEOUT_MS = 60_000;
const SAMPLE_WAIT_MS = 20_000;
const ERROR_WAIT_MS = 20_000;
const FAST_KDF = { N: 2 ** 10, r: 8, p: 1 };
const INTERVAL_MS = MIN_MONITOR_INTERVAL_MS;
const QUIET_INTERVALS = 3;
const STATUS_ROLE = 'statusOnlyRole';
const ADMIN_DB = 'admin';

function valueOf(result: RpcResult): unknown {
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function errorOf(result: RpcResult): AppError {
  if (result.ok) {
    throw new Error('expected an error, got a value');
  }
  return result.error;
}

/** No error may be a raw Unauthorized reply or carry the command document of the server. */
function assertCleanError(error: AppError): void {
  expect(error.code === 'COMMAND_FAILED' && error.codeName === 'Unauthorized').toBe(false);
  for (const text of [error.message, error.detail ?? '']) {
    expect(text).not.toContain('lsid');
    expect(text).not.toContain('$clusterTime');
  }
}

async function waitFor(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.each(IMAGES)('limited users against %s', (image) => {
  const passwords: Record<UserName, string> = {
    reader: randomUUID(),
    writer: randomUUID(),
    statusOnly: randomUUID(),
  };
  const events: RpcEvent[] = [];
  const sessions = new Map<UserName, Promise<string>>();
  let harness: AuthReplicaSet | undefined;
  let services: AppServices | undefined;
  let router: Router;
  let dir: string | undefined;

  function started(): AuthReplicaSet {
    if (harness === undefined) {
      throw new Error('the replica set did not start');
    }
    return harness;
  }

  function appServices(): AppServices {
    if (services === undefined) {
      throw new Error('the app services did not start');
    }
    return services;
  }

  /** Runs one RPC call. A failed call must already be a clean error. */
  async function call(method: string, input: unknown): Promise<RpcResult> {
    const result = await router.handle(method, input);
    if (!result.ok) {
      assertCleanError(result.error);
    }
    return result;
  }

  async function createUsers(rootUri: string): Promise<void> {
    const client = new MongoClient(rootUri, { serverSelectionTimeoutMS: 10_000 });
    try {
      await client.connect();
      const admin = client.db(ADMIN_DB);
      await admin.command({
        createRole: STATUS_ROLE,
        privileges: [
          { resource: { cluster: true }, actions: ['serverStatus', 'replSetGetStatus'] },
        ],
        roles: [{ role: 'read', db: SEED_DB }],
      });
      const roles: Record<UserName, { role: string; db: string }[]> = {
        reader: [{ role: 'read', db: SEED_DB }],
        writer: [{ role: 'readWrite', db: SEED_DB }],
        statusOnly: [{ role: STATUS_ROLE, db: ADMIN_DB }],
      };
      for (const user of USERS) {
        await admin.command({ createUser: user, pwd: passwords[user], roles: roles[user] });
      }
    } finally {
      await client.close();
    }
  }

  async function openConnection(user: UserName): Promise<string> {
    const created = valueOf(
      await call('connections.create', {
        name: user,
        uri: started().uriFor(user, passwords[user], ADMIN_DB),
      }),
    ) as { id: string };
    const status = valueOf(
      await call('connections.connect', { id: created.id }),
    ) as ConnectionStatus;
    expect(status.state).toBe('connected');
    return created.id;
  }

  /** One connection per user, opened on first use and shared by the rows. */
  function connectionOf(user: UserName): Promise<string> {
    let session = sessions.get(user);
    if (session === undefined) {
      session = openConnection(user);
      sessions.set(user, session);
    }
    return session;
  }

  function monitorErrors(connectionId: string): AppError[] {
    return events.flatMap((event) =>
      event.type === 'monitor:error' && event.connectionId === connectionId ? [event.error] : [],
    );
  }

  function monitorSampleCount(connectionId: string): number {
    return events.filter(
      (event) => event.type === 'monitor:sample' && event.connectionId === connectionId,
    ).length;
  }

  beforeAll(async () => {
    harness = await startAuthReplicaSet(image);
    await createUsers(harness.rootUri);
    dir = mkdtempSync(join(tmpdir(), 'permissions-integration-'));
    services = createAppServices({ userDataDir: dir, kdf: FAST_KDF, failureDelayMs: 0 });
    router = createRouter({
      ...services,
      onEvent: (event) => {
        events.push(event);
      },
    });
    valueOf(await router.handle('vault.initialise', { password: randomUUID() }));
  }, SUITE_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await services?.dispose();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      await harness?.stop();
    }
  }, SUITE_TIMEOUT_MS);

  describe.each(USERS)('user %s', (user) => {
    it(
      'connects',
      async () => {
        const connectionId = await connectionOf(user);
        expect(connectionId.length).toBeGreaterThan(0);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the databases',
      async () => {
        const connectionId = await connectionOf(user);
        const databases = valueOf(await call('databases.list', { connectionId })) as {
          name: string;
        }[];
        expect(databases.map((database) => database.name)).toContain(SEED_DB);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the collections of shop',
      async () => {
        const connectionId = await connectionOf(user);
        const collections = valueOf(
          await call('collections.list', { connectionId, database: SEED_DB }),
        ) as { name: string }[];
        expect(collections.map((collection) => collection.name)).toContain('orders');
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the indexes of shop.orders',
      async () => {
        const connectionId = await connectionOf(user);
        const indexes = valueOf(
          await call('collections.indexes', {
            connectionId,
            database: SEED_DB,
            collection: 'orders',
          }),
        ) as IndexInfo[];
        expect(indexes.map((index) => index.name)).toContain('_id_');
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the databases of the storage panel',
      async () => {
        const connectionId = await connectionOf(user);
        const storage = valueOf(
          await call('diagnostics.storageDatabases', { connectionId }),
        ) as StorageDatabases;
        expect(storage.databases.map((database) => database.name)).toContain(SEED_DB);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'reads the backup source info',
      async () => {
        const connectionId = await connectionOf(user);
        const info = await readBackupServerInfo(appServices().connections.getClient(connectionId));
        expect(info.databases).toContain(SEED_DB);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'reads the replica set status and names the commands it could not run',
      async () => {
        const connectionId = await connectionOf(user);
        const status = valueOf(
          await call('replication.getStatus', { connectionId }),
        ) as ReplicaSetStatus;
        expect(status.setName).toBe('rs0');
        expect(status.members).toHaveLength(1);
        const limitations = status.limitations ?? [];
        for (const limitation of limitations) {
          assertCleanError(limitation);
        }
        const limitationFor = (command: string): AppError | undefined =>
          limitations.find((limitation) => limitation.message.includes(command));
        if (user === 'statusOnly') {
          expect(limitationFor('replSetGetStatus')).toBeUndefined();
          expect(limitationFor('replSetGetConfig')?.code).toBe('PERMISSION_DENIED');
        } else {
          expect(limitationFor('replSetGetStatus')?.code).toBe('PERMISSION_DENIED');
        }
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'monitors with the privileges of the user',
      async () => {
        const connectionId = await connectionOf(user);
        valueOf(await call('monitor.start', { connectionId, intervalMs: INTERVAL_MS }));
        try {
          if (user === 'statusOnly') {
            await waitFor(
              () => monitorSampleCount(connectionId) >= 2,
              SAMPLE_WAIT_MS,
              'two samples',
            );
            expect(monitorSampleCount(connectionId)).toBeGreaterThanOrEqual(2);
            for (const error of monitorErrors(connectionId)) {
              assertCleanError(error);
            }
            return;
          }
          // The reader and the writer have no serverStatus action. The sampler reports the
          // denial once and stops polling.
          await waitFor(() => monitorErrors(connectionId).length >= 1, ERROR_WAIT_MS, 'an error');
          await new Promise((resolve) =>
            setTimeout(resolve, INTERVAL_MS * QUIET_INTERVALS + INTERVAL_MS / 2),
          );
          const errors = monitorErrors(connectionId);
          expect(errors).toHaveLength(1);
          const [error] = errors;
          expect(error?.code).toBe('PERMISSION_DENIED');
          expect(error?.message).toContain('serverStatus');
          if (error !== undefined) {
            assertCleanError(error);
          }
        } finally {
          await call('monitor.stop', { connectionId });
        }
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the current operations',
      async () => {
        const connectionId = await connectionOf(user);
        const operations = valueOf(await call('monitor.operations', { connectionId }));
        expect(Array.isArray(operations)).toBe(true);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the index builds',
      async () => {
        const connectionId = await connectionOf(user);
        const builds = valueOf(await call('management.listIndexBuilds', { connectionId }));
        expect(Array.isArray(builds)).toBe(true);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'reads the profiler status of shop',
      async () => {
        const connectionId = await connectionOf(user);
        const result = await call('profiler.level', { connectionId, database: SEED_DB });
        if (user === 'statusOnly') {
          // No privilege on the profiler is granted, but the answer may still come from a
          // fallback. It must not be a raw command failure.
          expect(result.ok || errorOf(result).code === 'PERMISSION_DENIED').toBe(true);
          return;
        }
        expect(errorOf(result).code).toBe('PERMISSION_DENIED');
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'refuses the startup warnings without the getLog action',
      async () => {
        const connectionId = await connectionOf(user);
        const result = await call('diagnostics.getLog', {
          connectionId,
          kind: 'startupWarnings',
        });
        expect(errorOf(result).code).toBe('PERMISSION_DENIED');
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the users of shop or refuses with a permission error',
      async () => {
        const connectionId = await connectionOf(user);
        const result = await call('security.listUsers', { connectionId, database: SEED_DB });
        expect(result.ok || errorOf(result).code === 'PERMISSION_DENIED').toBe(true);
      },
      CALL_TIMEOUT_MS,
    );

    it(
      'lists the roles of shop or refuses with a permission error',
      async () => {
        const connectionId = await connectionOf(user);
        const result = await call('security.listRoles', { connectionId, database: SEED_DB });
        expect(result.ok || errorOf(result).code === 'PERMISSION_DENIED').toBe(true);
      },
      CALL_TIMEOUT_MS,
    );
  });
});
