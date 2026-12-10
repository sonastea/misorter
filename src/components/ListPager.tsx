import { Button } from "@headlessui/react";

/**
 * Previous/next paging for long lists (editor rows, ranking results), so a
 * 1,000-item list mounts one bounded page at a time. The buttons stay
 * focusable at either end (aria-disabled), so paging never strands focus.
 */
const ListPager = ({
  label,
  page,
  pageSize,
  count,
  onPage,
}: {
  /** Names the controls, e.g. "items" or "results". */
  label: string;
  page: number;
  pageSize: number;
  count: number;
  onPage: (page: number) => void;
}) => {
  const pages = Math.ceil(count / pageSize);
  if (pages <= 1) return null;
  const first = page * pageSize + 1;
  const last = Math.min(count, first + pageSize - 1);
  const atStart = page === 0;
  const atEnd = page >= pages - 1;
  return (
    <nav className="listPager" aria-label={`Pages of ${label}`}>
      <Button
        className="home-listUtility"
        aria-disabled={atStart}
        onClick={() => {
          if (!atStart) onPage(page - 1);
        }}
      >
        Previous {label}
      </Button>
      <span className="listPager-status" role="status">
        {first.toLocaleString()}–{last.toLocaleString()} of{" "}
        {count.toLocaleString()}
      </span>
      <Button
        className="home-listUtility"
        aria-disabled={atEnd}
        onClick={() => {
          if (!atEnd) onPage(page + 1);
        }}
      >
        Next {label}
      </Button>
    </nav>
  );
};

export default ListPager;
