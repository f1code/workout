# Workout app PRD: functional requirements

Status: draft · revised 2026-12-24 after design review
Scope: product behavior. Stack: appendix A.
Vocabulary: `CONTEXT.md`.

## 1. Summary

Offline-capable web app. User states a goal and equipment; AI generates a personal training cycle, later revised or extended on request. At each workout the user enters available minutes; a deterministic picker builds an ordered session with no AI and no network. User logs sets Hevy-style. Data follows the user between laptop and phone.

## 2. Goals

- G1 Session ready one tap after entering minutes, offline.
- G2 Sessions balance goal-specific work and general health at any training rhythm: three long sessions one week, five short the next.
- G3 AI calls rare and user-initiated: generation, revision, exercise requests. None at session time.
- G4 Plan and review on laptop, train on phone.
- G5 Picker quality measurable: automated harness plus in-app feedback.
- G6 One user first; data per user from the start.

## 3. Non-goals (v1)

- AI at session time.
- Shared exercise catalog, hosted media, social features.
- Exercises built by hand; new exercises come through AI (§6.2, §6.4).
- Dates on the goal, calendar-based phases, fixed weekly schedules, training reminders.
- Changing minutes per week during a cycle.
- Multiple equipment locations.
- Pausing an exercise; exercise-level thumbs-down. Swap covers today, ban covers for good.
- Supersets, circuits, warmup sets for lifts.
- lb; distance or machine-resistance logging.
- Invitations, admin screens, billing.
- Merge screens or conflict prompts between devices.
- Native apps, wearables, nutrition.

## 4. Users

- v1: owner, phone + laptop. Owner creates any further account by hand.
- Later: invited users, each with own account, library and cycle.

## 5. Screens

Sign-in · Enrollment · Home · Settings · Profile · Goal and generation · Cycle review · Session setup · Session run · Finish and feedback · History · Check-in · How-to sheet (overlay).

## 6. Requirements

Priority: **M** must v1 · **S** should v1 · **L** later.

### 6.1 Account and profile

- A1 M Sign in with a passkey: one button, nothing typed. Each user sees only own data. The owner's enrollment link registers the passkey; a later link replaces it and signs the account's devices out.
- A2 M Profile: equipment, experience level, age, limitations (free text). Weights in kg.
- A3 M App usable offline after first sign-in. The app checks the sign-in session only as it opens: an ended one shows sign-in and keeps local data.
- A4 M Onboarding notices: stop on pain; app gives no medical advice; profile and goal go to an AI service to build the cycle.
- A5 S Editing equipment or limitations on the profile screen offers a revision (§6.14). Additions through E4 or N11 skip the offer.
- A6 M Equipment: user writes it in own words. AI turns it into a list of items, each with an optional note ("hangs only") and available loads. User corrects the list on the profile screen.
- A7 M Local data belongs to one user. Sign out syncs first, then deletes it from the device after a confirmation that names what the server does not have, and needs network. Signing in as a user other than the device's last one deletes it too.

### 6.2 Goal and generation (needs network)

- P1 M Goal: free text ≤ 500 chars; minutes per week, default 135. No dates.
- P2 M One active cycle per user; older cycles archived.
- P3 M Generation shows progress; user may leave the screen; result appears when ready. It may pause on "AI has questions" (P11).
- P4 M Result: 3 phases, 25–30 exercises for the user's equipment: 4–6 anchors per phase, 12–15 rotating main exercises, plus warmups and cooldowns. Goal-specific and general-health work; at least one health anchor per phase.
- P5 M New exercises and prescriptions carry the fields in §8. Each prescription says why the exercise is in the cycle (`why`), reused library exercises included.
- P6 M Invalid output never reaches the user: system regenerates, max 2 retries, then shows an error with retry.
- P7 S Regenerate with comment: free-text steer ("less jumping, more grip").
- P8 M User accepts the cycle to activate it. New exercises enter the library on acceptance; rejected proposals leave nothing.
- P9 M AI operations limited to allowlisted users. Generation and revision: 5 per day together; a question round and its generation count as one. Exercise requests: E10.
- P10 M Cycle total = minutes per week × 12, in trained minutes, fixed at acceptance. Three equal phases.
- P11 M Before generating, AI may ask one round of up to 5 questions (equipment, limitations, experience, goal), each with suggested answers and free text. User may skip any; AI states its assumption in the proposal. Answers are saved to the profile.
- P12 M AI receives the library (names, patterns, equipment), favorites and bans. It reuses library exercises unchanged and writes only their prescription; it prefers favorites that fit the goal and may leave them out.
- P13 M When trained minutes reach the cycle total: prompt for a new goal; the last phase continues until a new cycle starts.

### 6.3 Cycle review

