# Non-admin users

Codename: Turnkey. Stage 1 of 1.

## Goal

The app works for a MongoDB user without admin roles. A denied command no longer breaks a whole
screen or node. A part that needs a missing privilege shows a permission notice that names the
command, the database and the built-in role that grants it. Polling stops after a permanent
denial. Where a smaller answer exists, the app falls back to it.

## Done check

- `node_modules/.bin/vitest run --project integration packages/app/src/main/rpc/permissions.integration.test.ts`
  passes for every row. On the base commit its replica set, monitor, operations, profiler and
  diagnostics rows fail; the step 0 validator confirms this from the code.
- Every `build` and `test` step in `.claude/loop.json` passes: typecheck, lint, format, harness,
  unit and integration. After the run, `node node_modules/knip/bin/knip.js --production --exclude duplicates`
  passes too.

Base commit: `a670e28be8482d860cf821e3bbd7c9202d3e2611`.

## Context for every brief

- Run tools through `node_modules/.bin`. The `pnpm` shim on this machine cannot download the
  pinned 12.10.1. If dependencies change, run `npx -y pnpm@12.10.1 install --frozen-lockfile`.
  Workers do not build or run tests. The driver does. Each worker runs
  `node node_modules/prettier/bin/prettier.cjs --write <changed files>` before it reports,
  because the build checks formatting.
- Error contract: `AppErrorCode` and `AppErrorSchema` are in `packages/core/src/schemas/errors.ts`.
  Types and `appError()` are in `packages/core/src/domain/errors.ts`. `mapDriverError` is in
  `packages/mongo-adapter/src/errors.ts:19-52`. The RPC router keeps `code` and `codeName`
  (`packages/app/src/main/rpc/router.ts:586-636`). An error that is not an `AppErrorException`
  becomes `INTERNAL`.
- A denied command throws `MongoServerError` with code 13 and codeName `Unauthorized`. Its message
  is `not authorized on <db> to execute command { <name>: ..., lsid: ..., $clusterTime: ... }`.
  For an aggregate the first key is `aggregate`, and the stage (`$currentOp`, `$collStats`,
  `$indexStats`, `$listSessions`) is inside the pipeline.
- After wave 0, `mapDriverError` returns code `PERMISSION_DENIED` with codeName `Unauthorized`.
  Its message names the command, the database and the role, for example
  `Your user is not allowed to run replSetGetConfig on admin. The clusterMonitor role grants it.`
  Its detail is `not authorized on admin to execute command replSetGetConfig`. No error carries
  the command document, `lsid` or `$clusterTime`.
- `isPermissionDenied(error: unknown): boolean` from `packages/mongo-adapter/src/errors.ts` is true
  for a driver error with code 13 and for an `AppError` or `AppErrorException` with code
  `PERMISSION_DENIED`. Use it instead of new code 13 checks.
- UI: there is no shared error component. Panels render Mantine `<Alert color="red">` and use
  `errorText()` from `packages/ui/src/kit/notify-error.ts`. After wave 1, `PermissionNotice`
  (`packages/ui/src/kit/PermissionNotice.tsx`) renders a permission error, and
  `isPermissionError(error)` (`packages/ui/src/kit/permission-error.ts`) tells a panel to use it.
  A component file exports only components (`react-refresh/only-export-components`).
- UI tests use vitest with `@testing-library/react` and the in-memory RPC mock
  `createMockUiApi` (`packages/ui/src/api/mock-rpc-client.ts:412`). See
  `packages/ui/src/state/explain-store.test.ts` for a store test.
- Integration tests are `*.integration.test.ts` and use Testcontainers. Helpers are in
  `packages/mongo-adapter/src/test/`. Stop every container the test starts.
- Named exports only, strict TypeScript, no `any` outside test fixtures. `core` and `ui` must not
  import `mongodb`, `bson` or Node built-ins. Every new public function in core gets a unit test.
- Do not change files outside the task's `Files` column. List a needed change outside it as
  unfinished.

## Wave 0: contracts and done-test

