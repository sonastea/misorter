import { Button, Field, Label, Select } from "@headlessui/react";

/** With more pages than this, `jump` adds a page picker. */
const JUMP_MIN_PAGES = 5;

const arrow = (path: string) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path
      d={path}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * Previous/next paging for long lists (editor rows, ranking results), so a
 * 1,000-item list mounts one bounded page at a time. The buttons stay
 * focusable at either end (aria-disabled), so paging never strands focus.
 *
 * `compact` shows arrow buttons (same accessible names) for tight action
 * bars; `jump` adds a page picker once there are more than five pages.
 * Both are optional, so existing callers render as before.
 */
const ListPager = ({
  label,
  page,
  pageSize,
  count,
  onPage,
  compact = false,
  jump = false,
}: {
  /** Names the controls, e.g. "items" or "results". */
  label: string;
  page: number;
  pageSize: number;
  count: number;
  onPage: (page: number) => void;
  compact?: boolean;
  jump?: boolean;
}) => {
  const pages = Math.ceil(count / pageSize);
  if (pages <= 1) return null;
  const range = (index: number) => {
    const from = index * pageSize + 1;
    return `${from.toLocaleString()}–${Math.min(count, from + pageSize - 1).toLocaleString()}`;
  };
  const atStart = page === 0;
  const atEnd = page >= pages - 1;
  const status = `${range(page)} of ${count.toLocaleString()}`;
  const picker = jump && pages > JUMP_MIN_PAGES;
  return (
    <nav
      className="listPager"
      data-compact={compact || undefined}
      aria-label={`Pages of ${label}`}
    >
      <Button
        className="home-listUtility listPager-step"
        aria-disabled={atStart}
        aria-label={compact ? `Previous ${label}` : undefined}
        onClick={() => {
          if (!atStart) onPage(page - 1);
        }}
      >
        {compact ? arrow("M15 6l-6 6 6 6") : `Previous ${label}`}
      </Button>
      {picker ? (
        <>
          <Field className="listPager-jump">
            <Label className="sr-only">Go to {label}</Label>
            <Select
              className="listPager-select"
              value={page}
              onChange={(event) => onPage(Number(event.target.value))}
            >
              {Array.from({ length: pages }, (_, index) => (
                <option key={index} value={index}>
                  {range(index)}
                </option>
              ))}
            </Select>
            <span aria-hidden="true">of {count.toLocaleString()}</span>
          </Field>
          <span className="sr-only" role="status">
            {status}
          </span>
        </>
      ) : (
        <span className="listPager-status" role="status">
          {status}
        </span>
      )}
      <Button
        className="home-listUtility listPager-step"
        aria-disabled={atEnd}
        aria-label={compact ? `Next ${label}` : undefined}
        onClick={() => {
          if (!atEnd) onPage(page + 1);
        }}
      >
        {compact ? arrow("M9 6l6 6-6 6") : `Next ${label}`}
      </Button>
    </nav>
  );
};

export default ListPager;
