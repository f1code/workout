import { useEffect, useRef, useState } from "react";
import { phaseAt } from "../core/picker.ts";
import { type Exercise, isMain, PHASES } from "../core/schema.ts";
import { BanSheet } from "./Ban.tsx";
import type { ReviewPlace } from "./History.tsx";
import { HowToSheet } from "./HowTo.tsx";
import { Star } from "./Session.tsx";
import {
  anchorRefusal,
  capital,
  type CycleDoc,
  isAnchor,
  type Mark,
  PHASE_LABELS,
  phaseText,
  positionIn,
  rangeText,
  type ReviewFilters,
  reviewGroups,
  type ReviewRow,
  reviewRows,
} from "./session.ts";
import { BackButton, SaveError } from "./Setup.tsx";
import { SheetOpener } from "./Sheet.tsx";
import type { StoredDoc } from "./store.ts";

type ReviewProps = {
  docs: StoredDoc[];
  cycle: CycleDoc;
  place: ReviewPlace;
  error: string | undefined;
  onPlace: (place: ReviewPlace, replace: boolean) => void;
  onMark: (exerciseId: string, mark: Mark) => void;
  onBan: (exerciseId: string) => void;
  onAnchor: (exerciseId: string, anchor: boolean) => void;
};

const rowId = (exerciseId: string) => `review-${exerciseId}`;

