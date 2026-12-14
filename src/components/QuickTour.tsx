import { DialogPanel, DialogTitle } from "@headlessui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import "@/styles/tour.css";

type Step = { target: string; title: string; text: string; demo?: boolean };

const editor: Step[] = [
  {
    target: ".home-titleContainer",
    title: "Name your list",
    text: "Use the pencil to give your ranking a title, like “My favorite songs”.",
  },
  {
    target: ".home-inputContainer",
    title: "Add your favorites",
    text: "Type one item, then press Enter or select +. Two items are enough for your first matchup.",
  },
  {
    target: "[data-tour-import], [data-tour-import] + button",
    title: "Already have a list?",
    text: "Import a text, CSV or Misorter file. Export saves a copy of your list in its original order.",
  },
  {
    target: ".featuredLists",
    title: "See what’s trending",
    text: "Preview lists other people are ranking. Open one to make your own picks.",
  },
  {
    target: ".home-listButtons button:last-child",
    title: "Start",
    text: "Choose a favorite in each matchup. Starting a new list creates a share link, but your choices stay on this device.",
  },
  {
    target: ".home-demo > button",
    demo: true,
    title: "Try a real matchup",
    text: "Load six K-pop hits into the editor. You can edit the songs before you press Start.",
  },
];

const demoEditor: Step[] = [
  {
    target: ".home-listTable li:first-child",
    title: "Make the list yours",
    text: "Select a song to edit it, or use the × to remove it. You can also keep the list as it is.",
  },
  {
    target: ".home-inputContainer",
    title: "Add another song",
    text: "Type a favorite and press Enter or select + to add it to the list.",
  },
  {
    target: ".home-listButtons button:last-child",
    title: "Ready to compare?",
    text: "Press Start when you’re ready to pick between songs. Your demo stays on this device.",
  },
];

const ranking: Step[] = [
  {
    target: ".sort-leftField, .sort-rightField",
    title: "Pick your favorite",
    text: "Choose the item you prefer. Each pick brings you closer to your final ranking.",
  },
  {
    target: ".sort-both, .sort-noOpinion",
    title: "Too close to call?",
    text: "Both and No opinion each count as a tie. Pick a side when you can for a more precise ranking.",
  },
  {
    target: ".sort-steps",
    title: "Revisit a choice",
    text: "Undo your last pick or use History to jump back to an earlier matchup. Redo brings a choice back.",
  },
  {
    target: ".sort-resultsToggle",
    title: "Your final ranking",
    text: "Show or hide your results here. Items with the same rank tied.",
  },
];

export default function QuickTour({
  sorting,
  demo: isDemo,
  onClose,
  onDemo,
}: {
  sorting: boolean;
  demo: boolean;
  onClose: () => void;
  onDemo: () => void;
}) {
  // The modal keeps the underlying controls stable for this tour. Resolve
  // them once, skipping unavailable steps on populated lists and results.
  const [steps] = useState(() =>
    (sorting ? ranking : isDemo ? demoEditor : editor)
      .map((step) => ({
        ...step,
        targets: [...document.querySelectorAll(step.target)],
      }))
      .filter(({ targets }) => targets.length)
  );
  const [index, setIndex] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = steps[index];
  const last = index === steps.length - 1;
  const demo = step.demo;

  useLayoutEffect(() => {
    const top = window.scrollY;
    nextRef.current?.focus({ preventScroll: true });
    return () => window.scrollTo({ top, behavior: "instant" });
  }, []);

  useLayoutEffect(() => {
    const card = panelRef.current!;
    const ring = spotRef.current!;
    const { targets } = step;
    const position = (reveal: boolean) => {
      // Read all bounds before writing styles. Only a scroll needs a second read.
      const { offsetWidth: width, offsetHeight: height } = card;
      let first = targets[0].getBoundingClientRect();
      const room = height + 30;
      if (
        reveal &&
        (first.top < 10 ||
          first.bottom > innerHeight - 10 ||
          (first.top < room && innerHeight - first.bottom < room))
      ) {
        window.scrollBy({ top: first.top - 12, behavior: "instant" });
        first = targets[0].getBoundingClientRect();
      }
      const other = targets[1]?.getBoundingClientRect() ?? first;
      const left = Math.max(4, Math.min(first.left, other.left) - 6);
      const right = Math.min(
        innerWidth - 4,
        Math.max(first.right, other.right) + 6
      );
      const top = Math.max(2, Math.min(first.top, other.top) - 6);
      const bottom = Math.min(
        innerHeight - 2,
        Math.max(first.bottom, other.bottom) + 6
      );
      const x = Math.max(
        10,
        Math.min((left + right - width) / 2, innerWidth - width - 10)
      );
      const below = bottom + 14;
      const above = top - height - 14;
      const maxY = innerHeight - height - 10;
      const y =
        below <= maxY || (above < 10 && top < innerHeight - bottom)
          ? below
          : above;
      ring.style.setProperty("--x", `${left}px`);
      ring.style.setProperty("--y", `${top}px`);
      ring.style.setProperty("--w", `${right - left}px`);
      ring.style.setProperty("--h", `${bottom - top}px`);
      card.style.setProperty("--x", `${x}px`);
      card.style.setProperty("--y", `${Math.max(10, Math.min(y, maxY))}px`);
    };
    card.scrollTop = 0;
    // The initial observer delivery runs before paint, including on step changes.
    const reveal = () => position(true);
    // Sticky controls can stay put during a scroll. Never trigger another
    // scroll from the scroll event itself.
    const track = () => position(false);
    const observer = new ResizeObserver(reveal);
    for (const el of [card, ...targets]) observer.observe(el);
    window.addEventListener("resize", reveal);
    window.addEventListener("scroll", track);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reveal);
      window.removeEventListener("scroll", track);
    };
  }, [step]);

  return (
    <>
      <div ref={spotRef} className="tour-spot" aria-hidden="true" />
      <DialogPanel ref={panelRef} className="tour-panel">
        <div aria-live="polite" aria-atomic="true">
          <div className="tour-progress">
            <span>
              {index + 1} of {steps.length}
            </span>
            {steps.map((item, i) => (
              <i key={item.title} data-filled={i <= index || undefined} />
            ))}
          </div>
          <DialogTitle>{step.title}</DialogTitle>
          <p>{step.text}</p>
        </div>
        <div className="tour-actions">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {demo ? "Finish" : "Skip tour"}
          </Button>
          {index > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIndex(index - 1)}
            >
              Back
            </Button>
          )}
          <Button
            ref={nextRef}
            onClick={() =>
              last ? (demo ? onDemo() : onClose()) : setIndex(index + 1)
            }
          >
            {last ? (demo ? "Try demo" : "Done") : "Next"}
          </Button>
        </div>
      </DialogPanel>
    </>
  );
}
