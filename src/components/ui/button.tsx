import { Button as ButtonPrimitive } from "@headlessui/react";
import type { ComponentProps } from "react";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "default" | "outline" | "ghost";
  size?: "default" | "sm" | "lg" | "icon";
};

/** shadcn/ui New York, with Misorter's sizes and Headless UI press handling. */
export function Button({
  variant = "default",
  size = "default",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      {...props}
    />
  );
}
