import { type ReactNode, useSyncExternalStore } from "react";
import type { Exercise } from "../core/schema.ts";
import { Sheet } from "./Sheet.tsx";

type SheetProps = {
  exercise: Exercise;
  why: string | undefined;
  besideTitle?: ReactNode;
  choices?: ReactNode;
  onClose: () => void;
  /** After the text. */
  children?: ReactNode;
};

export function HowToSheet({ exercise, why, besideTitle, choices, onClose, children }: SheetProps) {
  const { setup, steps, cues, mistakes } = exercise.howTo;
  const online = useOnline();
  return (
    <Sheet
      title={exercise.name}
      beside={besideTitle}
      action={<VideoLink exercise={exercise} online={online} />}
      choices={choices}
      onClose={onClose}
    >
      {why && (
        <section>
          <h3>Why</h3>
          <p>{why}</p>
        </section>
      )}
      {setup.trim() && (
        <section>
          <h3>Setup</h3>
          <p>{setup}</p>
        </section>
      )}
      <Items title="Steps" items={steps} list="ol" />
      <Items title="Cues" items={cues} list="ul" />
      <Items title="Mistakes" items={mistakes} list="ul" />
      {children}
    </Sheet>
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
