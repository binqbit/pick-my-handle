/**
 * Back-compat shim: the agent connection is now a single shared socket owned by
 * AgentProvider. Existing imports of `useAgent` keep working unchanged.
 */
export { useAgent, AgentProvider } from './AgentProvider.js';
export type { AgentStatus } from './AgentProvider.js';
