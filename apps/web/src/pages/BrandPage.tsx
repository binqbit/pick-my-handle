import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  BRAND_DESCRIPTION_MAX,
  BRAND_LINKS_MAX,
  normalizeLinks,
  validateBrandInput,
} from '@pmh/core';
import type { AgentToUi, BrandAvatar, StatusValue } from '@pmh/core';
import { useAgent } from '../agent/useAgent.js';
import { usePageTransition } from '../motion/usePageTransition.js';
import { Reveal } from '../motion/primitives';
import { useAccountStatuses } from '../state/AccountStatusContext.js';
import { buildStartBrandSetup, useBrandDraft } from '../state/BrandDraftContext.js';
import { useLaunch } from '../state/LaunchContext.js';
import { usePipelineStatus } from '../state/PipelineStatusContext.js';
import { Badge, Button, Card, Checkbox, Input, StageEmpty, StageHeader, Textarea } from '../ui';
import '../stages/brand/brand.css';

/** The canvas/avatar logic is loaded on demand, only when this stage is open. */
type AvatarModule = typeof import('../stages/brand/avatar.js');

const STATUS_LABEL: Record<StatusValue, string> = {
  notStarted: 'Not started',
  inProgress: 'In progress',
  needsHuman: 'Needs your help',
  done: 'Done',
  failed: 'Failed',
};

const BRAND_TASK_PREFIX = 'brand:';

/** Maps a core validation problem ("field: message") to a user-facing message. */
function localize(problem: string): { field: 'description' | 'links' | 'other'; text: string } {
  if (problem.startsWith('description:')) {
    return {
      field: 'description',
      text: problem.includes('empty')
        ? 'Describe the brand: this field cannot be empty.'
        : `Description is too long: at most ${BRAND_DESCRIPTION_MAX} characters.`,
    };
  }
  if (problem.startsWith('links:')) {
    if (problem.includes('at most')) {
      return { field: 'links', text: `Too many links: at most ${BRAND_LINKS_MAX}.` };
    }
    const bad = problem.replace(/^links: not an allowed link: /, '');
    return {
      field: 'links',
      text: `Link "${bad}" is not allowed. Only http(s) links without a username or password, up to 2048 characters.`,
    };
  }
  return { field: 'other', text: 'Check the entered data.' };
}

