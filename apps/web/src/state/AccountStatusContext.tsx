import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { initialStatusDetail, nodeStatusToRegistration } from '@pmh/core';
import type { AccountStatus, AgentToUi, PipelineNodeView, StatusDetail } from '@pmh/core';
import { useAgent } from '../agent/AgentProvider.js';
import { deriveSecurityStatus, guidanceFor } from '../stages/security/guidance.js';
import type { SecurityChecklistState } from './SecurityChecklistContext.js';
import { ACCOUNT_STATUS_STORAGE_KEY, onStateReset } from './resetBus.js';

/** Agent-reported statuses per account (viewKey). Only `brandSetup` comes from the agent. */
export type AccountStatusMap = Record<string, Partial<Pick<AccountStatus, 'brandSetup'>>>;

/**
 * Pure reducer: applies one agent event. Only a `status` event of kind
 * `brandSetup` changes anything, and only `[service].brandSetup`. Every other
 * event returns the same map reference.
 */
export function applyStatusEvent(
  map: AccountStatusMap,
  e: AgentToUi,
  now: number = Date.now(),
): AccountStatusMap {
  if (e.type !== 'status' || e.kind !== 'brandSetup') return map;
  const detail: StatusDetail = { value: e.value, source: e.source, updatedAt: now };
  return { ...map, [e.service]: { ...map[e.service], brandSetup: detail } };
}

const BROWSER_SOURCE = { kind: 'platform', via: 'browser' } as const;

/**
 * The three independent statuses of one account: `registration` from the node,
 * `brandSetup` from agent events, `securitySetup` from the manual checklist.
 */
export function accountStatuses(
  node: PipelineNodeView,
  agentMap: AccountStatusMap,
  security: SecurityChecklistState,
  now: number = Date.now(),
): AccountStatus {
  return {
    registration: {
      value: nodeStatusToRegistration(node.status),
      source: BROWSER_SOURCE,
      updatedAt: now,
    },
    brandSetup: agentMap[node.viewKey]?.brandSetup ?? initialStatusDetail(BROWSER_SOURCE, now),
    securitySetup: deriveSecurityStatus(
      guidanceFor(node.viewKey, node.kind),
      security[node.viewKey],
      now,
    ),
  };
}

function load(): AccountStatusMap {
  try {
    const raw = localStorage.getItem(ACCOUNT_STATUS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as AccountStatusMap;
  } catch {
    return {};
  }
}

interface AccountStatusValue {
  statuses: AccountStatusMap;
}

const DEFAULT_VALUE: AccountStatusValue = { statuses: {} };

const AccountStatusContext = createContext<AccountStatusValue>(DEFAULT_VALUE);

/**
 * Keeps `brandSetup` statuses from agent `status` events and persists them, so a
 * reload shows the last known state. It never resumes a Brand run by itself.
 * Must be mounted inside `AgentProvider`.
 */
export function AccountStatusProvider({ children }: { children: ReactNode }) {
  const [statuses, setStatuses] = useState<AccountStatusMap>(load);

  const onEvent = useCallback((e: AgentToUi) => {
    if (e.type === 'status') setStatuses((prev) => applyStatusEvent(prev, e));
  }, []);
  useAgent(onEvent);

  useEffect(() => {
    try {
      localStorage.setItem(ACCOUNT_STATUS_STORAGE_KEY, JSON.stringify(statuses));
    } catch {
      /* storage may be unavailable; non-fatal */
    }
  }, [statuses]);

  // LaunchContext.reset() clears this store too.
  useEffect(() => onStateReset(() => setStatuses({})), []);

  const value = useMemo<AccountStatusValue>(() => ({ statuses }), [statuses]);
  return <AccountStatusContext.Provider value={value}>{children}</AccountStatusContext.Provider>;
}

/** Agent-reported account statuses. Outside a provider this returns an empty map. */
export function useAccountStatuses(): AccountStatusValue {
  return useContext(AccountStatusContext);
}
