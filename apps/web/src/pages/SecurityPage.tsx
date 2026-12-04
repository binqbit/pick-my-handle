import { useMemo } from 'react';
import { useLiveRegion } from '../a11y/useLiveRegion.js';
import { usePageTransition } from '../motion/usePageTransition.js';
import { usePipelineStatus } from '../state/PipelineStatusContext.js';
import { useSecurityChecklist } from '../state/SecurityChecklistContext.js';
import {
  deriveSecurityStatus,
  guidanceFor,
  securityProgress,
} from '../stages/security/guidance.js';
import type { SecurityItemId } from '../stages/security/guidance.js';
import { Badge, Card, Checkbox, StageEmpty, StageHeader } from '../ui';

const STATUS_LABEL = {
  notStarted: 'Не розпочато',
  inProgress: 'Виконується',
  needsHuman: 'Потрібна ваша участь',
  done: 'Готово',
  failed: 'Не вдалося',
} as const;

/**
 * Security stage: a manual checklist per registered account. The agent is never
 * started here; settings links are opened by the user in a new tab.
 */
export function SecurityPage() {
  const navigate = usePageTransition();
  const { nodes } = usePipelineStatus();
  const { checklist, setChecked } = useSecurityChecklist();
  const live = useLiveRegion();

  const accounts = useMemo(() => nodes.filter((n) => n.status === 'done'), [nodes]);

  if (accounts.length === 0) {
    return (
      <div className="security-stage">
        <StageHeader stage="security" title="Безпека" />
        <StageEmpty
          variant="locked"
          stage="security"
          title="Спершу зареєструйте акаунти"
          text="Рекомендації з безпеки з'являться для кожного зареєстрованого акаунта."
          action={{ label: 'Перейти до реєстрації', onClick: () => navigate('/launch') }}
        />
      </div>
    );
  }

  return (
    <div className="security-stage">
      <StageHeader
        stage="security"
        title="Безпека"
        subtitle="Чекліст для ручного виконання. Агент не змінює налаштування безпеки: позначайте пункти самі, коли виконаєте їх."
      />
      <div {...live.regionProps} />
      <ul
        className="security-list"
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--s-4)' }}
      >
        {accounts.map((n) => {
          const guidance = guidanceFor(n.viewKey, n.kind);
          const checked = checklist[n.viewKey];
          const { done, total } = securityProgress(guidance, checked);
          const status = deriveSecurityStatus(guidance, checked, 0).value;
          const toggle = (id: SecurityItemId, value: boolean, title: string) => {
            setChecked(n.viewKey, id, value);
            const next = done + (value ? 1 : -1);
            live.announce(
              `${n.displayName}: ${title}, ${value ? 'виконано' : 'знято'}. Прогрес ${next} з ${total}.`,
            );
          };
          return (
            <Card as="li" key={n.nodeId} className="security-account" data-security-status={status}>
              <div
                className="security-account__head"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 'var(--s-3)',
                  alignItems: 'center',
                }}
              >
                <h2 style={{ margin: 0 }}>{n.displayName}</h2>
                <Badge kind="category" data-value={status}>
                  {STATUS_LABEL[status]}
                </Badge>
                <span className="security-account__progress">{`${done} з ${total}`}</span>
                {guidance.settingsUrl && (
                  <a
                    className="security-account__settings"
                    href={guidance.settingsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ marginInlineStart: 'auto' }}
                  >
                    Відкрити налаштування безпеки
                  </a>
                )}
              </div>
              <ul
                style={{
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                  display: 'grid',
                  gap: 'var(--s-2)',
                }}
              >
                {guidance.items.map((item) => (
                  <li key={item.id}>
                    <Checkbox
                      label={item.required ? item.title : `${item.title} (за бажанням)`}
                      description={item.hint}
                      checked={checked?.[item.id] === true}
                      onChange={(e) => toggle(item.id, e.target.checked, item.title)}
                    />
                  </li>
                ))}
              </ul>
            </Card>
          );
        })}
      </ul>
    </div>
  );
}
