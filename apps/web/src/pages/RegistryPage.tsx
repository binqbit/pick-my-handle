import { useEffect, useMemo, useRef, useState } from 'react';
import type { StatusValue } from '@pmh/core';
import { useLaunch } from '../state/LaunchContext.js';
import { accountStatuses, useAccountStatuses } from '../state/AccountStatusContext.js';
import { usePipelineStatus } from '../state/PipelineStatusContext.js';
import { useSecurityChecklist } from '../state/SecurityChecklistContext.js';
import { deriveSecurityStatus, guidanceFor } from '../stages/security/guidance.js';
import { buildSafeRegistry } from '../stages/registry/safeRegistry.js';
import type { RegistryStatuses } from '../stages/registry/safeRegistry.js';
import type { SigilId } from '../ui/icons/sigils';
import { Reveal, Stagger } from '../motion/primitives';
import { Button, Icon, Popover, StageEmpty, StageHeader, VaultItem, useToast } from '../ui';
import '../stages/registry/registry.css';

const STATUS_KINDS = [
  { kind: 'registration', label: 'Registration' },
  { kind: 'brandSetup', label: 'Brand' },
  { kind: 'securitySetup', label: 'Security' },
] as const;

const STATUS_META: Record<StatusValue, { text: string; icon: SigilId }> = {
  notStarted: { text: 'Not started', icon: 'seal' },
  inProgress: { text: 'In progress', icon: 'cauldron' },
  needsHuman: { text: 'Needs you', icon: 'warn' },
  done: { text: 'Done', icon: 'check' },
  failed: { text: 'Failed', icon: 'skull' },
};

/** Upper bound for the "vault clicks shut" animation; the CSS runs shorter. */
export const VAULT_SHUT_MS = 1400;

const SUBTITLE = (
  <>
    Accounts prepared this session. The <strong>safe registry</strong> never contains a password —
    only a reference. The agent-generated passwords are shown once below; save them to your password
    manager, then export. They are held in memory only and disappear on reload.
  </>
);

/**
 * Accounts registry — review and export the accounts created this session.
 *
 * Two exports:
 *  - "Registry (safe)": service, handle, URL, and a password-manager *reference*
 *    only — NEVER a plaintext password. Safe to keep / commit.
 *  - "Credentials (one-time)": the agent-generated login+password pairs, held in
 *    memory only this session. Save them to your password manager, then they
 *    vanish on reload. Shown only when the agent generated credentials.
 */
