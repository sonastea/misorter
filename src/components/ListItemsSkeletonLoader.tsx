import { Icon, addPath } from "@/components/Icon";
import type { ReactNode } from "react";
import ListItemSkeleton from "@/components/ListItemSkeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";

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
        <Input
          className="home-listInput pulse"
          type="text"
          placeholder="Add an item to the list"
          name="newItem"
        />
        <Button
          aria-label="Add item to the list"
          className="home-inputButton home-skeletonFaded pulse"
          size="icon"
        >
          <Icon filled path={addPath} />
        </Button>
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
          <Button size="lg">Start ranking</Button>
        </div>
      </div>
    </>
  );
};

export default ListItemsSkeletonLoader;
