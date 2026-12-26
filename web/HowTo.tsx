import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import type { Exercise } from "../core/schema.ts";

type SheetProps = { exercise: Exercise; onClose: () => void };

export function HowToSheet({ exercise, onClose }: SheetProps) {
  const { setup, steps, cues, mistakes } = exercise.howTo;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const pressedBackdrop = useRef(false);
  const online = useOnline();

  // Not autoFocus: it runs before showModal(), which then records the title as the element to refocus on close.
  useEffect(() => {
    dialogRef.current!.showModal();
    titleRef.current!.focus();
  }, []);

  const close = () => dialogRef.current!.close();
  return (
    <dialog
      ref={dialogRef}
      className="sheet"
      aria-labelledby="how-to-title"
      onClose={onClose}
      // The content covers the dialog, so only the backdrop targets it, or a drag from the text to the backdrop.
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) close();
      }}
    >
      <div className="sheet-content">
        <div className="sheet-text">
          <h2 ref={titleRef} id="how-to-title" tabIndex={-1}>
            {exercise.name}
          </h2>
          {setup.trim() && (
            <section>
              <h3>Setup</h3>
              <p>{setup}</p>
            </section>
          )}
          <Items title="Steps" items={steps} list="ol" />
          <Items title="Cues" items={cues} list="ul" />
          <Items title="Mistakes" items={mistakes} list="ul" />
        </div>
        <div className="sheet-actions start-row">
          <button className="btn" onClick={close}>
            Close
          </button>
          <VideoLink exercise={exercise} online={online} />
        </div>
      </div>
    </dialog>
  );
}

function Items({ title, items, list: List }: { title: string; items: string[]; list: "ol" | "ul" }) {
  if (!items.length) return null;
  return (
    <section>
      <h3>{title}</h3>
      <List>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </List>
    </section>
  );
}

type VideoProps = { exercise: Pick<Exercise, "name" | "videoQuery" | "videoUrl">; online: boolean };

export function VideoLink({ exercise: { name, videoQuery, videoUrl }, online }: VideoProps) {
  if (!online) {
    return (
      <a className="btn" role="link" aria-disabled="true" tabIndex={0}>
        Watch video (offline)
      </a>
    );
  }
  const search = `https://www.youtube.com/results?search_query=${encodeURIComponent(videoQuery.trim() || name)}`;
  return (
    <a className="btn" href={videoUrl ?? search} target="_blank" rel="noreferrer">
      Watch video
    </a>
  );
}

type ButtonProps = { className: string; onOpen: () => void; children: ReactNode };

export function HowToButton({ className, onOpen, children }: ButtonProps) {
  return (
    <button
      className={className}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari does not focus a clicked button; the sheet returns focus here on close.
        event.currentTarget.focus();
        onOpen();
      }}
    >
      {children}
    </button>
  );
}

function subscribe(onChange: () => void) {
  addEventListener("online", onChange);
  addEventListener("offline", onChange);
  return () => {
    removeEventListener("online", onChange);
    removeEventListener("offline", onChange);
  };
}

// ponytail: wifi without internet counts as online. Probe the network if that misleads.
const useOnline = () =>
  useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    // Without it, render tests throw.
    () => true,
  );
