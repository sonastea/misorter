import ListItemSkeleton from "./ListItemSkeleton";

const SKELETON_ITEM_KEYS = Array.from(
  { length: 9 },
  (_, n) => `skeleton-item-${n + 1}`
);

const ListItemsSkeletonLoader = () => {
  return (
    <div className="contents" inert>
      <div className="home-inputContainer">
        <input
          className="home-listInput pulse"
          type="text"
          placeholder="Add an item to the list"
          name="newItem"
        />
        <button
          aria-label="Add item to the list"
          className="home-inputButton pulse"
          style={{ opacity: "0.1" }}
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
      <ul className="home-listTable pulse">
        {SKELETON_ITEM_KEYS.map((key) => (
          <ListItemSkeleton key={key} />
        ))}
      </ul>
      <div className="home-listButtons pulse">
        <button className="home-reset" type="button">
          Reset
        </button>
        <button className="home-start" type="button">
          Start
        </button>
      </div>
    </div>
  );
};

export default ListItemsSkeletonLoader;
