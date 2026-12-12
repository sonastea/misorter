import { Icon, removePath } from "@/components/Icon";
const ListItemSkeleton = () => {
  return (
    <li className="home-item">
      <p>&#8205;</p>
      <Icon
        className="home-removeItem home-skeletonFaded"
        filled
        path={removePath}
      />
    </li>
  );
};

export default ListItemSkeleton;