- V1 M Exercises grouped by slot; filters: phase, focus, anchor, favorite, banned. They combine. The phase filter opens on the current phase and also offers the whole cycle and the whole library, which adds the exercises outside the cycle.
- V2 M Per exercise: open how-to, favorite (§6.6), never again or restore (§6.5), make or unmake anchor (main exercises only; the app refuses a change that takes a phase over 6 or under 4 anchors, or removes its last health anchor). Deferred: set `videoUrl`; the search of H2 covers it.
- V3 M User marks survive AI revision, within C3.
- V4 M "Jump to next phase", with confirmation. No step back. Deferred.

### 6.4 Exercise requests (AI, needs network)

- E1 M From cycle review, at any time: free-text request. Two kinds: a need ("new exercise targeting my lower back") or a named exercise ("add cable pallof press").
- E2 M AI receives the request, profile, goal, cycle, library, favorites and bans. Returns 1–3 proposals for a need, 1 for a named exercise (plus the E4 alternative); each an exercise, new or from the library, with a prescription (§8).
- E3 M Proposals avoid duplicating cycle exercises. Where the cycle already covers the request, AI names those exercises; user may favorite them. Banned exercises stay out (§6.5); a request naming one gets the Restore offer (N5).
- E4 M Named exercise needing equipment outside the profile: proposal flags it and offers an alternative for owned equipment. Accepting the flagged one offers to add the equipment to the profile.
- E5 M User reviews each proposal (tags, targets, how-to), then accepts or rejects; may retry with a comment. Requests ask no clarifying questions.
- E6 M Accepted exercise joins the library and the active cycle: `source: requested`, rotating, priority 4, phases current and later (replacements: N8). Available offline to the next pick.
- E7 S Accepted exercise goes first among rotating picks until its first log (§7).
- E8 S "Never again" offers a replacement request (§6.5).
- E9 M Requested exercises pass the lint (§9.4).
- E10 M Limit: 20 requests per day, replacements included.

Command line, before the screen exists: `server/request.ts` takes a backup and a request, adds up to 5 main exercises (E2, E3, E6, E9) and writes a backup that the app merges (S4). Notes say what it left out and why, in place of the offers in E3 and E4. The user reviews the printout and the file. No daily limit.

### 6.5 Ban ("Never again")

- N1 M "Never again" on any exercise (how-to sheet in a session, cycle review, finish screen) bans it at once, offline too. Optional reason: hurts, dislike, no equipment, too hard, boring. The app asks for it after the ban; that sheet also holds Restore.
- N2 M The ban is a mark on the library exercise, with reason and date. It holds across cycles.
- N3 M Banned exercises never return. Picker skips them; generation, revision and exercise requests receive the list with reasons and leave them out.
- N4 M Lint rejects AI output naming a banned exercise. For reason `hurts`, the prompt also bars the same movement under another name.
- N5 M Profile lists bans. "Restore" lifts one, as it does right after the ban and in the how-to sheet of a banned exercise; the exercise returns where the active cycle still prescribes it.
- N6 S After a ban, app offers a replacement request, prefilled and editable: "Replace Overhead press (strength, vertical push). Reason: hurts."
- N7 S Replacement proposals keep the role (slot, pattern, phases) and follow the reason: hurts → different joint angle or lower load; no equipment → owned equipment; too hard → easier variant.
- N8 S Accepted replacement inherits the old prescription's priority, phases and anchor mark, and links to it.
- N9 S Mid-session: a ban skips the exercise's open sets, then, without a logged set, opens the swap sheet of the offline picker; the offer waits for the finish screen. Offline: the offer waits as a note on cycle review. A ban in cycle review skips the open sets too, while the session is one to resume; no swap sheet, and Restore there leaves them skipped.
- N10 S Lint sets the offer's weight: role still covered → small link; role now empty → warning naming the hole.
- N11 S Reason `hurts` offers to add a line to profile limitations.
- N12 S Three swaps of the same exercise in a row prompt "Never again?": swapped out in each of the last three sessions that proposed it, today's included, before start or mid-session. After a "no" it asks again at six.

### 6.6 Favorite

- W1 M Star on any exercise (how-to sheet in a session, cycle review, finish screen): on or off, offline too.
- W2 M The mark sits on the library exercise and outlives cycles.
- W3 M A favorite doubles the score of a rotating exercise, warmup or cooldown (§7); which anchors get picked stays the same. Phase, recovery guard, health hold and one-per-pattern still apply. A favorite stays rotating until the user makes it an anchor (V2).
- W4 M `priority` belongs to AI; the user steers with favorites.

### 6.7 Home

