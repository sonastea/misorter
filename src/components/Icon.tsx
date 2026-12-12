type IconProps = {
  path: string;
  className?: string;
  strokeWidth?: number;
  filled?: boolean;
};

/** Decorative single-path icons. Keep feature-specific paths with their callers. */
export function Icon({
  path,
  className,
  strokeWidth = 1.75,
  filled,
}: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {filled ? (
        <path fill="currentColor" d={path} />
      ) : (
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          d={path}
        />
      )}
    </svg>
  );
}

export const closePath = "m6 6 12 12M6 18 18 6";
export const addPath = "M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z";
export const removePath =
  "M12,2C17.53,2 22,6.47 22,12C22,17.53 17.53,22 12,22C6.47,22 2,17.53 2,12C2,6.47 6.47,2 12,2M15.59,7L12,10.59L8.41,7L7,8.41L10.59,12L7,15.59L8.41,17L12,13.41L15.59,17L17,15.59L13.41,12L17,8.41L15.59,7Z";
export const downloadPath =
  "M12 3v12m-5-5 5 5 5-5M5 16v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4";
