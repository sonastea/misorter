import {
  Button,
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
  Field,
  Input,
  Label,
  Radio,
  RadioGroup,
  Textarea,
} from "@headlessui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type SubmitEvent, useState } from "react";
import { toast } from "sonner";
import ConfirmModal from "@/components/ConfirmModal";
import { noticeTypes, type NoticeType } from "@/db/schema";
import { trpc } from "@/utils/trpc";

// Mirrors NOTICE_MESSAGE_MAX in the notice router, which enforces it.
const MESSAGE_MAX = 500;

const typeLabels: Record<NoticeType, string> = {
  info: "Info",
  success: "Success",
  warning: "Warning",
  error: "Error",
};

type Notice = {
  message: string;
  type: NoticeType;
  isActive: Date | null;
  expiresAt: Date | null;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** `<input type="datetime-local">` works in the admin's local time zone. */
const toLocalInput = (date: Date | null) =>
  date
    ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    : "";

const fromLocalInput = (value: string) => (value ? new Date(value) : null);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** New notices end after a week unless the admin changes it. */
const DEFAULT_DURATION = 7 * DAY;
const DURATION_PRESETS = [
  { label: "1h", ms: HOUR, words: "1 hour" },
  { label: "12h", ms: 12 * HOUR, words: "12 hours" },
  { label: "1d", ms: DAY, words: "1 day" },
  { label: "3d", ms: 3 * DAY, words: "3 days" },
] as const;

const formatWhen = (date: Date) =>
  date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

const describeStatus = (notice: Notice | null, now: Date) => {
  if (!notice) return { tone: "off", text: "No notice is set." } as const;
  if (notice.expiresAt && notice.expiresAt < now) {
    return {
      tone: "off",
      text: `Expired ${formatWhen(notice.expiresAt)}. Not showing.`,
    } as const;
  }
  if (notice.isActive && notice.isActive > now) {
    return {
      tone: "scheduled",
      text: `Scheduled. Starts ${formatWhen(notice.isActive)}.`,
    } as const;
  }
  return {
    tone: "live",
    text: notice.expiresAt
      ? `Live now, until ${formatWhen(notice.expiresAt)}.`
      : "Live now, until removed.",
  } as const;
};

const NoticeForm = ({
  notice,
  onDone,
}: {
  notice: Notice | null;
  onDone: () => void;
}) => {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState(notice?.message ?? "");
  const [type, setType] = useState<NoticeType>(notice?.type ?? "info");
  const [startsAt, setStartsAt] = useState(() =>
    toLocalInput(notice?.isActive ?? null)
  );
  const [expiresAt, setExpiresAt] = useState(() =>
    toLocalInput(
      notice ? notice.expiresAt : new Date(Date.now() + DEFAULT_DURATION)
    )
  );
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const refreshNoticeQueries = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: trpc.notice.getCurrent.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: trpc.notice.getActive.queryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: trpc.activity.getRecent.queryKey(),
      }),
    ]);

  const save = useMutation(
    trpc.notice.upsert.mutationOptions({
      onSuccess: () => {
        toast.success("Notice saved");
        void refreshNoticeQueries();
        onDone();
      },
      onError: (e) => setError(e.message),
    })
  );

  const remove = useMutation(
    trpc.notice.delete.mutationOptions({
      onSuccess: () => {
        toast.success("Notice removed");
        void refreshNoticeQueries();
        onDone();
      },
      onError: (e) => setError(e.message),
    })
  );

  const isBusy = save.isPending || remove.isPending;
  const status = describeStatus(notice, new Date());

  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmed = message.trim();
    const start = fromLocalInput(startsAt);
    const end = fromLocalInput(expiresAt);
    if (!trimmed) return setError("Enter a message.");
    if (end && end <= new Date())
      return setError("The end time must be in the future.");
    if (start && end && end <= start)
      return setError("The end time must be after the start time.");

    save.mutate({ message: trimmed, type, startsAt: start, expiresAt: end });
  };

  return (
    <form className="adminNotice-form" onSubmit={onSubmit} noValidate>
      <p className={`adminNotice-status adminNotice-status--${status.tone}`}>
        <span className="adminNotice-statusDot" aria-hidden="true" />
        {status.text}
      </p>

      <Field className="adminNotice-field">
        <Label className="adminNotice-label">Message</Label>
        <Textarea
          className="adminNotice-textarea"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={MESSAGE_MAX}
          required
          disabled={isBusy}
          autoFocus
        />
        <Description className="adminNotice-hint">
          {message.trim().length}/{MESSAGE_MAX} characters. Shown at the top of
          the homepage.
        </Description>
      </Field>

      <Field className="adminNotice-field">
        <Label className="adminNotice-label">Style</Label>
        <RadioGroup
          value={type}
          onChange={setType}
          className="adminNotice-types"
          disabled={isBusy}
        >
          {noticeTypes.map((value) => (
            <Radio key={value} value={value} className="adminNotice-type">
              {/* The banner's own color class, so the swatch always matches. */}
              <span
                className={`adminNotice-swatch notice-banner-${value}`}
                aria-hidden="true"
              />
              {typeLabels[value]}
            </Radio>
          ))}
        </RadioGroup>
      </Field>

      <div className="adminNotice-schedule">
        <Field className="adminNotice-field">
          <Label className="adminNotice-label">Starts</Label>
          <Input
            type="datetime-local"
            className="adminNotice-input"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
            disabled={isBusy}
          />
          <Description className="adminNotice-hint">
            Empty shows it right away.
          </Description>
        </Field>
        <Field className="adminNotice-field">
          <Label className="adminNotice-label">Ends</Label>
          <Input
            type="datetime-local"
            className="adminNotice-input"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            disabled={isBusy}
          />
          <div
            className="adminNotice-presets"
            role="group"
            aria-label={startsAt ? "End after the start" : "End from now"}
          >
            {DURATION_PRESETS.map(({ label, ms, words }) => (
              <Button
                key={label}
                type="button"
                className="adminNotice-preset"
                aria-label={`End ${words} ${startsAt ? "after the start" : "from now"}`}
                disabled={isBusy}
                onClick={() => {
                  // Count from the start time when one is set, else from now.
                  const base = fromLocalInput(startsAt) ?? new Date();
                  setExpiresAt(toLocalInput(new Date(base.getTime() + ms)));
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <Description className="adminNotice-hint">
            {startsAt
              ? "Presets count from the start."
              : "Presets count from now."}{" "}
            Empty keeps it up until removed.
          </Description>
        </Field>
      </div>

      {error ? (
        <p className="adminNotice-error" role="alert">
          {error}
        </p>
      ) : null}

      <p className="adminNotice-hint">
        Changes reach every visitor within about a minute.
      </p>

      <div className="adminNotice-actions">
        {notice ? (
          <Button
            type="button"
            className="adminNotice-button adminNotice-button--danger"
            onClick={() => setConfirmRemove(true)}
            disabled={isBusy}
          >
            {remove.isPending ? "Removing..." : "Remove"}
          </Button>
        ) : null}
        <Button
          type="button"
          className="adminNotice-button adminNotice-button--secondary"
          onClick={onDone}
          disabled={isBusy}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          className="adminNotice-button adminNotice-button--primary"
          disabled={isBusy}
        >
          {save.isPending ? "Saving..." : "Save notice"}
        </Button>
      </div>

      <ConfirmModal
        open={confirmRemove}
        title="Remove notice"
        message={
          <p className="confirmModal-deleteWarning">
            The banner disappears for all visitors. This cannot be undone.
          </p>
        }
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          setError(null);
          remove.mutate();
        }}
      />
    </form>
  );
};

/** Header button that opens the site notice editor. */
const NoticeManager = () => {
  const [open, setOpen] = useState(false);
  const current = useQuery({
    ...trpc.notice.getCurrent.queryOptions(),
    enabled: open,
  });

  return (
    <>
      <Button
        type="button"
        className="adminDashboard-noticeButton"
        onClick={() => setOpen(true)}
      >
        Site notice
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        className="adminNotice-dialog"
      >
        <div className="adminNotice-backdrop" aria-hidden="true" />
        <div className="adminNotice-container">
          <DialogPanel className="adminNotice-panel">
            <DialogTitle className="adminNotice-title">Site notice</DialogTitle>
            {current.isPending ? (
              <p className="adminNotice-hint" aria-live="polite">
                Loading notice...
              </p>
            ) : current.isError ? (
              <div className="adminNotice-loadError" role="alert">
                <p className="adminNotice-error">
                  Couldn&apos;t load the notice.
                </p>
                <Button
                  type="button"
                  className="adminNotice-button adminNotice-button--secondary"
                  onClick={() => void current.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <NoticeForm
                key={current.data?.updatedAt.toISOString() ?? "new"}
                notice={current.data}
                onDone={() => setOpen(false)}
              />
            )}
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
};

export default NoticeManager;