- O1 M Shows goal, cycle position ("9 h 20 of 27 h" above a bar with one segment per phase), trained minutes of the last 7 days against minutes per week, projected end date at the pace of the last 28 days, days since last session. Pace: trained minutes of the last 28 days, in every cycle, divided by the days since the first session, at least 7 and at most 28. After a break of over 28 days, the count starts at the first session after it.
- O2 M "Start workout" opens session setup.
- O3 M Resume banner while a session is active on this device.
- O4 S Check-in prompt when phases 1 and 2 end, and after "jump to next phase". It never blocks, shows once per boundary, and its dismissal syncs. Check-in stays available by hand.
- O5 M The phase changes on cycle position alone, read at session start.

### 6.8 Session setup

- T1 M Minutes: chips 15 / 30 / 45 / 60 + custom, range 15–120.
- T2 M App shows the proposed session: ordered exercises, sets × target, estimated minutes.
- T3 M Works offline; appears instantly.
- T4 M Reshuffle: another valid session for the same minutes. Swaps and removals clear; the exercises removed or swapped out stay out until setup closes. The app says when no other main exercise is left.
- T5 M Per exercise before start: swap, remove.
- T6 L Pin as planned session; the next start on any device offers it.
- T7 M Start.
- T8 M Swap offers up to 3 candidates ranked by picker score: same pattern first, then same slot with another pattern. Warmups and cooldowns: from their own slot. Main exercises: same pattern from any main slot. A candidate runs at `minSets` where its full sets do not fit, even past the minutes. It keeps the dose shown there, also after a change of minutes. A swap holds while its exercise is still proposed and the one swapped in is not; the last one can be undone. It changes today's session only. Mid-session: only an exercise without logged sets; its open card holds the control. Exercises removed, swapped out or skipped are no candidates. The session minutes less the estimated time of the logged sets bound the sets.

### 6.9 Session run

- L1 M Exercise list in order, current one expanded. Tapping a collapsed row expands it; checking the last set expands the next exercise.
- L2 M `measure` drives inputs: `weight_reps` (weight + reps), `reps`, `duration`, `weight_duration` (weight + seconds: loaded carries, weighted holds).
- L3 M Set row: target, previous value, input prefilled with target, check. Per-side timed sets (`duration`, `weight_duration`): a check for left and one for right, one value for both; uneven sides: enter the lower. Either goes first; the second logs the set. One side checked: the set stays open, and the check resets on a reload or a visit to Home, except while the other side's countdown runs.
- L4 M Check starts rest timer for `restSec`, replacing a running rest; ±15 s and skip; no rest at 0 s or without open sets: the check then ends a running rest without a sound, as does a skip that leaves no open set. Rest ends with sound and vibration. Timer and session clock sit in a sticky bottom bar. A locked phone or another app in front may mute the sound; the iPhone silent switch does. After an app switch that stopped the sound, the app tries once to restart it. If that fails, the bar of a running timer says "Sound off." and any tap in the app turns it on. iPhones do not vibrate.
- L5 M Timed sets: countdown with start/stop; logs actual seconds. `weight_duration`: Start needs a valid weight; the set logs that weight, whatever the field says later. 5 s lead-in before each run. Per side: one start runs left, then right as long as left, and logs one value. One side checked: start runs the other only. A check or uncheck on the running set stops its countdown.
- L6 M Per-side exercises show "each side". Those not timed keep one check per set and say "One set = left and right. Check after both."
- L7 M Add or remove a set.
- L8 M The how-to sheet of the open card (H1) also holds the actions on its exercise: swap, skip, favorite, never again. A harder variant's sheet does not. For a banned exercise never again reads "Restore". Skip drops the open sets and keeps the logged ones; the row stays, with "Add back". Swap and skip stop a countdown of that exercise, which logs nothing; a rest keeps running.
- L9 L Add an exercise from the cycle.
- L10 M Adjust remaining time mid-session ("10 min left", "+10 min"): app trims or extends the remaining list (§7).
- L11 M Session clock and remaining estimate visible.
- L12 M Screen stays on, until 15 min pass without a logged set, a swap, a skip or a timer.
- L13 M Session survives app close and resumes on the device that started it. Idle for 12 hours, it closes as of the last change and keeps the logged sets. Without logged sets it stays open; Start overwrites it. A swap, before start or mid-session, or a skip keeps it resumable for 12 hours after the last change.
- L14 M Finish at any point; unfinished exercises count as skipped; the session doc marks only those the user skipped. Home discards an unfinished session after a confirm; its logged sets do not count.
- L15 M First time on a weighted exercise: weight blank, user enters it.

### 6.10 Progression (no AI)

