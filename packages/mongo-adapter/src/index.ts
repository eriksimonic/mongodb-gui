export const mongoAdapterPackageName = '@mongo-gui/mongo-adapter';

export { buildClientOptions } from './client-options';
export { withoutInsecureTls } from './insecure-tls';
export { ConnectionManager, type StatusListener } from './connection-manager';
export {
  collectionStats,
  databaseStats,
  estimatedDocumentCount,
  listCollections,
  listCatalogNames,
  catalogNamesFrom,
  type CatalogNameSource,
  listDatabases,
  listIndexes,
  type ListCollectionsOptions,
} from './catalog';
export { toCanonicalEjson } from './ejson';
export {
  explainableCommand,
  parseCommandEjson,
  runExplainCommand,
  type ExplainCommandResult,
  wrapWriteCommand,
} from './explain/run-explain';
export { openChangeWatch, type ChangeWatch, type ChangeWatchHandlers } from './changes/watcher';
export { parsePipeline, toChangeEvent } from './changes/helpers';
export { isPermissionDenied, mapDriverError } from './errors';
export { exportCollection } from './transfer/export';
export { objectIdFromHex } from './generate/object-id';
export { dropBucket, listBuckets } from './gridfs/buckets';
export {
  deleteFiles,
  downloadFile,
  getFile,
  listFiles,
  renameFile,
  setFileMetadata,
  uploadFile,
} from './gridfs/files';
export { importFile, previewImport } from './transfer/import';
export { getStorageCollections, getStorageDatabases } from './diagnostics/server';
export { readServerInfo, type ServerInfo } from './server-info';
export { readArchivePrelude, type ArchivePrelude, type PreludeNamespace } from './backup/prelude';
export { readBackupServerInfo } from './backup/source-info';
export * from './diagnostics/index';
export * from './management/index';
export * from './security/index';
export { killOperation, listOperations, type ListOperationsOptions } from './monitor/operations';
export {
  Sampler,
  type SampleErrorListener,
  type SampleListener,
  type SamplerOptions,
} from './monitor/sampler';
export {
  getProfilingLevel,
  listProfileEntries,
  profileCollectionInfo,
  setProfilingLevel,
  tailProfileEntries,
  type ProfileCollectionInfo,
  type ProfileTail,
} from './profiler/profiler';
export {
  addMember,
  applyReconfig,
  planReconfig,
  removeMember,
  updateMember,
  type ApplyOptions,
} from './replication/reconfig';
export { freeze, initiate, stepDown } from './replication/operations';
export {
  getReplicaSetConfig,
  getReplicaSetStatus,
  getSelfHost,
  isReplicaSet,
} from './replication/status';
export * from './sharding/index';
export { dropCollectionIfExists, type CollectionRef } from './copy/rename';
export { mergeCollection, type MergeCounts, type MergeOptions } from './copy/upsert-writer';
export { serverIdentity } from './copy/identity';