export function CycleReview({ docs, cycle, place, error, onPlace, onMark, onBan, onAnchor }: ReviewProps) {
  const [filters, setFilters] = useState<ReviewFilters>(() => ({
    show: phaseAt(cycle.body, positionIn(docs, cycle.id)).name,
    focus: "all",
    anchors: false,
    favorites: false,
    banned: false,
  }));
  const [sheet, setSheet] = useState<"how-to" | "ban">();
  const rows = reviewRows(docs, cycle.id);
  const groups = reviewGroups(rows, filters);
  const count = groups.reduce((sum, { rows }) => sum + rows.length, 0);
  const selected = rows.find(({ exercise }) => exercise.id === place.exercise);
  const id = selected?.exercise.id;

  const last = useRef(id);
  // The control that held focus may be gone.
  useEffect(() => {
    const left = last.current;
    last.current = id;
    if (left === id) return;
    const target = id ? document.querySelector<HTMLElement>(".detail h2") : document.getElementById(rowId(left!));
    (target ?? document.querySelector("h1")!).focus();
  }, [id]);

  return (
    <main>
      <h1 tabIndex={-1}>Cycle review</h1>
      <div className={selected ? "columns columns-open" : "columns"}>
        <div className="list">
          <Filters filters={filters} onChange={(change) => setFilters({ ...filters, ...change })} />
          <p role="status">
            {count ? `${count} ${count === 1 ? "exercise" : "exercises"}` : "No exercise matches. Change the filters."}
          </p>
          {groups.map(({ title, rows }) => (
            <section key={title}>
              <h2>{title}</h2>
              <ul className="rows">
                {rows.map((row) => (
                  <Row
                    key={row.exercise.id}
                    row={row}
                    selected={row === selected}
                    onPick={() => onPlace({ screen: "review", exercise: row.exercise.id }, place.exercise !== undefined)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className="detail">
          {selected ? (
            <Detail
              // Another pick drops the refusal.
              key={id}
              row={selected}
              refusal={() => anchorRefusal(rows, selected.prescription!)}
              onHowTo={() => setSheet("how-to")}
              onMark={onMark}
              onBan={(id) => {
                onBan(id);
                setSheet("ban");
              }}
              onAnchor={onAnchor}
            />
          ) : (
            <p className="muted">Select an exercise.</p>
          )}
        </div>
      </div>
      <div className="actions actions-sticky">
        {/* Not under a sheet: screen readers would miss it. */}
        {error && !sheet && <SaveError error={error} />}
        <div className="start-row">
          <BackButton />
        </div>
      </div>
      {selected && sheet === "how-to" && (
        <HowToSheet
          exercise={selected.exercise}
          why={selected.prescription?.why}
          onClose={() => setSheet(undefined)}
        />
      )}
      {selected && sheet === "ban" && (
        <BanSheet
          exercise={selected.exercise}
          onMark={onMark}
          onRestore={() => onMark(selected.exercise.id, { ban: null })}
          onClose={() => setSheet(undefined)}
        />
      )}
    </main>
  );
}

const ONLY = { anchors: "Anchors", favorites: "Favorites", banned: "Banned" };

type FiltersProps = { filters: ReviewFilters; onChange: (change: Partial<ReviewFilters>) => void };

function Filters({ filters, onChange }: FiltersProps) {
  return (
    <div className="filters">
      <label>
        Show
        <select
          className="select"
          value={filters.show}
          onChange={(event) => onChange({ show: event.target.value as ReviewFilters["show"] })}
        >
          {PHASES.map((name) => (
            <option key={name} value={name}>
              {PHASE_LABELS[name]}
            </option>
          ))}
          <option value="cycle">Whole cycle</option>
          <option value="library">Whole library</option>
        </select>
      </label>
      <label>
        Focus
        <select
          className="select"
          value={filters.focus}
          onChange={(event) => onChange({ focus: event.target.value as ReviewFilters["focus"] })}
        >
          <option value="all">Goal and health</option>
          <option value="goal">Goal</option>
          <option value="health">Health</option>
        </select>
      </label>
      <div className="chips" role="group" aria-label="Show only">
        {(Object.keys(ONLY) as (keyof typeof ONLY)[]).map((key) => (
          <label key={key} className="chip">
            <input type="checkbox" checked={filters[key]} onChange={() => onChange({ [key]: !filters[key] })} />
            {ONLY[key]}
          </label>
        ))}
      </div>
    </div>
  );
}

function Row({ row, selected, onPick }: { row: ReviewRow; selected: boolean; onPick: () => void }) {
  const { exercise, prescription } = row;
  const { id, name, favorite, ban } = exercise;
  const Name = ban ? "del" : "span";
  const marks = [
    prescription?.focus,
    prescription && isAnchor(prescription) && "anchor",
    favorite && "favorite",
    ban && "banned",
  ];
  const text = marks.filter(Boolean).join(", ");
  return (
    <li>
      <button id={rowId(id)} className="row-toggle" aria-current={selected || undefined} onClick={onPick}>
        <Name className="row-name">{name}</Name>
        {text && <span className="small muted">{capital(text)}</span>}
      </button>
    </li>
  );
}

type DetailProps = Pick<ReviewProps, "onMark" | "onBan" | "onAnchor"> & {
  row: ReviewRow;
  /** Why the anchor mark cannot change. */
  refusal: () => string | undefined;
  onHowTo: () => void;
};

function Detail({ row: { exercise, prescription }, refusal, onHowTo, onMark, onBan, onAnchor }: DetailProps) {
  const [refused, setRefused] = useState<{ message: string | undefined; tap: number }>({ message: undefined, tap: 0 });
  const { id, name, ban } = exercise;
  const main = prescription && isMain(prescription);
  const anchor = !!prescription?.anchor;
  const locked = !!ban && !anchor;

  function changeAnchor() {
    if (locked) return;
    const message = refusal();
    setRefused({ message, tap: refused.tap + 1 });
    if (!message) onAnchor(id, !anchor);
  }

  return (
    <>
      <div className="sheet-head">
        <h2 tabIndex={-1}>
          <SheetOpener className="row-toggle how-to-name" onOpen={onHowTo}>
            {name}
          </SheetOpener>
        </h2>
        <Star exercise={exercise} onMark={onMark} />
      </div>
      <Facts exercise={exercise} prescription={prescription} />
      <div className="actions">
        {main && (
          // Not disabled: that drops the focus when Remove anchor locks it.
          <button className="btn" aria-disabled={locked} onClick={changeAnchor}>
            {anchor ? "Remove anchor" : locked ? "Make anchor (banned)" : "Make anchor"}
          </button>
        )}
        {refused.message && (
          // A new node per tap: screen readers announce it again.
          <p key={refused.tap} role="alert">
            {refused.message}
          </p>
        )}
        {/* One button for both: a remount would drop the focus the reason sheet returns. */}
        <button
          className="btn btn-quiet"
          onClick={(event) => {
            // Safari focuses no tapped button.
            event.currentTarget.focus();
            if (ban) onMark(id, { ban: null });
            else onBan(id);
          }}
        >
          {ban ? "Restore" : "Never again"}
        </button>
      </div>
    </>
  );
}

function Facts({ exercise, prescription }: { exercise: Exercise; prescription: ReviewRow["prescription"] }) {
  const { ban } = exercise;
  const banned = ban && <p>{ban.reason ? `Banned: ${ban.reason}` : "Banned"}</p>;
  if (!prescription) {
    return (
      <div>
        <p>Not in this cycle</p>
        {banned}
      </div>
    );
  }
  const { slot, focus, phases, why } = prescription;
  const role = isMain(prescription) && (isAnchor(prescription) ? "anchor" : "rotating");
  return (
    <>
      <div>
        <p>{capital([slot, focus, role].filter(Boolean).join(", "))}</p>
        <p>{phaseText(phases)}</p>
        <p>{rangeText(prescription, exercise)}</p>
        {banned}
      </div>
      {why && (
        <div>
          <h3>Why</h3>
          <p>{why}</p>
        </div>
      )}
    </>
  );
}