- R1 M `weight_reps`, `weight_duration`: all sets at one load and at the top of the range → next target takes the next available load for that equipment (A6), at the bottom of the range. Until then: same load, lowest logged reps + 1, or lowest time plus the step of R3, up to the top.
- R2 M `reps`: lowest logged reps + 1, up to the top of the range; there, suggest `harderVariant`. A suggestion is a line of text on the open card; its name opens the how-to. None when the variant is banned, missing from the library or in the cycle.
- R3 M `duration`: lowest logged time + 5%, minimum 5 s, up to the top of the range; there, suggest `harderVariant` as in R2.
- R4 M Targets derive from logged history.
- R5 S User overrides a target in the session; the next target follows from what was logged.
- R6 M At the heaviest available load and the top of the range: `weight_reps` adds reps past the range, up to +5, then suggests `harderVariant` as in R2. `weight_duration` keeps load and time and suggests it at once.
- R7 M `weight_reps`, `weight_duration`: bottom of the range missed in two consecutive exposures → load drops 10%, rounded down to an available load, or to the lightest when none is that low; a load already at or under the lightest stays. Reps or seconds at the bottom.
- R8 M No session for 14+ days → the first target of each exercise drops 10%: reps or seconds, never under the bottom of the range. `weight_reps` and `weight_duration` keep their load unless the reps or seconds would go under the bottom or the range changed; then the load drops as in R7.
- R9 M A revision or a new cycle changes a range → `weight_reps`, `weight_duration`: keep the last load; target the bottom of the new range. `reps` and `duration` follow the log, kept in the new range.
- R10 M Sets at different loads: the heaviest load with a set at the bottom of the range or above counts, else the heaviest. A set at another load blocks a rise.
- R11 M Logged load not in the list: a rise takes the next listed load above it, a drop the highest listed load at or under 90%. No load list: the load stays.

### 6.11 How-to

- H1 M Tap the exercise name (in the expanded card during a session, anywhere else in lists) → sheet: why, setup, steps, cues, mistakes, "Watch video". Why: what the exercise trains and how that serves the goal, from the session's cycle; in history, from the active cycle. No text or no prescription there: no section. Exceptions: swap candidates, where a tap swaps; cycle review rows, where a tap opens the detail and its title the sheet.
- H2 M Video: `videoUrl` when pinned, else YouTube search for `videoQuery`.
- H3 M Text works offline; video button disabled offline.
- H4 S Open card shows up to three cues inline; collapsed rows badge never-done exercises.
- H5 L "Rewrite how-to" request for an unclear exercise; user accepts the new text.

### 6.12 Finish and feedback

- F1 M Finish screen: totals, 👍/👎 for the session, tag chips, free text; star and "never again" per exercise. Feedback optional.
- F2 M Tags by culprit:
  - Picker: `bad order`, `too long`, `too short`, `repetitive`, `unbalanced`.
  - Cycle: `wrong for goal`, `hurts`, `dislike`, `how-to unclear`.
  - Progression: `too easy`, `too hard`.
- F3 M "Never again" from the finish screen follows §6.5.
- F4 M Each feedback keeps what the picker saw and produced, so the harness can replay it.
- F5 S Same feedback form on a previewed session.
- F6 M Session-level feedback changes nothing automatically in v1.

### 6.13 History

- Y1 M Session list: date, trained minutes, exercise count, rating.
- Y2 M Session detail: every set.
- Y3 M Per-exercise history across cycles: past sets by date, best set.
- Y4 S Edit or delete a past session. Deleting removes its trained minutes.
- Y5 L Charts.

### 6.14 Check-in revision (AI, needs network)

- C1 S Summary: sessions, trained minutes, coverage by pattern, skip and swap counts, exercises stuck at the heaviest load, feedback highlights.
- C2 S User adds free-text wishes. Revisions ask no clarifying questions.
- C3 S Revision may add exercises, drop them and change prescriptions; library exercises stay as they are. Proposal shown as one diff. Drops of favorites, requested exercises and user-made anchors are flagged with AI's reason.
- C4 S User accepts or rejects the diff whole; may retry with a comment ("keep the swings"). Accept keeps library, history and user marks.

### 6.15 Multi-device and offline

- S1 M Everything works offline except sign-in, sign-out, generation, revision, exercise requests, video.
- S2 M Changes on one device appear on the other once both have been online.
- S3 M Latest edit wins per item, by the time of the edit; at equal times the server's copy wins. Items: exercise, prescription, session, profile.
- S4 M Export and import all data as JSON. With a cycle in the app, import merges a backup of that cycle: S3 per item, at equal times the app's copy stays.
- S5 M Installable on the phone home screen.
- S6 M A running session stays on its device and reaches the other when finished.
- S7 M A new device offers import only after its first pull. Two devices that each loaded a cycle: the newest counts, and sessions of the other stop counting toward the cycle position.
- S8 M A failed sync loses nothing and retries at the next trigger. The app names a sync problem only when waiting does not fix it.

### 6.16 Usability

- U1 M Phone: one-handed, large targets. Laptop: list + detail side by side.
- U2 M Light and dark, following the system.
- U3 M Keyboard navigable; every control labeled.

## 7. Picker behavior

