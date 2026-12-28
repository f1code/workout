import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { type Change, importDocs, openDb, put, readAll, remove } from "./store.ts";
import { parse, parseText, toBackup } from "./transfer.ts";

type File = typeof windsurfCamp;

const docsOf = (data: unknown) => {
  const parsed = parse(data);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  return parsed.docs;
};
const problemsOf = (data: unknown) => {
  const parsed = parse(data);
  return "problems" in parsed ? parsed.problems : [];
};
const broken = (change: (file: File) => void) => {
  const file = structuredClone(windsurfCamp);
  change(file);
  return problemsOf(file);
};

describe("cycle file", () => {
  test("gives one doc per item", () => {
    const docs = docsOf(windsurfCamp);
    const cycle = docs.find((d) => d.kind === "cycle")!;
    const uuid = cycle.id.replace("cycle:", "");
    expect(cycle.body).not.toHaveProperty("prescriptions");
    const ids = docs.map((d) => d.id);
    expect(ids).toHaveLength(62);
    expect(ids).toEqual(expect.arrayContaining(["profile", "exercise:pull-up", `prescription:${uuid}:pull-up`]));
  });

  test("lists every schema error by path", () => {
    const problems = broken((file) => {
      file.cycle.prescriptions[6]!.exerciseId = "band-row";
      file.cycle.prescriptions[7]!.exerciseId = "cable-row";
    });
    expect(problems).toEqual([
      { path: "cycle.prescriptions[6].exerciseId", message: 'no exercise "band-row" in library' },
      { path: "cycle.prescriptions[7].exerciseId", message: 'no exercise "cable-row" in library' },
    ]);
  });

  test("blocks on lint findings", () => {
    const problems = broken((file) => {
      file.library[0]!.videoQuery = " ";
      file.library[1]!.videoQuery = " ";
    });
    expect(problems).toEqual([
      { path: "pull-up", message: "videoQuery is blank" },
      { path: "single-leg-rdl", message: "videoQuery is blank" },
    ]);
  });

  test("rejects text that is not JSON, and JSON that is no file", () => {
    expect(parseText("{", parse)).toEqual({ problems: [{ path: "", message: expect.stringContaining("not valid JSON") }] });
    expect(problemsOf(null)).toHaveLength(1);
  });
});

describe("backup", () => {
  let db: IDBDatabase;
  const freshDb = () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    return openDb();
  };
  beforeEach(async () => {
    db = await freshDb();
    await importDocs(db, docsOf(windsurfCamp));
  });

  test("restores into an empty app, deleted docs included", async () => {
    await remove(db, "exercise:pull-up");
    const before = await readAll(db);
    const text = toBackup(before);
    expect(text).not.toContain("unsent");

    const other = await freshDb();
    await importDocs(other, docsOf(JSON.parse(text)));
    expect(await readAll(other)).toEqual(before);
  });

  test("leaves out unfinished sessions", async () => {
    const session = (finishedAt: number | null): Change => ({
      id: `session:${crypto.randomUUID()}`,
      kind: "session",
      body: {
        startedAt: 1,
        finishedAt,
        pick: { state: { cycleId: "cycle:x", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
        exercises: [
          { exerciseId: "pull-up", slot: "strength", anchor: true, sets: 3, target: 5, restSec: 90, log: [null] },
        ],
        removed: [],
        trainedMinutes: finishedAt && 0,
      },
    });
    const finished = await put(db, session(2));
    await put(db, session(null));
    const { docs } = JSON.parse(toBackup(await readAll(db)));
    const kept = docs.filter((d: { kind: string }) => d.kind === "session");
    expect(kept.map((d: { id: string }) => d.id)).toEqual([finished.id]);
    expect(problemsOf({ format: "workout-backup", version: 1, docs })).toEqual([]);
  });

  test("checks envelopes and bodies", async () => {
    const backup = JSON.parse(toBackup(await readAll(db)));
    const at = (kind: string) => backup.docs.findIndex((d: { kind: string }) => d.kind === kind);
    const [cycle, exercise, prescription, profile] = ["cycle", "exercise", "prescription", "profile"].map(at) as [
      number,
      number,
      number,
      number,
    ];
    backup.docs[cycle].body.totalMinutes = 1;
    backup.docs[exercise].id = "exercise:other";
    backup.docs[prescription].body.restSec = -1;
    backup.docs[profile].updatedAt = "yesterday";
    backup.docs.push({ id: "x", kind: "note" });
    expect(problemsOf(backup).map((p) => p.path)).toEqual([
      `docs[${cycle}].body.totalMinutes`,
      `docs[${exercise}].id`,
      `docs[${prescription}].body.restSec`,
      `docs[${profile}].updatedAt`,
      `docs[${backup.docs.length - 1}].kind`,
    ]);
  });

  test("rejects a doc listed twice, a backup without a live cycle and another version", async () => {
    const backup = JSON.parse(toBackup(await readAll(db)));
    expect(problemsOf({ ...backup, docs: [...backup.docs, backup.docs[0]] })).toEqual([
      { path: `docs[${backup.docs.length}].id`, message: `duplicate id "${backup.docs[0].id}"` },
    ]);
    const cycleDeleted = backup.docs.map((d: { kind: string }) => (d.kind === "cycle" ? { ...d, deleted: true } : d));
    expect(problemsOf({ ...backup, docs: cycleDeleted })).toEqual([
      { path: "docs", message: "the backup holds no cycle, or only deleted ones" },
    ]);
    expect(problemsOf({ ...backup, version: 2 })).toEqual([
      { path: "version", message: "this app reads version 1 only" },
    ]);
  });
});
