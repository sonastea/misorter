import { listingColumns } from "./listing-columns";

const cells = [
  ["select", "icon"],
  ["expand", "icon"],
  ["label", "label"],
  ["title", "title"],
  ["items", "items"],
  ["visits", "number"],
  ["created", "date"],
  ["actions", "action"],
];

const SkeletonRow = () => (
  <tr className="adminDashboard-tableRow adminDashboard-tableRow--skeleton">
    {cells.map(([cell, shape]) => (
      <td key={cell} className={`adminDashboard-${cell}Cell`}>
        <div
          className={`adminDashboard-skeleton adminDashboard-skeleton--${shape}`}
        />
      </td>
    ))}
  </tr>
);

const ListingSkeleton = () => {
  return (
    <div
      className="adminDashboard-tableScrollRegion"
      role="region"
      aria-label="Loading listings"
    >
      <div className="adminDashboard-tableWrapper">
        <table
          aria-hidden="true"
          className="adminDashboard-table adminDashboard-responsiveTable"
        >
          <thead>
            <tr>
              <th className="adminDashboard-selectHeader"></th>
              <th></th>
              {listingColumns.map((column) => (
                <th key={column}>{column}</th>
              ))}
              <th></th>
            </tr>
          </thead>
          <tbody className="adminDashboard-skeletonBody">
            {Array.from({ length: 10 }, (_, row) => (
              <SkeletonRow key={row} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default ListingSkeleton;