Starting point; the harness tunes the parameters (§12).

1. Phase: the third of the cycle total that holds the cycle position; past the total, the last.
2. Candidates: exercises prescribed for the current phase and unbanned.
3. Reserve warmup (10%, min 3 min) and cooldown (5%, min 2 min) from minutes. The rest is main time.
4. Recovery guard: a pattern trained in a strength or power slot under 36 h ago leaves those slots. The 36 h run from the start of that session. Only exercises with a logged set count, in the slot the log names.
5. Pass 1, anchors: take anchors by days since last done, longest first, skipping those the guard blocks, until anchor time passes half the main time. The anchor that crosses the half stays. At least one where it fits. Under 15 min of main time the anchor runs at `minSets`. Unused anchor time passes to pass 2.
6. Pass 2, rotating: score = `priority × favorite × staleness × slotWeights[slot]`. `favorite` = 2 or 1, for warmups and cooldowns too. `staleness` = days since this exercise was last done, minimum 1; never done = 14. Slot weight 1 where the phase names none. Greedy fill by score until budget. One exercise per pattern before repeats, anchors' patterns included. Shrink the last pick to `minSets` to fit.
7. Health hold: with 25+ min of main time (sessions of 30 min and up), pass 2 holds 30% of main time for `focus: health`, anchors counted. A goal exercise may use only the time left after what health is still owed; health exercises may use all of it. Score order and one-per-pattern stand. Step 9 has no hold. Where no health exercise fits the gap, health gets under 30%.
8. Requested exercise without a logged set in any cycle (E7): first in pass 2, where budget and guard allow; by score among several. It overrides one-per-pattern and the health hold.
9. Pick warmups matching the patterns of the main picks; cooldown likewise. Then spend the leftover of the whole budget: add rotating exercises by the rules of steps 6 and 8, then add sets to main picks below `sets`, anchors included, even under 15 min of main time. Refuse a set that takes anchor time past half the main time plus one anchor. A session still under 85% of its minutes then gives warmups and cooldowns every set that fits, up to `sets`; mid-session adjust does not.
10. Order by slot: warmup → power → strength → accessory → core → conditioning → cooldown. Within slot: anchors, then score descending.
11. Ties: seeded hash of exercise id. Same inputs give the same session.
12. Where the phase holds too few exercises for the minutes, the picker fills what it can and shows the shorter estimate.

Expected: 1 / 2 / 3 / 4 anchors at 15 / 30 / 45 / 60 min; 6–11 exposures per anchor per phase.

Time estimate per exercise: `sets × (work + restSec) + 45 s`; `work` = target reps × 3 s, or target seconds; doubled for per-side. Target: from progression (§6.10). After 3 logs, multiply by that exercise's observed/estimated ratio.

Trained minutes of a session: the same estimate over the sets logged. Frozen when the session finishes.

Cycle position: sum of trained minutes, plus jump credit. "Jump to next phase" credits the minutes missing to the next boundary.

Mid-session adjust (L10): rerun both passes on the remaining time.

- Exercises with a logged set and the cooldown stay, even past the remaining time; the estimate shows what they need. Other exercises banned since the session started leave.
- Main time = time of the logged sets of main exercises + remaining time − open warmup and cooldown sets. Once a main exercise has a logged set, the anchor half ignores warmups without one: they may go. Main exercises that stay count toward the anchor half, the health hold and one-per-pattern.
- Less time: no exercise joins. Until a main exercise has a logged set, warmups keep 10% of the remaining time, min 3 min. Anchors stay up to half of main time, longest since last done first. The rest goes lowest score first; the last to go shrinks instead, not under `minSets`, where that is enough. An exercise whose prescription left the cycle scores 0.
- More time: main exercises join by steps 5 to 8, below the last logged one, in slot order. What the session held before stays out.
- Time left over adds sets by step 9 to main exercises without a logged set.

Reshuffle (T4): new seed; the exercises removed or swapped out since setup opened leave the prescriptions, and no longer count as a harder variant to suggest; staleness of the main picks halves in both passes, once per proposal shown since setup opened. Where the result holds no main exercise outside the last proposal, the picker rebuilds it with the best-scoring allowed one that fits: an anchor goes first in pass 1, a rotating exercise first in pass 2, exempt from one-per-pattern and the health hold.

## 8. Cycle content

Cycle: `{ goal, minutesPerWeek, totalMinutes, phases, prescriptions }`

Phase: `{ name, slotWeights: { strength: 3, conditioning: 1 } }`

Exercise (library; belongs to the user, outlives cycles):

