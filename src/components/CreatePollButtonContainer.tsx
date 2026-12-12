import { Icon } from "@/components/Icon";
import { Button } from "@/components/ui/button";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { deleteCookie, getCookie } from "@utils/cookies";
import { loadPoll } from "@/utils/feature-loaders";
import type { CreatePollButtonProps } from "./CreatePollButton";
import CreatePollUnauthorizedButton from "./CreatePollUnauthorizedButton";

const getAuthorization = () => getCookie("Authorization");
const onUnauthorized = () => deleteCookie("Authorization");

type PollLoad =
  | { status: "loading" | "error" | "retrying" }
  | {
      status: "ready";
      Poll: ComponentType<CreatePollButtonProps>;
      focus: boolean;
    };

const statusMessages = {
  loading: "",
  error: "Couldn’t load the Twitch poll.",
  retrying: "Loading the Twitch poll",
  ready: "",
} as const;

type PollOptions = Pick<CreatePollButtonProps, "option1" | "option2">;

/**
 * Popover/Floating UI load only for signed-in users. This load starts on auth
 * resolution, not a click, so it only moves focus to the poll button when the
 * retry button still has focus at the moment the module arrives.
 */
const DeferredPollButton = (options: PollOptions) => {
  const [load, setLoad] = useState<PollLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    loadPoll().then(
      (module) => {
        if (!active) return;
        const focus =
          retryRef.current !== null &&
          document.activeElement === retryRef.current;
        setLoad({ status: "ready", Poll: module.default, focus });
      },
      () => {
        if (active) setLoad({ status: "error" });
      }
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  // Persistent so screen readers announce retry progress and failure.
  const status = (
    <span className="sr-only" role="status">
      {statusMessages[load.status]}
    </span>
  );

  if (load.status === "ready") {
    return (
      <>
        {status}
        <load.Poll
          {...options}
          getAuthorization={getAuthorization}
          onUnauthorized={onUnauthorized}
          autoFocus={load.focus}
        />
      </>
    );
  }

  if (load.status === "loading") {
    return (
      <>
        {status}
        <span className="sort-utility-placeholder" />
      </>
    );
  }

  const retrying = load.status === "retrying";
  return (
    <>
      {status}
      <Button
        ref={retryRef}
        aria-label="Retry loading Twitch poll"
        title="Retry loading Twitch poll"
        className="sort-utility sort-utility-twitch"
        variant="ghost"
        size="icon"
        aria-disabled={retrying}
        onClick={() => {
          if (retrying) return;
          setLoad({ status: "retrying" });
          setAttempt((n) => n + 1);
        }}
      >
        <Icon
          className="sort-utility-icon"
          path="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4"
        />
      </Button>
    </>
  );
};

export default function CreatePollButtonContainer({
  isLoggedIn,
  ...options
}: PollOptions & { isLoggedIn: boolean }) {
  return isLoggedIn ? (
    <DeferredPollButton {...options} />
  ) : (
    <CreatePollUnauthorizedButton />
  );
}
