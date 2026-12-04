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
  notStarted: 'Не розпочато',
  inProgress: 'Виконується',
  needsHuman: 'Потрібна ваша участь',
  done: 'Готово',
  failed: 'Не вдалося',
};

const BRAND_TASK_PREFIX = 'brand:';

/** Maps a core validation problem ("field: message") to a Ukrainian message. */
function localize(problem: string): { field: 'description' | 'links' | 'other'; text: string } {
  if (problem.startsWith('description:')) {
    return {
      field: 'description',
      text: problem.includes('empty')
        ? 'Опишіть бренд: поле не може бути порожнім.'
        : `Опис задовгий: не більше ${BRAND_DESCRIPTION_MAX} символів.`,
    };
  }
  if (problem.startsWith('links:')) {
    if (problem.includes('at most')) {
      return { field: 'links', text: `Забагато посилань: не більше ${BRAND_LINKS_MAX}.` };
    }
    const bad = problem.replace(/^links: not an allowed link: /, '');
    return {
      field: 'links',
      text: `Недопустиме посилання «${bad}». Дозволені лише http(s) без логіна й пароля, до 2048 символів.`,
    };
  }
  return { field: 'other', text: 'Перевірте введені дані.' };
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
    reader.onerror = () => reject(new Error('Не вдалося прочитати файл'));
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
          setActions((a) => ({ ...a, [key]: `Помилка: ${e.reason}` }));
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
        setAvatarError('Не вдалося підготувати аватар. Спробуйте інший варіант.');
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
      if (token === avatarToken.current) setAvatarError('Не вдалося прочитати файл.');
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
        <StageHeader stage="brand" title="Бренд" />
        <StageEmpty
          variant="locked"
          stage="brand"
          title="Спершу зареєструйте акаунти"
          text="Бренд налаштовується для вже зареєстрованих акаунтів. Завершіть хоча б одну реєстрацію."
          action={{ label: 'Перейти до реєстрації', onClick: () => navigate('/launch') }}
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
    ? 'Агент не підключений.'
    : problems.length > 0
      ? 'Виправте помилки у формі.'
      : !avatarReady
        ? 'Схваліть аватар або оберіть «Без аватара».'
        : selected.length === 0
          ? 'Оберіть хоча б один акаунт.'
          : null;

  return (
    <div className="brand-stage">
      <StageHeader
        stage="brand"
        title="Бренд"
        subtitle="Агент заповнить ім'я, опис, посилання та аватар у профілях зареєстрованих акаунтів. Паролі й безпека акаунтів не змінюються."
      />

      {!online && (
        <p className="brand-warning" role="alert">
          Агент не підключений. Форму можна редагувати, але запуск недоступний, доки агент не
          з'явиться в мережі.
        </p>
      )}

      <Reveal as="section" className="brand-form" aria-label="Дані бренду">
        <Input
          label="Ім'я профілю (необов'язково)"
          value={draft.displayName}
          onChange={(e) => brand.setDisplayName(e.target.value)}
          autoComplete="off"
        />
        <Textarea
          label="Опис"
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
          label="Посилання (по одному в рядок)"
          value={linksText}
          rows={3}
          mono
          onChange={(e) => {
            setLinksText(e.target.value);
            brand.setLinks(parseLinks(e.target.value));
          }}
          status={linksIssue ? 'invalid' : 'none'}
          hint={linksIssue ?? `До ${BRAND_LINKS_MAX} посилань, лише http(s).`}
        />

        <fieldset className="brand-avatar">
          <legend>Аватар</legend>
          <div className="brand-avatar__modes">
            {(
              [
                ['generated', 'Згенерувати'],
                ['custom', 'Завантажити'],
                ['none', 'Без аватара'],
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
              Інший варіант
            </Button>
          )}
          {mode === 'custom' && (
            <div className="brand-avatar__file">
              <label htmlFor="brand-avatar-file">Файл PNG або JPEG, до 512 КіБ</label>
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
              alt="Попередній перегляд аватара"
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
              label="Схвалюю цей аватар"
              description="Агент завантажить його лише після вашого схвалення."
              checked={draft.avatarAccepted}
              disabled={avatarImage === null}
              onChange={(e) => brand.setAvatarAccepted(e.target.checked)}
            />
          )}
        </fieldset>
      </Reveal>

      <section className="brand-accounts" aria-label="Акаунти">
        <h2 className="brand-accounts__title">Акаунти</h2>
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
                      Готово
                    </Button>
                  )}
                  {busy && (
                    <Button size="sm" variant="ghost" onClick={() => stop(n.viewKey)}>
                      Зупинити
                    </Button>
                  )}
                  {value === 'failed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!canStart}
                      onClick={() => start([n.viewKey])}
                    >
                      Повторити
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
          Помилка запуску: {runError}
        </p>
      )}

      <div className="brand-actions">
        <Button
          icon="brand"
          disabled={!canStart || selected.length === 0}
          aria-describedby={startReason ? 'brand-start-reason' : undefined}
          onClick={() => start(selected)}
        >
          Запустити Brand setup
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