```jsonc
{
  "id": "pallof-press", "name": "Pallof press",
  "pattern": "anti-rotation", // fixed vocabulary, defined with the schema
  "measure": "reps",         // weight_reps | reps | duration | weight_duration
  "perSide": true,
  "equipment": ["band"],     // names of profile items
  "harderVariant": null,
  "howTo": { "setup": "", "steps": [], "cues": [], "mistakes": [] },
  "videoQuery": "pallof press band tutorial",
  "videoUrl": null,          // user
  "favorite": false,         // user
  "ban": null                // user: { reason, date }
}
```

Prescription (one exercise in one cycle):

```jsonc
{
  "exerciseId": "pallof-press",
  "slot": "core",            // warmup|power|strength|accessory|core|conditioning|cooldown
  "focus": "goal",           // goal | health
  "why": "Deep abs and obliques. Keeps the trunk steady against the sail's pull.", // ≤ 200 chars; optional, absent in older cycles
  "anchor": true,
  "anchorByUser": false,
  "priority": 4,             // 1-5, set by AI
  "phases": ["base", "build"],
  "sets": 3, "minSets": 2,
  "reps": [8, 12],           // or "seconds": [30, 60]
  "restSec": 60,
  "source": "generated",     // generated | requested
  "replaces": null           // exerciseId it replaced
}
```

Profile equipment item: `{ name, note, loads }`, e.g. `{ "name": "dumbbells", "note": "pairs", "loads": [4, 6, 8, 10, 12] }`.

## 9. Quality harness

### 9.1 Setup

- `npm run harness` runs it; `npm test` includes it. Code in `harness/`, outside the app.
- `simulate(file, schedule, seed, picker) → sessions[]`, each with its picker input. `file`: profile, library and cycle. Fake clock, simulated user completes every set at target, a first load being the lightest listed, until trained minutes reach the cycle total.
- Schedules, as `[days since last session, minutes]`, repeating; 20 seeds each:
  - 3×/week: `[2,45] [2,45] [3,45]`
  - 5×/week: `[1,25] [1,25] [1,25] [1,25] [3,25]`
  - daily: `[1,15]`
  - erratic: `[1,60] [10,20]`
  - mixed: `[2,30] [1,15] [2,60] [1,20] [1,45] [3,120]`
  - fixed length, 1–4 days apart: 17, 18, 19, 120 min
- Fixtures: one hand-checked frozen cycle + ~5 generated for varied goals.
- Hand-checked fixture: "prepare for a windsurf camp"; bands (10, 20, 30 kg), dumbbell pair (2–10 kg each, 2 kg steps), single dumbbell (2–18 kg, 2 kg steps), mat, pull-up bar, elliptical; 135 min per week.
- Random-picker baseline: random exercises for the phase at full sets, added while they fit, sorted by slot. Must miss anchors on each schedule except 120 min, which holds nearly the whole phase, and score worse on tier 2.

### 9.2 Tier 1: invariants per session (CI)

- Estimated time within 85–100% of budget. The floor falls away once every allowed main exercise (prescribed for the phase, unbanned, not guarded) is in at full sets.
- Slot order monotonic; warmup first, cooldown last.
- Slot, anchor flag and time estimate of each exercise match its prescription.
- No duplicate exercise; recovery guard holds; sets ≥ `minSets`.
- Only exercises prescribed for the phase at the cycle position, unbanned.
- At least one anchor where an allowed one fits; anchor time at most half the main time plus one anchor.
- Same inputs → same output.
- Reshuffle brings a main exercise from outside the last proposal where the pool allows: an allowed one fits at `minSets`, an anchor in main time, a rotating one in main time less anchor time.
- 15 and 120 min produce a usable session.

### 9.3 Tier 2: metrics over a full simulated cycle (CI, snapshot committed)

- Exposures per anchor per phase, at least 6; longest gap per anchor.
- Longest gap per pattern.
- Goal vs health time share, per schedule.
- Rotating pick frequency rises with `priority`; a favorite comes up about twice as often.
- Distinct exercises per month; share of the cycle never picked.
- Slot time mix shifts across phases.
- 30 and 35 min sessions share most exercises.

### 9.4 Lint (harness, generation, revision, exercise requests)

Lint returns every finding, each naming the rule and the item. Main exercise: any slot except `warmup` and `cooldown`. Rotating: main, not `anchor`.

Always:
- Each phase has all 7 slots, and all 12 patterns among its main exercises.
- 4–6 main anchors per phase, at least one with `focus: health`.
- Durations plausible: reps 1–30; seconds 10–1200 in `conditioning`, 10–120 elsewhere; `restSec` 0–300. Estimates (§7, top of range): warmup ≤ 3 min and cooldown ≤ 2 min at `minSets`; any exercise ≤ 25 min at `sets`.
- Priorities spread among rotating exercises: at least 3 distinct values, none held by more than half.
- Ids, `harderVariant` and `replaces` resolve.
- Equipment of each prescribed exercise exists in the profile. After an AI call, of new exercises too.
- Each `weight_reps` and `weight_duration` exercise, same scope, names exactly one equipment item with loads (R1 needs a load list).
- Every exercise: ≥ 2 how-to steps, non-empty `videoQuery`. After an AI call, only new exercises.

