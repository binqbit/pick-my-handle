import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useMotion } from '../motion/MotionProvider';
import { Button } from './Button';
import { cx } from './cx';
import { Icon, SIGIL_PATHS } from './icons';
import { useToast } from './Toast';
import './VaultItem.css';

export interface VaultItemProps {
  /** Service key (e.g. `github`, `domain:com`). Used in accessible names when no `displayName` is given. */
  service: string;
  /** Human label for the row (e.g. `pick.com`). Defaults to `service`. */
  displayName?: string;
  /** Login / username. Not a secret; always shown. */
  login: string;
  /** Agent-generated password, held in memory only. Omit when there is none. */
  password?: string;
  className?: string;
}

/** A revealed password re-masks this long after the reveal unless "Keep visible" is on. */
export const VAULT_REVEAL_MS = 15_000;
/** How long the copy tick stays before morphing back to the copy icon. */
export const VAULT_COPIED_MS = 1500;
/** Fixed text exposed to assistive tech for every masked password. */
export const MASKED_AT_TEXT = 'password hidden';
/** Fixed bullet run, so the masked display never hints at the password length. */
const MASK = '••••••••••';

const RING_R = 9;
const RING_C = 2 * Math.PI * RING_R;
const [SHACKLE, ...LOCK_BODY] = SIGIL_PATHS.lock;

type CopyTarget = 'login' | 'password';

/**
 * One credential row in the registry vault. The password is masked by default;
 * revealing it opens the lock and starts a 15 s draining ring, after which the
 * value re-masks on its own unless the user chose "Keep visible". Copy buttons
 * write only their own value, only from a click / key press. The secret never
 * goes into storage, attributes, or the console.
 */
export function VaultItem({ service, displayName, login, password, className }: VaultItemProps) {
  const { reduced } = useMotion();
  const toast = useToast();
  const name = displayName ?? service;
  const hasPassword = typeof password === 'string' && password.length > 0;

  const [revealed, setRevealed] = useState(false);
  const [keep, setKeep] = useState(false);
  // Bumped on every reveal (and when "Keep visible" is turned off) to restart the timer and ring.
  const [epoch, setEpoch] = useState(0);
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Whole seconds left before re-mask; drives the reduced-motion countdown text.
  const [secondsLeft, setSecondsLeft] = useState(VAULT_REVEAL_MS / 1000);

  useEffect(() => {
    if (!revealed || keep) return;
    setSecondsLeft(VAULT_REVEAL_MS / 1000);
    const timer = setTimeout(() => setRevealed(false), VAULT_REVEAL_MS);
    const tick = reduced
      ? setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000)
      : null;
    return () => {
      clearTimeout(timer);
      if (tick) clearInterval(tick);
    };
  }, [revealed, keep, epoch, reduced]);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const toggleReveal = () => {
    if (revealed) {
      setRevealed(false);
      setKeep(false);
    } else {
      setRevealed(true);
      setEpoch((n) => n + 1);
    }
  };

  const toggleKeep = () => {
    // Turning "Keep visible" off restarts the full 15 s countdown.
    if (keep) setEpoch((n) => n + 1);
    setKeep(!keep);
  };

  const copy = useCallback(
    async (target: CopyTarget) => {
      const value = target === 'login' ? login : password;
      if (!value) return;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(value);
        setCopied(target);
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopied(null), VAULT_COPIED_MS);
      } catch {
        toast.show({
          kind: 'error',
          title: 'Copy failed',
          message: 'Copy blocked by the browser. Select and copy manually.',
        });
      }
    },
    [login, password, toast],
  );

  const ringStyle: CSSProperties = {
    strokeDasharray: RING_C,
    animationDuration: `${VAULT_REVEAL_MS}ms`,
  };

  return (
    <div className={cx('ui-vault', revealed && 'is-open', reduced && 'is-reduced', className)}>
      <div className="ui-vault__head">
        <svg
          className="ui-vault__lock"
          viewBox="0 0 24 24"
          width={28}
          height={28}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path className="ui-vault__shackle" d={SHACKLE} />
          {/* Static open shackle for reduced motion: cross-faded instead of swung. */}
          <path
            className="ui-vault__shackle-open"
            d={SHACKLE}
            transform="translate(0 -2.5) rotate(-28 16 11)"
          />
          {LOCK_BODY.map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
        <span className="ui-vault__name">{name}</span>
      </div>

      <div className="ui-vault__row">
        <span className="ui-vault__key">login</span>
        <span className="ui-vault__value">{login}</span>
        <CopyButton
          copied={copied === 'login'}
          label={`Copy login for ${name}`}
          onClick={() => void copy('login')}
        />
      </div>

      {hasPassword && (
        <div className="ui-vault__row">
          <span className="ui-vault__key">password</span>
          <span className="ui-vault__value ui-vault__secret">
            {revealed ? (
              password
            ) : (
              <>
                <span className="ui-vault__mask" aria-hidden="true">
                  {MASK}
                </span>
                <span className="ui-vault__sr">{MASKED_AT_TEXT}</span>
              </>
            )}
          </span>

          <span className="ui-vault__controls">
            {revealed && !keep && reduced && (
              <span className="ui-vault__countdown" aria-hidden="true">
                {secondsLeft}s
              </span>
            )}
            {revealed && !keep && !reduced && (
              <svg
                key={epoch}
                className="ui-vault__ring"
                viewBox="0 0 24 24"
                width={22}
                height={22}
                aria-hidden="true"
              >
                <circle className="ui-vault__ring-track" cx="12" cy="12" r={RING_R} />
                <circle
                  className="ui-vault__ring-fill"
                  cx="12"
                  cy="12"
                  r={RING_R}
                  style={ringStyle}
                  transform="rotate(-90 12 12)"
                />
              </svg>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon={revealed ? 'key' : 'lock'}
              aria-pressed={revealed}
              aria-label={`Reveal password for ${name}`}
              onClick={toggleReveal}
            >
              Reveal
            </Button>
            {revealed && (
              <Button variant="ghost" size="sm" aria-pressed={keep} onClick={toggleKeep}>
                Keep visible
              </Button>
            )}
            <CopyButton
              copied={copied === 'password'}
              label={`Copy password for ${name}`}
              onClick={() => void copy('password')}
            />
          </span>
        </div>
      )}

      <span className="ui-vault__sr" role="status" aria-live="polite">
        {copied ? `${copied === 'login' ? 'Login' : 'Password'} for ${name} copied` : ''}
      </span>
    </div>
  );
}

function CopyButton({
  copied,
  label,
  onClick,
}: {
  copied: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cx('ui-vault__copy', copied && 'is-copied')}
      aria-label={label}
      onClick={onClick}
    >
      <span className="ui-vault__copy-glyph ui-vault__copy-glyph--idle" aria-hidden="true">
        <CopyGlyph />
      </span>
      <span className="ui-vault__copy-glyph ui-vault__copy-glyph--done" aria-hidden="true">
        <Icon name="check" size={16} strokeWidth={2} />
      </span>
    </button>
  );
}

/** Two stacked sheets. Not a sigil, so drawn inline. */
function CopyGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
    </svg>
  );
}