| Task                                                         | Files                                                                                                                                                                                                                                                                                                                                                    | Inputs                                                       | Depends on | Output                                                                                                                                                                          | Check                                                                                                                                                                                                                   | Brief      |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| W0.1 Permission error contract, classifier and status fields | `packages/core/src/schemas/errors.ts`, `packages/core/src/security/required-role.ts` (new), `packages/core/src/security/required-role.test.ts` (new), `packages/core/src/index.ts`, `packages/core/src/replication/types.ts`, `packages/mongo-adapter/src/errors.ts`, `packages/mongo-adapter/src/errors.test.ts`, `packages/mongo-adapter/src/index.ts` | `AppErrorSchema`, `mapDriverError`, `ReplicaSetStatusSchema` | none       | Code 13 maps to `PERMISSION_DENIED` with a role hint, every server error detail drops the command document, and `ReplicaSetStatus` has optional `limitations` and `configKnown` | Diff adds `PERMISSION_DENIED` to the schema enum, `requiredRole(command)` in core, `isPermissionDenied` exported from the adapter, and the two optional status fields. Tests: `required-role.test.ts`, `errors.test.ts` | Brief W0.1 |
| W0.2 Limited-user harness, smoke test and done-test          | `packages/mongo-adapter/src/test/auth-replica-set.ts` (new), `packages/mongo-adapter/src/test/auth-replica-set.integration.test.ts` (new), `packages/app/src/main/rpc/permissions.integration.test.ts` (new)                                                                                                                                             | `PERMISSION_DENIED`, `ReplicaSetStatus.limitations`          | none       | A working auth replica set harness, and a matrix test over three limited users and every screen's RPC calls                                                                     | The smoke test passes in step 0. The done-test has the rows in Brief W0.2. Tests: `auth-replica-set.integration.test.ts`, `permissions.integration.test.ts`                                                             | Brief W0.2 |

### Brief W0.1

Goal: one place classifies a denied command.

1. Add `PERMISSION_DENIED` to the `AppErrorCode` enum in `packages/core/src/schemas/errors.ts`.
   Do not add fields to `AppErrorSchema`.
2. Add `packages/core/src/security/required-role.ts` with
   `requiredRole(command: string): { action: string; role: string } | undefined`. Cover:
   `serverStatus`, `replSetGetStatus`, `replSetGetConfig`, `getLog`, `hostInfo`, `getCmdLineOpts`,
   `getParameter`, `top`, `listShards`, `balancerStatus`, `listDatabases`, `$listSessions`,
   `$currentOp`, `$collStats`, `$indexStats`, `dbStats`, `collStats`, `profile`, `usersInfo`,
   `rolesInfo`, `killOp`, `setParameter`, `replSetStepDown`, `replSetReconfig`. Type the action
   and role values from `PRIVILEGE_ACTIONS` and `BUILTIN_ROLES` in
   `packages/core/src/security/data.ts`; that file has no action-to-role mapping. Take the lowest built-in
   role that grants the action from the MongoDB built-in roles reference. Do not guess. If a
   command has no single clear role, leave it out. Export it from `packages/core/src/index.ts`.
   Unit test each entry and an unknown command.
3. In `mapDriverError`, before the `COMMAND_FAILED` branch, map a `MongoServerError` with code 13
   or codeName `Unauthorized` to `PERMISSION_DENIED` with codeName `Unauthorized`. Parse the
   database and command from the message. For `aggregate`, use the first `$` stage in the
   pipeline text as the command when it is one of the stages above. Message:
   `Your user is not allowed to run <command> on <db>.` plus ` The <role> role grants it.` when
   `requiredRole` knows the command. Detail: `not authorized on <db> to execute command <command>`.
   If the message does not parse, use `Your user is not allowed to run this command.` and the
   trimmed detail.
4. For every server error detail, cut the command document: replace `{ ... }` after
   `execute command` with the command name. No detail contains `lsid` or `$clusterTime`.
5. Export `isPermissionDenied(error: unknown): boolean` from `errors.ts` and from the adapter's
   `src/index.ts`.
6. `packages/core/src/replication/types.ts`: add optional `limitations: AppError[]` and optional
   `configKnown: boolean` to `ReplicaSetStatusSchema`. Absent means no limitations and a known
   config, so existing fixtures stay valid. W1.2 fills them.
