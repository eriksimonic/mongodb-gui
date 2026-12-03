import { randomUUID } from 'node:crypto';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { CONTAINER_STARTUP_TIMEOUT_MS, seedCatalog, supportsTimeseries } from './mongo-container';
import { DEFAULT_WAIT_MS, REPLICA_SET_NAME, waitUntil, withClient } from './replica-set';

const MONGO_PORT = 27017;
const ADMIN_DB = 'admin';
const ROOT_USER = 'root';
const KEY_FILE = '/tmp/mongo-keyfile';
// The legacy shell ships with the images before 5.0. Newer images ship mongosh.
const FIRST_MONGOSH_MAJOR = 5;

// The key file holds 800 base64 characters, which is inside the 6 to 1024 the server accepts.
// The mongodb user must own it, and nobody else may read it. The image entrypoint then drops to
// the mongodb user and starts mongod. No root user is configured, so the node waits for the
// localhost exception.
const START_SCRIPT = [
  `head -c 600 /dev/urandom | base64 -w0 > ${KEY_FILE}`,
  `chmod 400 ${KEY_FILE}`,
  `chown mongodb:mongodb ${KEY_FILE}`,
  `exec docker-entrypoint.sh mongod --replSet ${REPLICA_SET_NAME} --keyFile ${KEY_FILE} --bind_ip_all`,
].join(' && ');

export interface AuthReplicaSet {
  /** A root user connection string. It carries a password built at runtime. */
  readonly rootUri: string;
  /** A connection string for a user that the test created, with a direct connection to the node. */
  uriFor(user: string, password: string, authSource: string): string;
  stop(): Promise<void>;
}

/**
 * Starts a one-node replica set with access control on and the `shop` catalog seeded. The caller
 * creates other users with `rootUri`.
 */
export async function startAuthReplicaSet(image: string): Promise<AuthReplicaSet> {
  const container = await new GenericContainer(image)
    .withExposedPorts(MONGO_PORT)
    .withEntrypoint(['bash', '-c', START_SCRIPT])
    // The node has no init phase, so the first message means it is listening.
    .withWaitStrategy(Wait.forLogMessage(/Waiting for connections/))
    .withStartupTimeout(CONTAINER_STARTUP_TIMEOUT_MS)
    .start();
  try {
    const hostPort = `${container.getHost()}:${container.getMappedPort(MONGO_PORT)}`;
    const uriFor = (user: string, password: string, authSource: string): string =>
      `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${hostPort}/?authSource=${encodeURIComponent(authSource)}&directConnection=true`;
    const rootPassword = randomUUID();
    const rootUri = uriFor(ROOT_USER, rootPassword, ADMIN_DB);
    const anonymousUri = `mongodb://${hostPort}/?directConnection=true`;

    // The localhost exception works only inside the container, so the shell runs there.
    const shell = shellFor(image);
    await runShell(
      container,
      shell,
      `rs.initiate({ _id: ${JSON.stringify(REPLICA_SET_NAME)}, members: [{ _id: 0, host: ${JSON.stringify(`localhost:${MONGO_PORT}`)} }] })`,
    );
    await waitUntil(
      () => isWritablePrimary(anonymousUri),
      DEFAULT_WAIT_MS,
      'the node becomes primary',
    );
    await runShell(
      container,
      shell,
      `db.getSiblingDB(${JSON.stringify(ADMIN_DB)}).createUser({ user: ${JSON.stringify(ROOT_USER)}, pwd: ${JSON.stringify(rootPassword)}, roles: ['root'] })`,
    );
    await waitUntil(
      () =>
        withClient(rootUri, (client) => client.db(ADMIN_DB).command({ ping: 1 })).then(
          () => true,
          () => false,
        ),
      DEFAULT_WAIT_MS,
      'the root user authenticates',
    );
    await seedCatalog(rootUri, supportsTimeseries(image));
    return {
      rootUri,
      uriFor,
      stop: async () => {
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop().catch(() => undefined);
    throw error;
  }
}

function shellFor(image: string): 'mongo' | 'mongosh' {
  const major = Number(image.slice('mongo:'.length).split('.')[0]);
  return major < FIRST_MONGOSH_MAJOR ? 'mongo' : 'mongosh';
}

async function runShell(
  container: StartedTestContainer,
  shell: 'mongo' | 'mongosh',
  script: string,
): Promise<void> {
  const result = await container.exec([shell, '--quiet', '--eval', script]);
  if (result.exitCode !== 0) {
    // The script holds the root password, so the message names the shell and the output only.
    throw new Error(`${shell} exited with ${result.exitCode}: ${result.output}`);
  }
}

// An unauthenticated hello is allowed, so this works before the root user exists.
async function isWritablePrimary(uri: string): Promise<boolean> {
  const hello: unknown = await withClient(uri, (client) =>
    client.db(ADMIN_DB).command({ hello: 1 }),
  );
  return typeof hello === 'object' && hello !== null && 'isWritablePrimary' in hello
    ? hello.isWritablePrimary === true
    : false;
}
