import type { ReactNode } from "react";
import ListItemSkeleton from "@/components/ListItemSkeleton";

const SKELETON_ITEM_KEYS = Array.from(
  { length: 9 },
  (_, n) => `skeleton-item-${n + 1}`
);

/**
 * A shared list loading: the editor's own layout (add field, list tools,
 * rows, action bar), so the real editor replaces it without a jump. The
 * loading status (with Cancel) takes the list tools' row.
 */
const ListItemsSkeletonLoader = ({ status }: { status: ReactNode }) => {
  return (
    <>
      <div className="home-inputContainer" inert>
        <input
          className="home-listInput pulse"
          type="text"
          placeholder="Add an item to the list"
          name="newItem"
        />
        <button
          aria-label="Add item to the list"
          className="home-inputButton home-skeletonFaded pulse"
          type="button"
        >
          <svg className="home-inputButtonIcon" viewBox="0 0 24 24">
            <path
              fill="currentColor"
              d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z"
            />
          </svg>
        </button>
      </div>
      {status}
      <ul className="home-listTable pulse" inert>
        {SKELETON_ITEM_KEYS.map((key) => (
          <ListItemSkeleton key={key} />
        ))}
      </ul>
      <div className="home-actionBar pulse" data-sticky inert>
        <p className="home-count">&#8205;</p>
        <div className="home-listButtons">
          <span className="home-start">Start ranking</span>
        </div>
      </div>
    </>
  );
};

export default ListItemsSkeletonLoader;
