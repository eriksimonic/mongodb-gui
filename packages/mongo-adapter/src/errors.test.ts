import { describe, expect, it } from 'vitest';
import {
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoServerError,
  MongoOperationTimeoutError,
  MongoServerSelectionError,
  type TopologyDescription,
} from 'mongodb';
import { AppErrorException, appError } from '@mongo-gui/core';
import { isPermissionDenied, mapDriverError } from './errors';

function serverError(code: number, codeName: string): MongoServerError {
  return new MongoServerError({ message: 'driver says no', code, codeName });
}

function deniedError(message: string): MongoServerError {
  return new MongoServerError({ message, code: 13, codeName: 'Unauthorized' });
}

function expectNoCommandDocument(mapped: { message: string; detail?: string | undefined }): void {
  const text = `${mapped.message} ${mapped.detail ?? ''}`;
  expect(text).not.toContain('lsid');
  expect(text).not.toContain('$clusterTime');
  expect(text).not.toContain('{');
}

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function selectionError(message: string, serverErrors: Error[] = []): MongoServerSelectionError {
  const servers = new Map(
    serverErrors.map((error, index) => [`host${index}:27017`, { error }] as const),
  );
  return new MongoServerSelectionError(message, { servers } as unknown as TopologyDescription);
}

describe('mapDriverError', () => {
  it('maps a command the server never answered in time to CONNECTION_TIMEOUT', () => {
    const error = new MongoOperationTimeoutError('Operation timed out');
    expect(mapDriverError(error)).toEqual({
      code: 'CONNECTION_TIMEOUT',
      message: 'The server did not answer in time',
      detail: 'Operation timed out',
    });
  });

  it('maps a server selection timeout with no server errors to CONNECTION_TIMEOUT', () => {
    const error = selectionError('Server selection timed out after 2000 ms');
    expect(mapDriverError(error)).toEqual({
      code: 'CONNECTION_TIMEOUT',
      message: 'Connection timed out',
      detail: 'Server selection timed out after 2000 ms',
    });
  });

  it('maps a socket timeout reported by a server to CONNECTION_TIMEOUT', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      withCode('connect ETIMEDOUT 10.255.255.1:27017', 'ETIMEDOUT'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_TIMEOUT');
  });

  it('maps a DNS failure reported during selection to CONNECTION_FAILED', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      withCode('getaddrinfo ENOTFOUND no-such-host.invalid', 'ENOTFOUND'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('maps a TLS failure reported during selection to CONNECTION_FAILED', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      new Error('Client network socket disconnected before secure TLS connection was established'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('maps a selection error whose servers only timed out to CONNECTION_TIMEOUT', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      new MongoNetworkTimeoutError('connection timed out'),
      withCode('connect ETIMEDOUT 10.0.0.2:27017', 'ETIMEDOUT'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_TIMEOUT');
  });

  it('maps an auth failure wrapped in a selection error to AUTH_FAILED', () => {
    const wrapped = new MongoServerError({
      message: 'Authentication failed.',
      code: 18,
      codeName: 'AuthenticationFailed',
    });
    const error = selectionError('Server selection timed out after 2000 ms', [wrapped]);
    expect(mapDriverError(error).code).toBe('AUTH_FAILED');
  });

  it('maps a network timeout to CONNECTION_TIMEOUT', () => {
    const error = new MongoNetworkTimeoutError('connection timed out');
    expect(mapDriverError(error).code).toBe('CONNECTION_TIMEOUT');
  });

  it('maps a refused connection reported by a server to CONNECTION_FAILED exactly', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      withCode('connect ECONNREFUSED 127.0.0.1:1', 'ECONNREFUSED'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('finds a refused connection in the cause of a network error', () => {
    const cause = withCode('connect ECONNREFUSED 127.0.0.1:1', 'ECONNREFUSED');
    const error = new MongoNetworkError('connection failed', { cause });
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('gives refusal priority over a timeout in the same failure', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      withCode('connect ECONNREFUSED 127.0.0.1:1', 'ECONNREFUSED'),
      withCode('connect ETIMEDOUT 10.0.0.1:27017', 'ETIMEDOUT'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('maps a network error without refusal or timeout to CONNECTION_FAILED', () => {
    const error = new MongoNetworkError('socket closed');
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('maps error code 18 to AUTH_FAILED', () => {
    const error = serverError(18, 'AuthenticationFailed');
    expect(mapDriverError(error)).toEqual({
      code: 'AUTH_FAILED',
      message: 'Authentication failed',
      detail: 'driver says no',
    });
  });

  it('maps the AuthenticationFailed code name to AUTH_FAILED even without code 18', () => {
    const error = serverError(99, 'AuthenticationFailed');
    expect(mapDriverError(error).code).toBe('AUTH_FAILED');
  });

  it('maps an unauthorized server reply to PERMISSION_DENIED with the server message as detail', () => {
    const error = serverError(13, 'Unauthorized');
    expect(mapDriverError(error)).toEqual({
      code: 'PERMISSION_DENIED',
      message: 'Your user is not allowed to run this command.',
      detail: 'driver says no',
      codeName: 'Unauthorized',
    });
  });

  it('names the command, the database and the role for replSetGetConfig', () => {
    const error = deniedError(
      'not authorized on admin to execute command { replSetGetConfig: 1, lsid: { id: UUID("5e4f") }, $clusterTime: { clusterTime: Timestamp(1, 1), signature: { hash: BinData(0, AAAA), keyId: 7 } }, $db: "admin" }',
    );
    const mapped = mapDriverError(error);
    expect(mapped).toEqual({
      code: 'PERMISSION_DENIED',
      message:
        'Your user is not allowed to run replSetGetConfig on admin. The clusterMonitor role grants it.',
      detail: 'not authorized on admin to execute command replSetGetConfig',
      codeName: 'Unauthorized',
    });
    expectNoCommandDocument(mapped);
  });

  it('names the command, the database and the role for serverStatus', () => {
    const error = deniedError(
      'not authorized on admin to execute command { serverStatus: 1, lsid: { id: UUID("1a2b") }, $db: "admin" }',
    );
    const mapped = mapDriverError(error);
    expect(mapped.message).toBe(
      'Your user is not allowed to run serverStatus on admin. The clusterMonitor role grants it.',
    );
    expect(mapped.detail).toBe('not authorized on admin to execute command serverStatus');
    expectNoCommandDocument(mapped);
  });

  it('uses the $currentOp stage as the command of a denied aggregate', () => {
    const error = deniedError(
      'not authorized on admin to execute command { aggregate: 1, pipeline: [ { $currentOp: { allUsers: true, idleConnections: true } }, { $match: { active: true } } ], cursor: {}, lsid: { id: UUID("9c8d") }, $clusterTime: { clusterTime: Timestamp(2, 1) }, $db: "admin" }',
    );
    const mapped = mapDriverError(error);
    expect(mapped.message).toBe(
      'Your user is not allowed to run $currentOp on admin. The clusterMonitor role grants it.',
    );
    expect(mapped.detail).toBe('not authorized on admin to execute command $currentOp');
    expectNoCommandDocument(mapped);
  });

  it('keeps aggregate as the command when the first stage needs no special privilege', () => {
    const error = deniedError(
      'not authorized on shop to execute command { aggregate: "orders", pipeline: [ { $match: { total: { $gt: 5 } } } ], cursor: {}, lsid: { id: UUID("9c8d") }, $db: "shop" }',
    );
    const mapped = mapDriverError(error);
    expect(mapped.message).toBe('Your user is not allowed to run aggregate on shop.');
    expect(mapped.detail).toBe('not authorized on shop to execute command aggregate');
  });

  it('names find on system.profile without a role', () => {
    const error = deniedError(
      'not authorized on shop to execute command { find: "system.profile", filter: {}, sort: { ts: -1 }, lsid: { id: UUID("77aa") }, $clusterTime: { clusterTime: Timestamp(3, 1) }, $db: "shop" }',
    );
    const mapped = mapDriverError(error);
    expect(mapped.code).toBe('PERMISSION_DENIED');
    expect(mapped.message).toBe('Your user is not allowed to run find on shop.');
    expect(mapped.detail).toBe('not authorized on shop to execute command find');
    expectNoCommandDocument(mapped);
  });

  it('keeps a trimmed detail when the denied message does not parse', () => {
    const error = deniedError('  unauthorized for some other reason  ');
    expect(mapDriverError(error)).toEqual({
      code: 'PERMISSION_DENIED',
      message: 'Your user is not allowed to run this command.',
      detail: 'unauthorized for some other reason',
      codeName: 'Unauthorized',
    });
  });

  it('cuts the command document from the detail of a server error that is not code 13', () => {
    const error = new MongoServerError({
      message:
        'not authorized on admin to execute command { dbStats: 1, lsid: { id: UUID("5e4f") }, $clusterTime: { clusterTime: Timestamp(1, 1) }, $db: "admin" }',
      code: 2,
      codeName: 'BadValue',
    });
    const mapped = mapDriverError(error);
    expect(mapped.code).toBe('COMMAND_FAILED');
    expect(mapped.detail).toBe('not authorized on admin to execute command dbStats');
    expectNoCommandDocument(mapped);
  });

  it('classifies a driver code 13 error and a PERMISSION_DENIED AppError as permission denied', () => {
    expect(isPermissionDenied(serverError(13, 'Unauthorized'))).toBe(true);
    expect(isPermissionDenied(new AppErrorException(appError('PERMISSION_DENIED', 'no')))).toBe(
      true,
    );
    expect(isPermissionDenied(appError('PERMISSION_DENIED', 'no'))).toBe(true);
    expect(isPermissionDenied(mapDriverError(serverError(13, 'Unauthorized')))).toBe(true);
  });

  it('does not classify other errors as permission denied', () => {
    expect(isPermissionDenied(serverError(2, 'BadValue'))).toBe(false);
    expect(isPermissionDenied(new AppErrorException(appError('COMMAND_FAILED', 'no')))).toBe(false);
    expect(isPermissionDenied(appError('NOT_FOUND', 'no'))).toBe(false);
    expect(isPermissionDenied(new Error('not authorized'))).toBe(false);
    expect(isPermissionDenied('boom')).toBe(false);
    expect(isPermissionDenied(undefined)).toBe(false);
  });

  it('drops a server error name that is not a plain identifier', () => {
    const error = serverError(2, 'bad name mongodb://u:p@db.example.com');
    expect(mapDriverError(error)).not.toHaveProperty('codeName');
  });

  it('keeps the server error name so callers can tell a server state by code', () => {
    const error = serverError(94, 'NotYetInitialized');
    expect(mapDriverError(error)).toMatchObject({
      code: 'COMMAND_FAILED',
      message: 'The server rejected the command',
      codeName: 'NotYetInitialized',
    });
  });

  it('maps a bad value server reply to COMMAND_FAILED', () => {
    const error = serverError(2, 'BadValue');
    expect(mapDriverError(error).code).toBe('COMMAND_FAILED');
  });

  it('redacts a connection string in a server reply message', () => {
    const error = new MongoServerError({
      message: 'bad uri mongodb://admin:secret@db.example.com/app',
      code: 2,
      codeName: 'BadValue',
    });
    const mapped = mapDriverError(error);
    expect(mapped.code).toBe('COMMAND_FAILED');
    expect(JSON.stringify(mapped)).not.toContain('secret');
  });

  it('keeps a server error inside a selection error as CONNECTION_FAILED', () => {
    const error = selectionError('Server selection timed out after 2000 ms', [
      serverError(13, 'Unauthorized'),
    ]);
    expect(mapDriverError(error).code).toBe('CONNECTION_FAILED');
  });

  it('redacts a connection string that appears in the driver message', () => {
    const error = new Error('Invalid URI mongodb://admin:secret@db.example.com/app');
    const mapped = mapDriverError(error);
    expect(mapped.code).toBe('CONNECTION_FAILED');
    expect(mapped.detail).toBe('Invalid URI mongodb://admin:***@db.example.com/app');
    expect(JSON.stringify(mapped)).not.toContain('secret');
  });

  it('omits detail for an error with an empty message', () => {
    expect(Object.keys(mapDriverError(new Error('')))).not.toContain('detail');
  });

  it('omits detail for a non-Error value', () => {
    expect(mapDriverError('boom')).toEqual({
      code: 'CONNECTION_FAILED',
      message: 'Could not connect to the server',
    });
  });

  it('passes an AppErrorException through unchanged', () => {
    const payload = appError('NOT_CONNECTED', 'Not connected');
    expect(mapDriverError(new AppErrorException(payload))).toBe(payload);
  });
});