7. Unit tests in `errors.test.ts`: real message samples for `replSetGetConfig`, `serverStatus`,
   an aggregate with `$currentOp`, `find` on `system.profile`, an unparseable message, and a
   non-13 server error whose detail must lose its command document. Rewrite the existing test
   that maps an unauthorized reply to `COMMAND_FAILED` (`errors.test.ts:130-138`) to expect
   `PERMISSION_DENIED` with codeName `Unauthorized`. Do not delete it.

Do not touch the three existing code 13 checks. Later tasks replace them.

### Brief W0.2

Goal: a test that fails today and passes when the plan is done.

1. Add `packages/mongo-adapter/src/test/auth-replica-set.ts`. It starts a single-node replica set
   with auth on (`--replSet rs0 --keyFile`), creates a root user and returns
   `{ rootUri, uriFor(user, password, authSource), stop() }`. Two known ways:
   generate the key file in the container entrypoint (`openssl rand`, `chmod 400`,
   `chown mongodb`) and use the localhost exception through `container.exec` with `mongosh`
   (`mongo` on the 4.4 image) to run `rs.initiate()` and create the root user; or use
   `MONGO_INITDB_ROOT_*` if the image entrypoint supports a replica set with a key file. Verify
   whichever you pick. Use `CONTAINER_STARTUP_TIMEOUT_MS` and `seedCatalog` from
   `mongo-container.ts`. Use `directConnection=true` in the URIs.
   Add `auth-replica-set.integration.test.ts` beside it: for `mongo:8.0.17` and `mongo:4.4`, root
   connects and lists `shop`, a `read` user on `shop` connects and finds in `shop.orders`, and an
   unknown password fails with code 18. This smoke test must pass on the current code. The driver
   runs it in step 0.
2. Add `packages/app/src/main/rpc/permissions.integration.test.ts`. Run it for `mongo:8.0.17` and
   `mongo:4.4` with `describe.each`. Create three users in `beforeAll`, with throwaway passwords
   built at runtime (for example `randomUUID()`), not literals:
   - `reader`: `read` on `shop`.
   - `writer`: `readWrite` on `shop`.
   - `statusOnly`: a custom role with cluster actions `serverStatus` and `replSetGetStatus`, plus
     `read` on `shop`. It cannot run `replSetGetConfig`.
3. Drive the calls through the RPC router and a `ConnectionManager`, as
   `packages/app/src/main/rpc/router.integration.test.ts` and `monitor.integration.test.ts` do.
   Use adapter functions directly only where no RPC exists. One `it` per row and user:
   - Connect: succeeds.
   - Database list: contains `shop`.
   - Collection list of `shop`: contains `orders`.
   - Indexes of `shop.orders`: lists `_id_`.
   - Storage database list: contains `shop`.
   - Backup source info (`readBackupServerInfo`): lists `shop`.
   - Replica set status: returns a status with set name `rs0` and one member. For `statusOnly`
     the status has no limitation for `replSetGetStatus` and one for `replSetGetConfig`. For
     `reader` and `writer` it has a limitation for `replSetGetStatus`.
   - Monitor: `statusOnly` gets at least two samples. `reader` gets exactly one `monitor:error`
     with code `PERMISSION_DENIED` naming `serverStatus`, and no further error in the next three
     sampling intervals.
   - Current operations: succeeds for every user.
   - Index builds list: succeeds for every user.
   - Profiler status of `shop`: `PERMISSION_DENIED` for `reader` and `writer`.
   - Diagnostics startup warnings (`getLog`): `PERMISSION_DENIED`.
   - Users list of `shop`: succeeds or `PERMISSION_DENIED`, never `COMMAND_FAILED`.
   - Roles list: succeeds or `PERMISSION_DENIED`, never `COMMAND_FAILED`.
   - Every error in every row: code is not `COMMAND_FAILED` with codeName `Unauthorized`, and
     message and detail contain neither `lsid` nor `$clusterTime`.
4. Assert the replica set limitations through `ReplicaSetStatus.limitations` (added in W0.1),
   with each entry's message naming the command.
