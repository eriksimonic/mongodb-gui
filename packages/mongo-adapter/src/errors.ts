import {
  MongoNetworkTimeoutError,
  MongoOperationTimeoutError,
  MongoServerError,
  MongoServerSelectionError,
} from 'mongodb';
import {
  AppErrorException,
  appError,
  redactUri,
  requiredRole,
  type AppError,
} from '@mongo-gui/core';
import { readField } from './documents';

const AUTH_FAILED_CODE = 18;
const UNAUTHORIZED_CODE = 13;
const UNAUTHORIZED_NAME = 'Unauthorized';
const PERMISSION_DENIED = 'PERMISSION_DENIED';
const GENERIC_DENIED = 'Your user is not allowed to run this command.';
// not authorized on admin to execute command { replSetGetConfig: 1, lsid: ..., $db: "admin" }
const DENIED_MESSAGE = /not authorized on (\S+) to execute command \{\s*"?([A-Za-z_$][\w$]*)/;
// Everything from the opening brace of the command document to the end of the message.
const COMMAND_DOCUMENT = /(execute command )\{\s*"?([A-Za-z_$][\w$]*)?[\s\S]*$/;
const PIPELINE_STAGE = /pipeline:\s*\[\s*\{\s*"?(\$[A-Za-z]\w*)/;
const STAGE_COMMANDS: ReadonlySet<string> = new Set([
  '$listSessions',
  '$currentOp',
  '$collStats',
  '$indexStats',
]);
const REFUSED_CODE = 'ECONNREFUSED';
const SOCKET_TIMEOUT_CODE = 'ETIMEDOUT';
const EMBEDDED_URI = /mongodb(?:\+srv)?:\/\/\S+/gi;
const MAX_CAUSE_DEPTH = 10;

// The same shape AppErrorSchema accepts. Any other name is dropped rather than carried.
const CODE_NAME_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

export function mapDriverError(error: unknown): AppError {
  if (error instanceof AppErrorException) {
    return error.error;
  }
  const detail = driverDetail(error);
  const serverErrors = readServerErrors(error);
  const failures = [...causeChain(error), ...serverErrors.flatMap(causeChain)];
  if (failures.some(isAuthFailure)) {
    return appError('AUTH_FAILED', 'Authentication failed', detail);
  }
  if (failures.some(isRefused)) {
    return appError('CONNECTION_FAILED', 'Could not connect to the server', detail);
  }
  // A command whose timeoutMS ran out. The server accepted the connection but did not answer.
  if (error instanceof MongoOperationTimeoutError) {
    return appError('CONNECTION_TIMEOUT', 'The server did not answer in time', detail);
  }
  if (isTimeout(error, serverErrors)) {
    return appError('CONNECTION_TIMEOUT', 'Connection timed out', detail);
  }
  if (error instanceof MongoServerError && isUnauthorized(error)) {
    return permissionDenied(error.message);
  }
  // A server reply that is not an auth failure means the server answered and refused the command.
  if (error instanceof MongoServerError) {
    const failure = appError('COMMAND_FAILED', 'The server rejected the command', detail);
    return error.codeName !== undefined && CODE_NAME_PATTERN.test(error.codeName)
      ? { ...failure, codeName: error.codeName }
      : failure;
  }
  return appError('CONNECTION_FAILED', 'Could not connect to the server', detail);
}

// True for a driver error with code 13, and for an AppError or AppErrorException that carries
// PERMISSION_DENIED.
export function isPermissionDenied(error: unknown): boolean {
  if (error instanceof AppErrorException) {
    return error.error.code === PERMISSION_DENIED;
  }
  if (error instanceof MongoServerError) {
    return isUnauthorized(error);
  }
  const code = readField(error, 'code');
  return code === PERMISSION_DENIED || code === UNAUTHORIZED_CODE;
}

function isUnauthorized(error: MongoServerError): boolean {
  return error.code === UNAUTHORIZED_CODE || error.codeName === UNAUTHORIZED_NAME;
}

function permissionDenied(message: string): AppError {
  const parsed = DENIED_MESSAGE.exec(message);
  const database = parsed?.[1];
  const first = parsed?.[2];
  if (database === undefined || first === undefined) {
    return {
      ...appError('PERMISSION_DENIED', GENERIC_DENIED, cleanDetail(message)),
      codeName: UNAUTHORIZED_NAME,
    };
  }
  const command = first === 'aggregate' ? (pipelineStage(message) ?? first) : first;
  const role = requiredRole(command)?.role;
  const text = `Your user is not allowed to run ${command} on ${database}.`;
  return {
    ...appError(
      'PERMISSION_DENIED',
      role === undefined ? text : `${text} The ${role} role grants it.`,
      `not authorized on ${database} to execute command ${command}`,
    ),
    codeName: UNAUTHORIZED_NAME,
  };
}

// The first stage of an aggregate that needs its own privilege, read from the command text.
function pipelineStage(message: string): string | undefined {
  const stage = PIPELINE_STAGE.exec(message)?.[1];
  return stage !== undefined && STAGE_COMMANDS.has(stage) ? stage : undefined;
}

function driverDetail(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.message === '') {
    return undefined;
  }
  return cleanDetail(error.message);
}

// Redacts embedded URIs and cuts the command document, which holds lsid and $clusterTime.
function cleanDetail(message: string): string {
  return message
    .replace(COMMAND_DOCUMENT, (_match, prefix: string, name: string | undefined) =>
      name === undefined ? prefix.trimEnd() : `${prefix}${name}`,
    )
    .replace(EMBEDDED_URI, (uri) => redactUri(uri))
    .trim();
}

function isAuthFailure(failure: unknown): boolean {
  return (
    failure instanceof MongoServerError &&
    (failure.code === AUTH_FAILED_CODE || failure.codeName === 'AuthenticationFailed')
  );
}

function isRefused(failure: unknown): boolean {
  return readField(failure, 'code') === REFUSED_CODE;
}

function isSocketTimeout(failure: unknown): boolean {
  return (
    failure instanceof MongoNetworkTimeoutError ||
    readField(failure, 'code') === SOCKET_TIMEOUT_CODE
  );
}

// A selection error is a timeout when every server failed by timing out, or when no server
// reported a failure at all. Any other server failure (DNS, TLS, and so on) is a plain failure.
function isTimeout(error: unknown, serverErrors: unknown[]): boolean {
  if (causeChain(error).some(isSocketTimeout)) {
    return true;
  }
  if (!(error instanceof MongoServerSelectionError)) {
    return false;
  }
  return serverErrors.every((server) => causeChain(server).some(isSocketTimeout));
}

function readServerErrors(error: unknown): unknown[] {
  const servers = readField(readField(error, 'reason'), 'servers');
  if (!(servers instanceof Map)) {
    return [];
  }
  return [...servers.values()]
    .map((server: unknown) => readField(server, 'error'))
    .filter((value) => value !== undefined && value !== null);
}

function causeChain(value: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = value;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && current !== undefined && current !== null;
    depth++
  ) {
    chain.push(current);
    current = readField(current, 'cause');
  }
  return chain;
}
