import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Presence } from '../motion/primitives/Presence';
import { useAnchoredPosition } from '../ui/useAnchoredPosition';
import './DatePicker.css';

/** Space between the field and the calendar. */
const POP_GAP = 6;

/**
 * A fully custom date picker styled to the app theme. The native
 * <input type="date"> popup is a system widget that can't be themed via CSS,
 * so we render our own calendar popover (month grid + month/year navigation).
 *
 * Value and onChange use ISO strings (YYYY-MM-DD) to match the rest of the app.
 */
interface DatePickerProps {
  value: string; // YYYY-MM-DD or ''
  onChange: (iso: string) => void;
  placeholder?: string;
  /** Latest selectable date (defaults to today). */
  max?: Date;
  /** Earliest selectable date. */
  min?: Date;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function toIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function parseIso(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
/** Monday-first weekday index (0=Mon … 6=Sun). */
function mondayIndex(d: Date): number {
  return (d.getDay() + 6) % 7;
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'Select date',
  max,
  min,
}: DatePickerProps) {
  const selected = useMemo(() => parseIso(value), [value]);
  const today = useMemo(() => new Date(), []);
  const maxDate = max ?? today;

  const [open, setOpen] = useState(false);
  const [view, setViewState] = useState<Date>(selected ?? maxDate);
  // Direction of the last month change, for the grid slide (presentation only).
  const [slide, setSlide] = useState<'next' | 'prev' | 'none'>('none');
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  // The calendar is portalled to <body> (fixed position) so a card's overflow,
  // isolation or transform can't clip it or stack it under the next card.
  const popRef = useRef<HTMLElement>(null);
  useAnchoredPosition(open, fieldRef, popRef, 'bottom', 'start', POP_GAP);

  const setView = (next: Date) => {
    const delta =
      (next.getFullYear() - view.getFullYear()) * 12 + (next.getMonth() - view.getMonth());
    setSlide(delta > 0 ? 'next' : delta < 0 ? 'prev' : 'none');
    setViewState(next);
  };

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const year = view.getFullYear();
  const month = view.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = mondayIndex(firstOfMonth);

  const cells: (Date | null)[] = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));

  const outOfRange = (d: Date) => (max ? d > maxDate : false) || (min ? d < min : false);

  const pick = (d: Date) => {
    onChange(toIso(d));
    setOpen(false);
  };

  // Year range for the dropdown: 120 years back up to maxDate's year.
  const maxYear = maxDate.getFullYear();
  const years = Array.from({ length: 120 }, (_, i) => maxYear - i);

  return (
    <div className="pmh-datepicker" ref={rootRef}>
      <button
        ref={fieldRef}
        type="button"
        className={`pmh-input pmh-dp-field ${open ? 'open' : ''}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={selected ? '' : 'ph'}>
          {selected
            ? `${selected.getDate()} ${MONTHS[selected.getMonth()]} ${selected.getFullYear()}`
            : placeholder}
        </span>
        <span className="pmh-dp-cal" aria-hidden="true">
          📅
        </span>
      </button>

      {createPortal(
        <Presence
          show={open}
          ref={popRef}
          className="pmh-dp-pop"
          role="dialog"
          aria-label="Choose date"
        >
          <div className="pmh-dp-head">
            <button
              type="button"
              className="pmh-dp-nav"
              aria-label="Previous month"
              onClick={() => setView(new Date(year, month - 1, 1))}
            >
              ‹
            </button>
            <div className="pmh-dp-selects">
              <select
                className="pmh-dp-select"
                value={month}
                onChange={(e) => setView(new Date(year, Number(e.target.value), 1))}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                className="pmh-dp-select"
                value={year}
                onChange={(e) => setView(new Date(Number(e.target.value), month, 1))}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="pmh-dp-nav"
              aria-label="Next month"
              onClick={() => setView(new Date(year, month + 1, 1))}
            >
              ›
            </button>
          </div>

          <div className="pmh-dp-grid pmh-dp-wd">
            {WEEKDAYS.map((w) => (
              <span key={w} className="pmh-dp-wdlabel">
                {w}
              </span>
            ))}
          </div>
          <div className="pmh-dp-grid pmh-dp-days" key={`${year}-${month}`} data-slide={slide}>
            {cells.map((d, i) =>
              d ? (
                <button
                  key={i}
                  type="button"
                  className={`pmh-dp-day ${selected && sameDay(d, selected) ? 'sel' : ''} ${sameDay(d, today) ? 'today' : ''}`}
                  disabled={outOfRange(d)}
                  onClick={() => pick(d)}
                >
                  {d.getDate()}
                </button>
              ) : (
                <span key={i} />
              ),
            )}
          </div>
        </Presence>,
        document.body,
      )}
    </div>
  );
}
