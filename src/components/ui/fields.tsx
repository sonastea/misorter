import {
  Input as InputPrimitive,
  Select,
  Textarea as TextareaPrimitive,
} from "@headlessui/react";
import type { ComponentProps } from "react";
import { Icon } from "@/components/Icon";

// Keep the native controls and their enclosing Field's label, description,
// disabled state and validation. Styling is shared through shadcn's slots.
export function Input(props: ComponentProps<"input"> & { invalid?: boolean }) {
  return <InputPrimitive data-slot="input" {...props} />;
}

export function Textarea(props: ComponentProps<"textarea">) {
  return <TextareaPrimitive data-slot="textarea" {...props} />;
}

export function NativeSelect(props: ComponentProps<"select">) {
  return (
    <div data-slot="native-select-wrapper">
      <Select data-slot="native-select" {...props} />
      <Icon path="m6 9 6 6 6-6" strokeWidth={2} />
    </div>
  );
}
