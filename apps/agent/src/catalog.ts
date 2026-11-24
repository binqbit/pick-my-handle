// The service catalog and mock provider live in @pmh/core as the single source
// of truth. Re-export for convenience within the agent.
export { SERVICES, DEFAULT_SELECTION, getService, MockServiceProvider } from '@pmh/core';
