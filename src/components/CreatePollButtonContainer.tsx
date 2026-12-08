import { Button } from "@headlessui/react";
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

/**
 * Popover/Floating UI load only for signed-in users. This load starts on auth
 * resolution, not a click, so it only moves focus to the poll button when the
 * retry button still has focus at the moment the module arrives.
 */
const DeferredPollButton = ({
  option1,
  option2,
}: {
  option1: string;
  option2: string;
}) => {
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
          option1={option1}
          option2={option2}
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
        <span className="sort-utility sort-utility-placeholder" />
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
        type="button"
        aria-disabled={retrying}
        onClick={() => {
          if (retrying) return;
          setLoad({ status: "retrying" });
          setAttempt((n) => n + 1);
        }}
      >
        <svg
          className="sort-utility-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          aria-hidden="true"
          focusable="false"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4"
          />
        </svg>
      </Button>
    </>
  );
};

const CreatePollButtonContainer = ({
  isLoggedIn,
  option1,
  option2,
}: {
  isLoggedIn: boolean | undefined;
  option1: string;
  option2: string;
}) => {
  if (isLoggedIn === undefined) return null;

  if (isLoggedIn) {
    return <DeferredPollButton option1={option1} option2={option2} />;
  }

  return <CreatePollUnauthorizedButton isLoggedIn={isLoggedIn} />;
};

export default CreatePollButtonContainer;
