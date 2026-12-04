import { forwardRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import type { InputKind } from '@pmh/core';
import { StageHeader } from '../../ui/StageHeader.js';
import { Button } from '../../ui/Button.js';
import { Badge } from '../../ui/Badge.js';
import { Icon, type SigilId } from '../../ui/icons/index.js';
import { cx } from '../../ui/cx.js';
import { Candle, RotatingPrompts } from './Candle.js';

/** How the current input is read, shown in the morphing interpretation chip. */
export type Interpretation = InputKind | null;

interface InterpretationMeta {
  icon: SigilId;
  label: string;
}

const INTERPRETATION_META: Record<InputKind, InterpretationMeta> = {
  username: { icon: 'search', label: 'a username — checked directly' },
  brandName: { icon: 'lantern', label: 'a brand name — combined / dashed variants' },
  description: { icon: 'agent', label: 'a brand description — the agent suggests handles' },
};

const INTERPRETATION_ORDER: InputKind[] = ['username', 'brandName', 'description'];

export interface SearchHeroProps {
  /** `hero` = full idle hero; `compact` = the slim bar shown while/after summoning. */
  mode: 'hero' | 'compact';
  value: string;
  onValueChange: (next: string) => void;
  onSubmit: () => void;
  running: boolean;
  suggesting: boolean;
  /** How the current input is interpreted (drives the morphing chip). Hidden in compact mode. */
  interpretation: Interpretation;
  /** Rotating-prompt index (idle hero only). */
  promptIndex: number;
  /** Online/offline status line under the title. */
  statusLine: ReactNode;
}

/**
 * The Search hero. In `hero` mode it is the centred candle-lit summoning panel
 * (Display title, rotating prompts, a 56px mono input with a centre-growing
 * underline, and the morphing interpretation chip). On submit the page switches
 * `mode` to `compact`, which collapses the same elements into a slim bar through
 * a FLIP/transform (see search.css), dims the candle to an ember, and spins a
 * rune ring around the input while `running`.
 *
 * The text and input render immediately (no dependency on fonts or the
 * atmosphere engine), so the field is focusable and accepts keystrokes right away.
 */
export const SearchHero = forwardRef<HTMLInputElement, SearchHeroProps>(function SearchHero(
  {
    mode,
    value,
    onValueChange,
    onSubmit,
    running,
    suggesting,
    interpretation,
    promptIndex,
    statusLine,
  },
  inputRef,
) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') onSubmit();
  };

  // Active index drives the chip's slide; keep the last meaningful one so the
  // chip can morph (slide) rather than appear/disappear between kinds.
  const activeIndex = interpretation ? INTERPRETATION_ORDER.indexOf(interpretation) : -1;

  return (
    <section
      className={cx('search-hero', `search-hero--${mode}`)}
      data-mode={mode}
      data-running={running || undefined}
    >
      {mode === 'hero' && <Candle variant="lit" />}

      <div className="search-hero__head">
        <StageHeader
          stage="search"
          title="Summon your handle"
          subtitle={statusLine}
          className="search-hero__header"
        />
        {mode === 'hero' && <RotatingPrompts index={promptIndex} />}
      </div>

      <div className="search-hero__bar">
        {mode === 'compact' && <Candle variant="ember" className="search-hero__ember" />}
        <div className="search-hero__field" data-running={running || undefined}>
          {running && (
            <span className="search-hero__runes" aria-hidden="true">
              <Icon name="seal" size="100%" className="search-hero__rune-ring" />
            </span>
          )}
          <input
            ref={inputRef}
            className="search-hero__input pmh-input"
            value={value}
            placeholder="a username, a brand name, or describe your brand…"
            aria-label="Handle, brand name, or description"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onValueChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <span className="search-hero__underline" aria-hidden="true" />
        </div>
        <Button
          variant="primary"
          size="lg"
          className="search-hero__go"
          loading={running || suggesting}
          onClick={onSubmit}
        >
          {running ? 'Summoning…' : suggesting ? 'Thinking…' : 'Summon'}
        </Button>
      </div>

      {mode === 'hero' && (
        <div
          className="search-hero__interp"
          data-visible={interpretation != null || undefined}
          style={{ '--interp-i': activeIndex } as CSSProperties}
        >
          <span
            className="search-hero__chip"
            data-kind={interpretation ?? undefined}
            aria-live="polite"
          >
            {interpretation ? (
              <>
                <Icon
                  name={INTERPRETATION_META[interpretation].icon}
                  size={16}
                  className="search-hero__chip-icon"
                />
                <span className="search-hero__chip-label">
                  Looks like {INTERPRETATION_META[interpretation].label}
                </span>
                <Badge kind="category" className="search-hero__chip-kind">
                  {interpretation}
                </Badge>
              </>
            ) : (
              <span className="search-hero__chip-label">Type to see how we read it.</span>
            )}
          </span>
        </div>
      )}
    </section>
  );
});