export function RegistryPage() {
  const launch = useLaunch();
  const toast = useToast();
  // Bumped on each successful export; keys a one-shot "vault clicks shut" element.
  const [shut, setShut] = useState(0);
  const shutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handle = launch.plan?.name ?? launch.handle;
  const creds = launch.credentials;
  const { nodes } = usePipelineStatus();
  const { statuses: agentStatuses } = useAccountStatuses();
  const { checklist } = useSecurityChecklist();

  // Safe registry rows derived from the confirmed plan (no secrets).
  const rows = useMemo(() => {
    const plan = launch.plan;
    if (!plan) return [];
    return plan.services
      .filter((s) => s.willAttempt)
      .map((s) => {
        const isDomain = s.service.startsWith('domain:');
        const label = isDomain ? `${plan.name}.${s.service.slice(7)}` : s.service;
        const cred = creds.find((c) => c.viewKey === s.service);
        const node = nodes.find((n) => n.viewKey === s.service);
        let statuses: RegistryStatuses;
        if (node) {
          const a = accountStatuses(node, agentStatuses, checklist);
          statuses = {
            registration: a.registration.value,
            brandSetup: a.brandSetup.value,
            securitySetup: a.securitySetup.value,
          };
        } else {
          statuses = {
            registration: 'notStarted',
            brandSetup: agentStatuses[s.service]?.brandSetup?.value ?? 'notStarted',
            securitySetup: deriveSecurityStatus(
              guidanceFor(s.service, 'service'),
              checklist[s.service],
              0,
            ).value,
          };
        }
        return {
          service: s.service,
          label,
          login: cred?.login ?? plan.name,
          hasPassword: Boolean(cred?.password),
          statuses,
        };
      });
  }, [launch.plan, creds, nodes, agentStatuses, checklist]);

  useEffect(
    () => () => {
      if (shutTimer.current) clearTimeout(shutTimer.current);
    },
    [],
  );

  /** Runs one export; plays the vault-shut animation only if it succeeded. */
  const runExport = (what: string, fn: () => void) => {
    try {
      fn();
    } catch {
      toast.show({
        kind: 'error',
        title: 'Export failed',
        message: `The ${what} could not be downloaded. Try again.`,
      });
      return;
    }
    setShut((n) => n + 1);
    if (shutTimer.current) clearTimeout(shutTimer.current);
    shutTimer.current = setTimeout(() => setShut(0), VAULT_SHUT_MS);
    toast.show({ kind: 'success', title: 'Exported', message: `The ${what} was downloaded.` });
  };

  const exportSafe = () =>
    runExport('registry', () => {
      // Reference only — the real secret lives in the password manager.
      const payload = buildSafeRegistry(handle, rows, new Date());
      download(`${handle || 'registry'}.registry.json`, JSON.stringify(payload, null, 2));
    });

  const exportCredentials = () =>
    runExport('credentials file', () => {
      const lines = ['service,login,password'];
      for (const c of creds) {
        lines.push([c.viewKey, c.login, c.password].map(csv).join(','));
      }
      download(`${handle || 'accounts'}.credentials.csv`, lines.join('\n'));
    });

  return (
    <div className="registry-stage">
      <StageHeader stage="registry" title="Accounts registry" subtitle={SUBTITLE} />

      {rows.length === 0 ? (
        <StageEmpty
          variant="empty"
          stage="registry"
          sigil="registry"
          className="registry-empty"
          title="Nothing to export yet"
          text="Confirm a plan and run the Register step; accounts appear here as the agent creates them."
        />
      ) : (
        <Reveal as="section" className="registry-book" aria-label="Accounts ledger">
          <div className="registry-actions">
            <Button variant="primary" icon="registry" onClick={exportSafe}>
              Export registry (safe)
            </Button>
            {creds.length > 0 && (
              <span className="registry-actions__secret">
                <Button variant="secondary" icon="key" onClick={exportCredentials}>
                  Export credentials ({creds.length})
                </Button>
                <Popover
                  label="About the credentials export"
                  placement="bottom-end"
                  panelClassName="registry-warning"
                  trigger={
                    <button
                      type="button"
                      className="registry-shield"
                      aria-label="Credentials export contains secrets"
                    >
                      <Icon name="security" size={20} />
                    </button>
                  }
                >
                  <p className="registry-warning__head">
                    <Icon name="warn" size={18} /> Contains plaintext passwords
                  </p>
                  <p className="registry-warning__text">
                    The agent-generated login+password pairs, held in memory only this session. Save
                    them to your password manager, then they vanish on reload.
                  </p>
                </Popover>
              </span>
            )}
            {shut > 0 && (
              <span
                key={shut}
                className="registry-shut"
                data-testid="vault-shut"
                aria-hidden="true"
              >
                <Icon name="lock" size={28} />
              </span>
            )}
          </div>

          <Stagger as="ol" className="registry-ledger">
            {rows.map((r) => {
              const cred = creds.find((c) => c.viewKey === r.service);
              return (
                <Reveal
                  as="li"
                  from="fade"
                  key={r.service}
                  className="registry-row"
                  data-credential={r.hasPassword || undefined}
                >
                  {r.hasPassword && (
                    <span className="registry-ribbon" aria-hidden="true">
                      <Icon name="key" size={14} />
                    </span>
                  )}
                  <VaultItem
                    className="registry-vault"
                    service={r.service}
                    displayName={r.label}
                    login={r.login}
                    password={cred?.password}
                  />
                  <ul className="registry-statuses" aria-label={`Statuses for ${r.label}`}>
                    {STATUS_KINDS.map(({ kind, label }) => {
                      const value = r.statuses[kind];
                      const meta = STATUS_META[value];
                      return (
                        <li
                          key={kind}
                          className="registry-status"
                          data-kind={kind}
                          data-value={value}
                        >
                          <Icon name={meta.icon} size={14} />
                          <span>{`${label}: ${meta.text}`}</span>
                        </li>
                      );
                    })}
                  </ul>
                </Reveal>
              );
            })}
          </Stagger>
        </Reveal>
      )}
    </div>
  );
}

/** CSV-escape a field (quote if it has a comma/quote/newline). */
function csv(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Trigger a client-side file download. */
function download(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
