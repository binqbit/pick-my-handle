// The comprehensive catalog lives in @pmh/core (single source of truth).
// Re-export the pieces the agent uses, aliasing getService -> findService.
export {
  SERVICE_CATALOG,
  getService,
  getService as findService,
  publiclyCheckableServices,
  DEFAULT_SELECTION,
  profileUrl,
  MockServiceProvider,
} from '@pmh/core';
