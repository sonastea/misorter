import { Description, Field, Label } from "@headlessui/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";
import { useEffect, useRef, useState } from "react";
import { toast } from "@/utils/notify";
import { ListTitleSchema } from "@/utils/list-transfer/schema";
import * as v from "valibot";

const ListTitleEdit = ({
  title,
  setTitle,
  oldTitle,
  onDone,
}: {
  title: string;
  setTitle: (value: string) => void;
  oldTitle: string;
  onDone: () => void;
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleSave = () => {
    const result = v.safeParse(ListTitleSchema, title);
    if (!result.success) {
      setError(result.issues[0].message);
      inputRef.current?.focus();
      return;
    }
    // Title edits stay local like item edits; a changed title forks on Start.
    if (title !== oldTitle) toast.success("List title updated.");
    onDone();
  };

  const handleCancel = () => {
    setTitle(oldTitle);
    onDone();
  };

  return (
    <form
      className="home-editTitleForm"
      aria-label="Change list title"
      onSubmit={(event) => {
        event.preventDefault();
        handleSave();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          handleCancel();
        }
      }}
    >
      <Field className="home-inputWrapper">
        <Label className="home-editTitleLabel">Edit list title</Label>
        <Input
          ref={inputRef}
          className="home-editTitleInput"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            // Confirming an IME candidate must not submit the title.
            if (
              e.key === "Enter" &&
              (e.nativeEvent.isComposing || e.keyCode === 229)
            ) {
              e.preventDefault();
            }
          }}
          invalid={!!error}
          enterKeyHint="done"
        />
        {error && (
          <Description
            as="span"
            className="home-inputErrorMessage"
            role="alert"
          >
            {error}
          </Description>
        )}
        <Description className="home-editHelper">
          Enter to save, Esc to cancel
        </Description>
      </Field>
      <div className="home-editActions">
        <Button type="submit" className="home-editAction">
          Save title
        </Button>
        <Button
          variant="outline"
          className="home-editAction"
          onClick={handleCancel}
          aria-label="Cancel edit"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
};

export default ListTitleEdit;
