import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAuthReplicaSet, type AuthReplicaSet } from './auth-replica-set';
import { CONTAINER_STARTUP_TIMEOUT_MS, SEED_DB } from './mongo-container';

const SETUP_TIMEOUT_MS = CONTAINER_STARTUP_TIMEOUT_MS + 120_000;
const TEST_TIMEOUT_MS = 30_000;
const AUTHENTICATION_FAILED = 18;

describe.each(['mongo:4.4', 'mongo:8.0.17'] as const)(
  'MongoDB %s replica set with access control',
  (image) => {
    const readerPassword = randomUUID();
    let harness: AuthReplicaSet | undefined;

    function started(): AuthReplicaSet {
      if (harness === undefined) {
        throw new Error('the replica set did not start');
      }
      return harness;
    }

    async function withClient<T>(uri: string, fn: (client: MongoClient) => Promise<T>): Promise<T> {
      const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
      try {
        await client.connect();
        return await fn(client);
      } finally {
        await client.close();
      }
    }

    beforeAll(async () => {
      harness = await startAuthReplicaSet(image);
      await withClient(harness.rootUri, (client) =>
        client.db('admin').command({
          createUser: 'reader',
          pwd: readerPassword,
          roles: [{ role: 'read', db: SEED_DB }],
        }),
      );
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await harness?.stop();
    }, SETUP_TIMEOUT_MS);

    it(
      'lets root connect and list the seeded database',
      async () => {
        const names = await withClient(started().rootUri, async (client) => {
          const reply = await client.db('admin').admin().listDatabases();
          return reply.databases.map((database) => database.name);
        });
        expect(names).toContain(SEED_DB);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'lets a read user find documents in shop.orders',
      async () => {
        const uri = started().uriFor('reader', readerPassword, 'admin');
        const found = await withClient(uri, (client) =>
          client.db(SEED_DB).collection('orders').find({}).limit(1).toArray(),
        );
        expect(found).toHaveLength(1);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'refuses an unknown password with code 18',
      async () => {
        const uri = started().uriFor('reader', randomUUID(), 'admin');
        await expect(
          withClient(uri, (client) => client.db('admin').command({ ping: 1 })),
        ).rejects.toMatchObject({ code: AUTHENTICATION_FAILED });
      },
      TEST_TIMEOUT_MS,
    );
  },
);