After an AI call, against the library from before it:
- No banned exercise prescribed.
- New exercises: no `videoUrl`; no name matching another library exercise, ignoring case and punctuation.
- Library exercises unchanged, none missing.

Lint leaves P4's counts (25–30 exercises, 12–15 rotating) alone: requests (E6) may outgrow them.

### 9.5 Feedback cases

- Script exports feedback to `eval/cases/*.json`.
- 👎 case: its implied rule becomes a tier 1 invariant or tier 2 metric; the case stays as regression test.
- 👍 case: replay under the new picker, report overlap with the liked session.
- Trend: 👎 rate and skip/swap rate per picker version.

### 9.6 Deferred

- LLM judge calibrated on feedback labels.
- LLM-authored session as upper baseline.

## 10. Success measures (proposed)

- Tier 1 passes on all fixtures × schedules.
- Actual session duration within ±15% of requested in 80% of sessions.
- Skip + swap under 15% of picked exercises.
- Owner completes a full cycle on the app alone.

## 11. Functional milestones

- M0 Picker + fixture cycle + harness. No UI. Tests the biggest risk first.
- M1 Train flow on one device: setup, run, progression, how-to, history, favorite, ban. Cycle imported from a file.
- M2 Profile, goal, generation with question round, cycle review, exercise requests, replacements.
- M3 Sign-in + multi-device.
- M4 Feedback, case export, duration calibration.
- M5 Check-in revision.

## 12. Open

Parameters the harness tunes (§7): anchor half, recovery guard 36 h, health hold 30% at 25+ min, favorite factor 2, never-done staleness 14, `minSets` threshold 15 min, warmup and cooldown sets under 85% fill.

Known effects to watch:
- The picker fills 85–100% of entered minutes, so a cycle runs about a week longer than 12 weeks of entered minutes. The projected end date (O1) shows it.
- Short sessions get no health hold; the health anchor and rotation carry health work there. Move to a trailing 14-day target if the share drifts.

Fixture dumbbells: 2 handles, plates 8 × 1 kg + 4 × 2 kg, 20 kg in all; handles assumed 2 kg each. One set of plates yields two profile items (pair, single).

## Appendix A. Stack

Decided 2026-12-25; see `docs/adr/`. Hosting (image, Dokku app) ships with the MVP: a phone installs the app only from HTTPS, and a later change of origin would strand its local data. Sign-in and sync follow the MVP; M2 runs on the dev middleware until LLM jobs land on the server.