5. The test must fail on the base commit. Confirm by reasoning from the code, not by running it.

## Wave 1: adapter fallbacks and UI kit

Wave 1 is the second contract wave for the UI. W1.3 creates `PermissionNotice`,
`isPermissionError` and the `limitedUser` mock preset. Every UI task in waves 2 and 3 depends on
W1.3.

| Task                                             | Files                                                                                                                                                                                                                                                                                                                                                                    | Inputs                                                                               | Depends on | Output                                                                                                  | Check                                                                                                                                                                                      | Brief      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| W1.1 Database and collection access              | `packages/mongo-adapter/src/catalog.ts`, `packages/mongo-adapter/src/catalog.test.ts` (new or existing), `packages/core/src/security/accessible-namespaces.ts` (new), `packages/core/src/security/accessible-namespaces.test.ts` (new), `packages/core/src/index.ts`, `packages/mongo-adapter/src/security/roles.ts`, `packages/mongo-adapter/src/backup/source-info.ts` | `isPermissionDenied`, `connectionStatus` in `security/current.ts:27`                 | W0.1       | Database and collection lists work for any user, and the Indexes tab lists indexes without `$collStats` | `listDatabases` sends `authorizedDatabases: true` and falls back to privileges and the URI database. Tests: `accessible-namespaces.test.ts`, `permissions.integration.test.ts` rows 2 to 6 | Brief W1.1 |
| W1.2 Replica set status without config or status | `packages/core/src/replication/normalise.ts`, `packages/core/src/replication/normalise.test.ts`, `packages/mongo-adapter/src/replication/status.ts`, `packages/mongo-adapter/src/replication/status.test.ts`                                                                                                                                                             | `isPermissionDenied`, `ReplicaSetStatus.limitations`, `ReplicaSetStatus.configKnown` | W0.1       | A denied `replSetGetConfig` or `replSetGetStatus` gives a partial status with `limitations`             | Status reads run in separate try blocks and fill `limitations` and `configKnown`. Tests: `normalise.test.ts`, `status.test.ts`, `permissions.integration.test.ts` replica set row          | Brief W1.2 |
| W1.3 Permission notice in the UI kit             | `packages/ui/src/kit/PermissionNotice.tsx` (new), `packages/ui/src/kit/PermissionNotice.test.tsx` (new), `packages/ui/src/kit/permission-error.ts` (new), `packages/ui/src/kit/notify-error.ts`, `packages/ui/src/api/mock-rpc-client.ts`, `packages/ui/src/api/mock-fixtures.ts`                                                                                        | `PERMISSION_DENIED`                                                                  | W0.1       | A shared notice, `isPermissionError`, and a `limitedUser` mock preset                                   | Diff adds the component, the helper and the preset. Test: `PermissionNotice.test.tsx`                                                                                                      | Brief W1.3 |

### Brief W1.1

Goal: the tree, Storage, backup, restore, copy and roles get a database list for any user.

1. In `catalog.ts` `listDatabases`, send `{ listDatabases: 1, authorizedDatabases: true }`. If it
   is denied or returns no databases, build the list from the user's privileges: call
   `connectionStatus` (`security/current.ts:27`). It returns an `AuthStatus` with the users, roles
   and privileges, and wraps errors through `runSecurityCommand`. Pass its privileges to a new pure core function
   `accessibleDatabases(privileges, uriDatabase)` in
   `packages/core/src/security/accessible-namespaces.ts`. It returns the database names from
   `{ db, collection }` resources (skip empty `db`, `anyResource` and cluster resources) plus the
   URI default database (`client.options.dbName` when it is not `admin` or `test` unless the URI
   names it). Size fields that the fallback cannot know stay absent or zero, matching the existing
   type. Do not change the return type.
2. `listCollections`: on a denial, retry with `{ nameOnly: true, authorizedCollections: true }`. If
   that is also denied, use `accessibleCollections(privileges, db)` from the same core file.
3. `readStorageStats` (`catalog.ts:312-323`) and any caller on the Indexes tab path: a denied
   `$collStats` leaves the sizes out and never fails the index list.