function parseLinks(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

interface HumanRequest {
  instructions: string;
}

/**
 * Brand stage: description, links and avatar for every registered account.
 * The agent fills the public profile fields; this page only collects the input,
 * previews the avatar for approval and shows per-account progress.
 */
export function BrandPage() {
  const navigate = usePageTransition();
  const launch = useLaunch();
  const brand = useBrandDraft();
  const { statuses } = useAccountStatuses();
  const { nodes } = usePipelineStatus();
  const { status: agentStatus, send } = useAgent();

  const handle = launch.plan?.name ?? launch.handle;
  const { draft, avatarImage } = brand;

  const accounts = useMemo(() => nodes.filter((n) => n.status === 'done'), [nodes]);

  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [linksText, setLinksText] = useState(() => draft.links.join('\n'));
  const [descTouched, setDescTouched] = useState(false);
  const [actions, setActions] = useState<Record<string, string>>({});
  const [human, setHuman] = useState<Record<string, HumanRequest>>({});
  const [runError, setRunError] = useState<string | null>(null);

  // ── Live agent events ────────────────────────────────────────────────
  // Resync the pipeline on mount so a reloaded UI sees the nodes. Never resumes a run.
  useEffect(() => {
    send({ type: 'pipelineSync' });
  }, [send]);

  const onEvent = useCallback(
    (e: AgentToUi) => {
      if (e.type === 'agentReady') {
        send({ type: 'pipelineSync' });
        return;
      }
      if (e.type === 'currentAction' && e.taskId.startsWith(BRAND_TASK_PREFIX)) {
        const key = e.taskId.slice(BRAND_TASK_PREFIX.length);
        setActions((a) => ({ ...a, [key]: e.description }));
      } else if (e.type === 'needsHuman' && e.taskId.startsWith(BRAND_TASK_PREFIX)) {
        const key = e.taskId.slice(BRAND_TASK_PREFIX.length);
        setHuman((h) => ({ ...h, [key]: { instructions: e.instructions } }));
      } else if (e.type === 'status' && e.kind === 'brandSetup') {
        if (e.value !== 'needsHuman') {
          setHuman((h) => {
            if (!(e.service in h)) return h;
            const { [e.service]: _drop, ...rest } = h;
            return rest;
          });
        }
        if (e.value === 'done' || e.value === 'failed') {
          setActions((a) => {
            if (!(e.service in a)) return a;
            const { [e.service]: _drop, ...rest } = a;
            return rest;
          });
        }
      } else if (e.type === 'error' && e.taskId.startsWith('brand')) {
        if (e.taskId.startsWith(BRAND_TASK_PREFIX)) {
          const key = e.taskId.slice(BRAND_TASK_PREFIX.length);
          setActions((a) => ({ ...a, [key]: `Error: ${e.reason}` }));
        } else {
          setRunError(e.reason);
        }
      }
    },
    [send],
  );
  useAgent(onEvent);

  // ── Avatar ───────────────────────────────────────────────────────────
  const [avatarMod, setAvatarMod] = useState<AvatarModule | null>(null);
  const [variant, setVariant] = useState(0);
  const [customUrl, setCustomUrl] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const avatarToken = useRef(0);
  const restored = useRef(false);

  useEffect(() => {
    let live = true;
    void import('../stages/brand/avatar.js').then((m) => {
      if (live) setAvatarMod(m);
    });
    return () => {
      live = false;
    };
  }, []);

  /** Revokes the object URL of a replaced or discarded custom preview. */
  const releaseUrl = useCallback(() => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setCustomUrl(null);
  }, []);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      avatarToken.current++;
    },
    [],
  );

  const applyGenerated = async (
    variantNo: number,
    spec?: import('../stages/brand/avatar.js').AvatarSpec,
    keepAccepted = false,
  ) => {
    if (!avatarMod) return;
    const token = ++avatarToken.current;
    releaseUrl();
    setAvatarError(null);
    const next = spec ?? avatarMod.generateAvatarSpec(handle, variantNo);
    brand.setAvatar({ mode: 'generated', spec: next }, null);
    try {
      const image: BrandAvatar = await avatarMod.rasterizeAvatar(avatarMod.avatarSvg(next));
      if (token !== avatarToken.current) return;
      brand.setAvatar({ mode: 'generated', spec: next }, image);
      if (keepAccepted) brand.setAvatarAccepted(true);
    } catch {
      if (token === avatarToken.current)
        setAvatarError('Could not prepare the avatar. Try another variant.');
    }
  };

  // After a reload the generated spec is restored from storage; rebuild its image once.
  useEffect(() => {
    if (!avatarMod || restored.current) return;
    restored.current = true;
    if (draft.avatar.mode === 'generated' && !avatarImage) {
      void applyGenerated(0, draft.avatar.spec, draft.avatarAccepted);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avatarMod]);

  const chooseMode = (mode: 'none' | 'generated' | 'custom') => {
    if (mode === draft.avatar.mode) return;
    setAvatarError(null);
    if (mode === 'generated') {
      void applyGenerated(variant);
      return;
    }
    avatarToken.current++;
    releaseUrl();
    brand.setAvatar(mode === 'custom' ? { mode: 'custom' } : { mode: 'none' }, null);
  };

  const anotherVariant = () => {
    const next = variant + 1;
    setVariant(next);
    void applyGenerated(next);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = avatarMod?.validateAvatarFile(file) ?? null;
    if (problem) {
      setAvatarError(problem);
      return;
    }
    setAvatarError(null);
    const token = ++avatarToken.current;
    releaseUrl();
    const url = URL.createObjectURL(file);
    urlRef.current = url;
    setCustomUrl(url);
    try {
      const dataBase64 = await readAsBase64(file);
      if (token !== avatarToken.current) return;
      brand.setAvatar(
        { mode: 'custom' },
        { mime: file.type as BrandAvatar['mime'], dataBase64, source: 'custom' },
      );
    } catch {
      if (token === avatarToken.current) setAvatarError('Could not read the file.');
    }
  };

  // ── Validation ───────────────────────────────────────────────────────
  const problems = useMemo(
    () => validateBrandInput({ description: draft.description, links: draft.links }).map(localize),
    [draft.description, draft.links],
  );
  const descIssue = problems.find((p) => p.field === 'description')?.text;
  const linksIssue = problems.find((p) => p.field === 'links')?.text;
  const showDescIssue = descIssue !== undefined && (descTouched || draft.description.length > 0);

  const avatarReady =
    draft.avatar.mode === 'none' || (draft.avatarAccepted && avatarImage !== null);
  const selected = accounts.filter((n) => !excluded.has(n.viewKey)).map((n) => n.viewKey);
  const online = agentStatus === 'online';
  const canStart = online && problems.length === 0 && avatarReady;

  const start = (viewKeys: string[]) => {
    if (!canStart || viewKeys.length === 0) return;
    setRunError(null);
    send(
      buildStartBrandSetup(
        handle,
        { ...draft, links: normalizeLinks(draft.links) },
        viewKeys,
        avatarImage,
      ),
    );
  };

  const toggle = (key: string, checked: boolean) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(key);
      else next.add(key);
      return next;
    });

  const finishHuman = (key: string) => {
    send({ type: 'userCompleted', taskId: `${BRAND_TASK_PREFIX}${key}` });
    setHuman((h) => {
      const { [key]: _drop, ...rest } = h;
      return rest;
    });
  };
  const stop = (key: string) => send({ type: 'abort', taskId: `${BRAND_TASK_PREFIX}${key}` });

  if (accounts.length === 0) {
    return (
      <div className="brand-stage">
        <StageHeader stage="brand" title="Brand" />
        <StageEmpty
          variant="locked"
          stage="brand"
          title="Register accounts first"
          text="Brand setup applies to accounts that are already registered. Finish at least one registration."
          action={{ label: 'Go to registration', onClick: () => navigate('/launch') }}
        />
      </div>
    );
  }

  const mode = draft.avatar.mode;
  const previewSrc =
    draft.avatar.mode === 'generated' && avatarMod
      ? svgDataUrl(avatarMod.avatarSvg(draft.avatar.spec))
      : mode === 'custom'
        ? customUrl
        : null;

  const startReason = !online
    ? 'The agent is not connected.'
    : problems.length > 0
      ? 'Fix the errors in the form.'
      : !avatarReady
        ? 'Approve the avatar or choose "No avatar".'
        : selected.length === 0
          ? 'Select at least one account.'
          : null;

  return (
    <div className="brand-stage">
      <StageHeader
        stage="brand"
        title="Brand"
        subtitle="The agent fills in the name, description, links and avatar on the profiles of your registered accounts. Passwords and account security are not changed."
      />

      {!online && (
        <p className="brand-warning" role="alert">
          The agent is not connected. You can edit the form, but starting is unavailable until the
          agent comes online.
        </p>
      )}

      <Reveal as="section" className="brand-form" aria-label="Brand details">
        <Input
          label="Profile name (optional)"
          value={draft.displayName}
          onChange={(e) => brand.setDisplayName(e.target.value)}
          autoComplete="off"
        />
        <Textarea
          label="Description"
          value={draft.description}
          rows={4}
          onChange={(e) => brand.setDescription(e.target.value)}
          onBlur={() => setDescTouched(true)}
          status={showDescIssue ? 'invalid' : 'none'}
          hint={showDescIssue ? descIssue : undefined}
          counter={`${draft.description.trim().length} / ${BRAND_DESCRIPTION_MAX}`}
          required
        />
        <Textarea
          label="Links (one per line)"
          value={linksText}
          rows={3}
          mono
          onChange={(e) => {
            setLinksText(e.target.value);
            brand.setLinks(parseLinks(e.target.value));
          }}
          status={linksIssue ? 'invalid' : 'none'}
          hint={linksIssue ?? `Up to ${BRAND_LINKS_MAX} links, http(s) only.`}
        />

        <fieldset className="brand-avatar">
          <legend>Avatar</legend>
          <div className="brand-avatar__modes">
            {(
              [
                ['generated', 'Generate'],
                ['custom', 'Upload'],
                ['none', 'No avatar'],
              ] as const
            ).map(([value, text]) => (
              <label key={value} className="brand-avatar__mode">
                <input
                  type="radio"
                  name="brand-avatar-mode"
                  checked={mode === value}
                  onChange={() => chooseMode(value)}
                />
                <span>{text}</span>
              </label>
            ))}
          </div>

          {mode === 'generated' && (
            <Button variant="secondary" size="sm" onClick={anotherVariant} disabled={!avatarMod}>
              Another variant
            </Button>
          )}
          {mode === 'custom' && (
            <div className="brand-avatar__file">
              <label htmlFor="brand-avatar-file">PNG or JPEG file, up to 512 KiB</label>
              <input
                id="brand-avatar-file"
                type="file"
                accept="image/png,image/jpeg"
                onChange={(e) => void onFile(e)}
                aria-describedby={avatarError ? 'brand-avatar-error' : undefined}
                aria-invalid={avatarError ? true : undefined}
              />
            </div>
          )}

          {previewSrc && (
            <img
              className="brand-avatar__preview"
              src={previewSrc}
              alt="Avatar preview"
              width={128}
              height={128}
            />
          )}
          {avatarError && (
            <p className="brand-avatar__error" id="brand-avatar-error" role="alert">
              {avatarError}
            </p>
          )}
          {mode !== 'none' && (
            <Checkbox
              label="I approve this avatar"
              description="The agent uploads it only after you approve it."
              checked={draft.avatarAccepted}
              disabled={avatarImage === null}
              onChange={(e) => brand.setAvatarAccepted(e.target.checked)}
            />
          )}
        </fieldset>
      </Reveal>

      <section className="brand-accounts" aria-label="Accounts">
        <h2 className="brand-accounts__title">Accounts</h2>
        <ul className="brand-accounts__list">
          {accounts.map((n) => {
            const value = statuses[n.viewKey]?.brandSetup?.value ?? 'notStarted';
            const req = human[n.viewKey];
            const action = actions[n.viewKey];
            const busy = value === 'inProgress' || value === 'needsHuman';
            return (
              <Card as="li" key={n.nodeId} className="brand-account" data-brand-status={value}>
                <Checkbox
                  label={n.displayName}
                  checked={!excluded.has(n.viewKey)}
                  onChange={(e) => toggle(n.viewKey, e.target.checked)}
                />
                <Badge kind="category" data-value={value}>
                  {STATUS_LABEL[value]}
                </Badge>
                {action && <p className="brand-account__action">{action}</p>}
                {req && <p className="brand-account__human">{req.instructions}</p>}
                <div className="brand-account__buttons">
                  {req && (
                    <Button size="sm" onClick={() => finishHuman(n.viewKey)}>
                      Done
                    </Button>
                  )}
                  {busy && (
                    <Button size="sm" variant="ghost" onClick={() => stop(n.viewKey)}>
                      Stop
                    </Button>
                  )}
                  {value === 'failed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!canStart}
                      onClick={() => start([n.viewKey])}
                    >
                      Retry
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </ul>
      </section>

      {runError && (
        <p className="brand-warning" role="alert">
          Could not start: {runError}
        </p>
      )}

      <div className="brand-actions">
        <Button
          icon="brand"
          disabled={!canStart || selected.length === 0}
          aria-describedby={startReason ? 'brand-start-reason' : undefined}
          onClick={() => start(selected)}
        >
          Start brand setup
        </Button>
        {startReason && (
          <p className="brand-actions__reason" id="brand-start-reason">
            {startReason}
          </p>
        )}
      </div>
    </div>
  );
}