- Frontend: Vite + React + TypeScript, hand-written service worker, IndexedDB. React over Preact: the service worker caches the bundle, so the size gain is one load per device; React matches GradeBee and keeps Clerk's SDK open for invited users.
- `core/` (picker, schema, lint, progression, prompt builder): pure TypeScript, `now` passed in. Erasable syntax only (`erasableSyntaxOnly`, imports carry `.ts`): browser, harness and server run one copy, unbuilt on the server.
- Server: Node 26 LTS running `.ts` directly. `node:http`, no framework. `node:sqlite` (release candidate in 26; fallback `better-sqlite3`). Routes: static files, sign-in, sync, LLM operations.
- Host: GradeBee's VPS, as a second Dokku app `workout` at `workout.f1code.com`, laid out as GradeBee (`docs/deployment.md` there). Server-level setup is done: Dokku, Let's Encrypt plugin, GHCR login, AWS CLI. Dokku nginx handles TLS and gzip.
- Image: one Dockerfile. Stage 1 `vite build`; stage 2 `node:26-alpine` with server, `core/` and `dist/`, non-root user. Server serves the SPA and `/api/*` on one port.
- Data: SQLite at `/data/workout.db`; host dir `/data/workout` attached with `dokku storage:mount`. Tables created at start with `CREATE TABLE IF NOT EXISTS`; add an `app.json` predeploy migration when a change needs one.
- Deploy: repo on GitHub. Actions on push to `main`: tests → build image → push to GHCR → `dokku git:from-image`. `app.json` startup check on `/health`. Secrets through `dokku config:set`.
- Backup: host cron every 6 h, `ops/backup-db.sh`: `.backup` to Workout's own bucket under `workout/db/`, WAL checkpoint after. The bucket deletes objects after 30 days.
- Skipped until needed: review apps per PR.
- Auth: passkey (WebAuthn) + session cookie. Owner creates accounts by hand (§4): `server/enroll.ts` prints a one-time enrollment link, `<origin>/enroll#<token>`, valid 24 h, one live link per account.
- Passkeys: discoverable, no attestation, any passkey manager, user verification `preferred`; verified with `@simplewebauthn/server`. One per account: the manager syncs it, and the browser's QR flow covers a device outside that sync. RP ID is the hostname of `ORIGIN`, so a change of domain invalidates every passkey.
- Sign-in session: random token, stored hashed, in an `HttpOnly; Secure; SameSite=Strict` cookie; one year, renewed when the app opens. `/api/*` answers 401 without one, except sign-in and enrollment. One function, `userOf(req)`, maps a request to its `user_id`.
- The signed-in user's id sits in `localStorage`: with it the app opens without the server.
- Tests: Vitest for `core/`, harness and server.
- Storage: one `docs` table. Envelope `{id, kind, body, updatedAt, deleted}`, server adds `user_id`, `seq`; every query filters on `user_id`. Kinds: `profile`, `exercise` (holds favorite and ban), `cycle`, `prescription`, `session`, `feedback`.
- `seq` orders one user's writes: the server's time in ms, or the user's highest `seq` + 1 when that is higher. The server checks the envelope only: it stores any kind and any JSON object as `body`. Deleted docs keep their body and stay for good.
- Sync: pull `seq > cursor`, then push changed docs; on app open, on each return to the front, on `online`, after session finish and import, before sign out. A running session stays local until finished; export omits it too.
- The sync cursor sits in `localStorage`. It moves only after the app has stored every pulled doc: a doc this version cannot read keeps it in place, so a later version gets the doc again. A present cursor marks the first pull as done.
- An edit takes the later of now and the replaced doc's `updatedAt` + 1: a clock set ahead on one device does not block later edits on another.
- Push: `POST /api/docs` with `{docs}`, at most 1 MB, answers 204. It stores all docs or, when one is malformed (400), none. A doc replaces the stored one only when its `updatedAt` is later (S3); others are skipped without error.
- Pull: `GET /api/docs?cursor=N` answers `{docs, cursor}`: docs with `seq > N`, deleted ones and the device's own included, and the user's highest `seq`. No paging.
- Push and pull need the header `X-User`: the user id in `localStorage`. The server answers 401 when it differs from the sign-in session's user, as after someone else enrolls in the same browser. Neither renews the sign-in session.
- Session doc keeps pick input `{state, now, seed, pickerVersion}` and its trained minutes; `state` is `{cycleId, cyclePosition, minutes}`: references, no snapshot; each logged exercise keeps its `restSec`, so trained minutes stay computable after a revision drops the prescription. `trainedMinutes` is null until `finishedAt` is set, then frozen. Each exercise has `log`: one `{value, weightKg}` per set row, null = not logged; `value` is reps or seconds, `weightKg` is null without weight. Each exercise also keeps its `weightKg` target (null = none, or the user enters it), the `range` it is logged under and `suggestHarder`, so sync or a reload mid-session moves no target. The three are optional: older sessions lack them. `skipped` is true on an exercise the user skipped, absent otherwise; its `log` keeps the nulls. Three more are present only when not empty: `pick.shown` (the main picks of each proposal a reshuffle replaced), `pick.leftOut` (the exercises removed or swapped out before a reshuffle) and `swaps` (`{from, to}` in order, before start and mid-session; swapping back drops the entry). `removed` holds ids after the swaps. Replay: pick without `leftOut`, apply `swaps`, drop `removed`. Feedback doc keeps a full replay snapshot.
- The running timer sits in `localStorage`, tagged with the session's `startedAt`; it never syncs.
- Four LLM operations. Generate (with optional question round) and revise share one schema; exercise requests have their own, `RequestReply`, built from its exercise and prescription shapes; so has equipment conversion (A6), `ProfileReply`. Server builds the prompt, calls the model, lints, retries (P6) and enforces allowlist and limits (P9, E10).
- LLM operations run as jobs, detached from the request: POST returns a job id, client polls (P3). Dokku nginx cuts requests at 60 s (`proxy-read-timeout`; GradeBee task 200). Pending proposals live in a `jobs` table outside `docs`, so a rejected one leaves nothing (P8).
- LLM prod: Messages API, `claude-opus-5-6`, structured output; org needs 30-day data retention.
- LLM dev: `claude -p` on the Claude Code login, called by `server/generate.ts`, `server/profile.ts` and `server/request.ts`: no setting sources, built-in tools, MCP servers or auto memory; `ANTHROPIC_API_KEY` unset. Disk cache `.cache/llm/`, keyed by hash(prompt, `claude` arguments): schema, model, effort and system prompt among them. The first browser caller adds dev middleware: same handler as prod, transport differs. Confirm prompt changes on the prod path.

Reasons and rejected options: `docs/adr/` 0001 (Node, shared `core/`), 0002 (Dokku, SQLite), 0003 (LLM jobs).

Open:
- A deploy restarts the container and kills a running job; user retries. Restart unfinished jobs at boot if that bites.