4. Replace the code 13 check at `catalog.ts:119-125` with `isPermissionDenied`, keeping 40324.
5. `security/roles.ts:167` `listDatabaseNames`: use the catalog `listDatabases`.
6. `backup/source-info.ts`: `readScopeNamespaces` uses the catalog `listCollections`. The
   `listDatabases` call keeps working through step 1.
7. Unit test both core functions over each resource kind.

### Brief W1.2

Goal: the replica set node shows what the user may see.

1. W0.1 added optional `limitations` and `configKnown` to `ReplicaSetStatusSchema`. Do not edit
   `types.ts`.
2. `normalise.ts`: `normaliseReplicaSetStatus` accepts `config: unknown | undefined`. Without a
   config it uses `UNKNOWN_MEMBER_CONFIG` for every member and sets `configKnown: false`. Add
   `normaliseReplicaSetFromHello(hello, limitations)` that builds the set name, members (from
   `hosts`, `passives`, `arbiters`), the primary and `me`, with unknown health and optime.
3. `status.ts` `getReplicaSetStatus`: run `replSetGetStatus` and `replSetGetConfig` in separate
   try blocks. A denied config read adds its mapped error to `limitations`. A denied status read
   runs `hello` and uses `normaliseReplicaSetFromHello`. A `hello` without `setName` keeps the
   current "not a replica set" result, which a non-admin user on a standalone server gets. Any
   error that is not a denial still throws as today.
4. Unit tests in `normalise.test.ts`: status without config, status from hello, and the existing
   cases. In `status.test.ts`, with a fake client: a denied `replSetGetConfig`, a denied
   `replSetGetStatus` with the `hello` fallback, a `hello` without `setName`, and a non-denial
   error that still throws.

### Brief W1.3

Goal: one notice component for permission errors.

1. `permission-error.ts`: `isPermissionError(error: unknown): error is AppError` for code
   `PERMISSION_DENIED`.
2. `PermissionNotice.tsx`: props `{ error: AppError; title?: string }`. Mantine `Alert`, neutral
   colour (not red), a lock icon from the icon set the app already uses, the error message, no
   detail and no retry button. Follow `docs/ui-guidelines.md`.
3. `notify-error.ts` `errorText`: for `PERMISSION_DENIED` return the message without the detail.
4. Mock RPC: add a `limitedUser` preset to `createMockUiApi`. With it, the privileged calls of the
   Monitor, Operations, Indexes (index builds), Diagnostics, Profiler, Storage, Sharding,
   Security, Backup, Restore and Copy screens reject with a `PERMISSION_DENIED`
   `AppErrorException` whose message follows the format in Context, and the replica set status has
   `configKnown: false` and one limitation. Other calls behave as the default preset.
5. `PermissionNotice.test.tsx`: renders the message, hides the detail, and `errorText` drops the
   detail.

## Wave 2: screens

| Task                               | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Inputs                                                                              | Depends on | Output                                                                                                                          | Check                                                                                                                                                                                                                                                                                  | Brief      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| W2.1 Monitor and operations        | `packages/mongo-adapter/src/monitor/sampler.ts`, `packages/mongo-adapter/src/monitor/sampler.test.ts`, `packages/mongo-adapter/src/monitor/operations.ts`, `packages/mongo-adapter/src/management/indexes.ts`, `packages/app/src/main/rpc/monitor.ts`, `packages/app/src/main/rpc/monitor.test.ts`, `packages/ui/src/state/app-store.ts`, `packages/ui/src/state/monitor-state.ts`, `packages/ui/src/state/monitor-state.test.ts`, `packages/ui/src/monitor/MonitorDashboard.tsx`, `packages/ui/src/monitor/OperationsPanel.tsx`, `packages/ui/src/monitor/OperationsPanel.test.tsx`, `packages/ui/src/management/IndexesPanel.tsx`, `packages/ui/src/management/IndexesPanel.test.tsx`                                                           | `isPermissionDenied`, `PermissionNotice`, `isPermissionError`, `limitedUser` preset | W0.1, W1.3 | The sampler keeps charts without replication data, stops on a denied `serverStatus`, and operations fall back to the user's own | Sampler stops itself on a denied `serverStatus`, and both panels stop polling after a denial. Tests: `sampler.test.ts`, `monitor.test.ts`, `monitor-state.test.ts`, `OperationsPanel.test.tsx`, `IndexesPanel.test.tsx`, `permissions.integration.test.ts` monitor and operations rows | Brief W2.1 |
| W2.2 Replica set UI and user guide | `packages/ui/src/replication/ReplicationPanel.tsx`, `packages/ui/src/replication/replication-model.ts`, `packages/ui/src/replication/replication-model.test.ts`, `packages/ui/src/connections/tree-model.ts`, `packages/ui/src/connections/tree-model.test.ts`, `docs/user-guide.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `limitations`, `configKnown`, `PermissionNotice`                                    | W1.2, W1.3 | The replica set node and panel show partial data with a notice                                                                  | Tree node is not red when only limitations exist. Tests: `replication-model.test.ts`, `tree-model.test.ts`                                                                                                                                                                             | Brief W2.2 |
| W2.3 Diagnostics and profiler      | `packages/mongo-adapter/src/diagnostics/sessions.ts`, `packages/ui/src/diagnostics/common.tsx`, `packages/ui/src/diagnostics/StatsPanels.tsx`, `packages/ui/src/diagnostics/diagnostics-store.ts`, `packages/ui/src/diagnostics/diagnostics-store.test.ts`, `packages/ui/src/diagnostics/DiagnosticsPanel.test.tsx`, `packages/ui/src/diagnostics/LogsTab.tsx`, `packages/ui/src/diagnostics/LogsTab.test.tsx`, `packages/ui/src/diagnostics/TopTab.tsx`, `packages/ui/src/profiler/ProfilerPanel.tsx`, `packages/ui/src/profiler/ProfilerPanel.test.tsx`, `packages/ui/src/profiler/profiler-store.ts`, `packages/ui/src/profiler/profiler-store.test.ts`, `packages/app/src/main/rpc/profiler.ts`, `packages/app/src/main/rpc/profiler.test.ts` | `isPermissionDenied`, `PermissionNotice`, `isPermissionError`, `limitedUser` preset | W0.1, W1.3 | Diagnostics and Profiler show the notice for a denial and stop polling                                                          | Each panel branches on `isPermissionError`, and the Logs, Top and profiler tail polls stop after a denial. Tests: `diagnostics-store.test.ts`, `DiagnosticsPanel.test.tsx`, `LogsTab.test.tsx`, `profiler-store.test.ts`, `ProfilerPanel.test.tsx`, `profiler.test.ts`                 | Brief W2.3 |

### Brief W2.1

1. `sampler.ts` `sampleOnce`: run `replSetGetStatus` in its own try block. On a denial, emit one
   mapped error, remember the denial for the sampler's life and sample without replication data.
   On a denied `serverStatus`, emit the mapped error once and stop the sampler. Other errors keep
   the current retry and backoff.
2. `packages/app/src/main/rpc/monitor.ts`: do not add a member to `Sampler` or the
   `MonitorSampler` pick (`monitor.ts:25-28`). The error listener already receives the mapped
   error. When a sampler reports a `PERMISSION_DENIED` for `serverStatus`, remove it from the
   running map so a later start creates a new one. Test this in `monitor.test.ts` with its fake
   sampler.
3. `app-store.ts` holds the `monitor:error` handler (`:1501`) and `startMonitor` (`:913`). Change
   it only for the monitor and operations work. `monitor-state.ts`: keep permission errors in their own field that a sample does not clear.
   `MonitorDashboard.tsx`: a denied `serverStatus` shows `PermissionNotice` instead of
   "Sampling failed" and Retry, and the dashboard does not auto-start the sampler again. A denied
   `replSetGetStatus` shows the notice above the replication panels and keeps the other charts.
4. `operations.ts` and `management/indexes.ts` `listIndexBuilds`: on a denied `$currentOp` with
   `allUsers: true`, retry with `allUsers: false` and remember the fallback per client.
5. `OperationsPanel.tsx` and `IndexesPanel.tsx`: stop polling after a `PERMISSION_DENIED` and show
   the notice. The index-build poll stops silently swallowing that error.
6. Unit tests for the sampler (a fake client with denied commands) and for `monitor-state`. In
   `OperationsPanel.test.tsx` and `IndexesPanel.test.tsx`, use the `limitedUser` preset and fake
   timers, and assert no further RPC call after a `PERMISSION_DENIED`.

### Brief W2.2

W2.1 owns `packages/ui/src/state/app-store.ts` in this wave. Do not edit it. If the tree needs the
full `AppError` of a replica set or database load and the store keeps less, list that change as
unfinished.

1. `replication-model.ts` and `ReplicationPanel.tsx`: when `configKnown` is false, show priority,
   votes, hidden, delay and tags as unknown, and skip the majority and failover candidate
   calculations that need them. Show one `PermissionNotice` per limitation above the members.
   Stop the panel's auto refresh (`ReplicationPanel.tsx:91`) after a `PERMISSION_DENIED` load
   error, and test it in `replication-model.test.ts` or a panel test.
2. `tree-model.ts`: the replica set node shows its members when the status has limitations. Only
   a real load error shows the red row. A `PERMISSION_DENIED` load error shows a neutral row with
   the message.
3. `docs/user-guide.md`: add a section "Users without admin roles". List each screen, the
   commands it needs, the role that grants them (from `requiredRole`), and what the app shows
   without it. Follow the writing rules in the repo docs.

### Brief W2.3

1. `diagnostics/sessions.ts:129`: replace the code 13 check with `isPermissionDenied`.
2. Diagnostics and Profiler: where a store keeps the error as a string, keep the `AppError` too,
   then render `PermissionNotice` when `isPermissionError` is true. Keep the current Alert for
   other errors.
3. Stop polling after a `PERMISSION_DENIED`: the Logs tab (`LogsTab.tsx:82`), the Top tab
   (`TopTab.tsx:76`) and the profiler tail (`packages/app/src/main/rpc/profiler.ts:116`).
4. Tests with the `limitedUser` preset: `diagnostics-store.test.ts`, `DiagnosticsPanel.test.tsx`,
   `LogsTab.test.tsx` (no further call after the denial, with fake timers),
   `profiler-store.test.ts`, `ProfilerPanel.test.tsx`. In `profiler.test.ts`, the tail stops after
   a denial.

## Wave 3: dialogs, storage, sharding and security

| Task                                | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Inputs                                                                              | Depends on | Output                                                      | Check                                                                                                                                                                                                                                                                      | Brief      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| W3.1 Dialogs and tool errors        | `packages/app/src/main/backup/tool-process.ts`, `packages/app/src/main/backup/tool-process.test.ts`, `packages/ui/src/backup/BackupDialog.tsx`, `packages/ui/src/backup/RestoreDialog.tsx`, `packages/ui/src/backup/BackupProgressView.tsx`, `packages/ui/src/backup/use-backup-job.ts`, `packages/ui/src/backup/use-backup-job.test.ts`, `packages/ui/src/backup/BackupDialog.test.tsx`, `packages/ui/src/copy/CopyDialog.tsx`, `packages/ui/src/copy/CopyProgressView.tsx`, `packages/ui/src/explain/ExplainPanel.tsx`                                                                                                                                             | `PermissionNotice`, `isPermissionError`, `requiredRole`                             | W1.3       | Tool and dialog denials show the notice                     | `tool-process.ts` maps `not authorized on` stderr to `PERMISSION_DENIED`, and `use-backup-job.ts` keeps the `AppError`. Tests: `tool-process.test.ts`, `use-backup-job.test.ts`, `BackupDialog.test.tsx`                                                                   | Brief W3.1 |
| W3.2 Storage, sharding and security | `packages/mongo-adapter/src/security/errors.ts`, `packages/mongo-adapter/src/security/security.integration.test.ts`, `packages/ui/src/storage/StoragePanel.tsx`, `packages/ui/src/storage/StoragePanel.test.tsx`, `packages/ui/src/storage/storage-store.ts`, `packages/ui/src/sharding/ShardingPanel.tsx`, `packages/ui/src/sharding/ShardingPanel.test.tsx`, `packages/ui/src/sharding/sharding-store.ts`, `packages/ui/src/sharding/sharding-store.test.ts`, `packages/ui/src/security/UsersRolesPanel.tsx`, `packages/ui/src/security/UsersRolesPanel.test.tsx`, `packages/ui/src/security/security-store.ts`, `packages/ui/src/security/security-store.test.ts` | `isPermissionDenied`, `PermissionNotice`, `isPermissionError`, `limitedUser` preset | W0.1, W1.3 | Storage, Sharding and Security show the notice for a denial | Each panel branches on `isPermissionError`, and `security/errors.ts` returns `PERMISSION_DENIED`. Tests: `StoragePanel.test.tsx`, `sharding-store.test.ts`, `ShardingPanel.test.tsx`, `security-store.test.ts`, `UsersRolesPanel.test.tsx`, `security.integration.test.ts` | Brief W3.2 |

### Brief W3.1

1. `tool-process.ts:239-245`: when the stderr tail has a line `not authorized on <db> to execute
command { <name>: ...`, return `PERMISSION_DENIED` with the same message format as
   `mapDriverError` (use `requiredRole` from core). Keep the tail in the detail without the
   command document.
2. `use-backup-job.ts:90,101` keeps the run error as a string from `errorText`. Keep the
   `AppError` next to it so the progress view can branch on `isPermissionError`.
3. Backup, Restore, Copy dialogs and progress views, and the Explain panel: render
   `PermissionNotice` for a `PERMISSION_DENIED` load or run error.
4. Unit test the stderr mapping. Extend `use-backup-job.test.ts` and `BackupDialog.test.tsx` with
   a denied run and a denied load.

### Brief W3.2

1. `security/errors.ts:35`: replace the code 13 check with `isPermissionDenied`, and return the
   `PERMISSION_DENIED` error from `mapDriverError` instead of its own message. Update
   `security.integration.test.ts:467` and `:485` to expect `PERMISSION_DENIED`.
2. Storage, Sharding and Security: the stores keep the error as a string
   (`storage-store.ts:18`, `sharding-store.ts:29`, `security-store.ts`). Keep the `AppError` too,
   and render `PermissionNotice` when `isPermissionError` is true. Keep the current Alert for
   other errors.
3. Tests with the `limitedUser` preset: `StoragePanel.test.tsx`, `sharding-store.test.ts`,
   `ShardingPanel.test.tsx`, `security-store.test.ts`, `UsersRolesPanel.test.tsx`.

## Test step

Runs the `harness`, `unit` and `integration` steps of `.claude/loop.json`. Step 0 runs only
`harness` after its build. They cover `auth-replica-set.integration.test.ts`, `required-role.test.ts`,
`errors.test.ts`, `accessible-namespaces.test.ts`, `normalise.test.ts`, `PermissionNotice.test.tsx`,
`sampler.test.ts`, `monitor-state.test.ts`, `replication-model.test.ts`, `tree-model.test.ts`,
`monitor.test.ts`, `OperationsPanel.test.tsx`, `IndexesPanel.test.tsx`, `status.test.ts`,
`tool-process.test.ts`, `use-backup-job.test.ts`, `BackupDialog.test.tsx`,
`diagnostics-store.test.ts`, `DiagnosticsPanel.test.tsx`, `LogsTab.test.tsx`,
`profiler-store.test.ts`, `ProfilerPanel.test.tsx`, `profiler.test.ts`, `StoragePanel.test.tsx`,
`sharding-store.test.ts`, `ShardingPanel.test.tsx`, `security-store.test.ts`,
`UsersRolesPanel.test.tsx`, `security.integration.test.ts` and `permissions.integration.test.ts`,
plus the existing replication, monitor and adapter integration suites.

## Review step

Base commit `a670e28be8482d860cf821e3bbd7c9202d3e2611`. Run `simplify` on `git diff <base>`, then
the `plan-review` workflow, which compares `git diff <base>` with this plan.

## After the run

The main session runs the full unit and integration suites through the test-runner, then the agy
review. Then this plan becomes a section of `docs/implementation-notes.md` and the plan folder is
deleted.
