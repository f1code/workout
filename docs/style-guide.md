# Style guide

## Direction

Ink on chalk-grey, one high-visibility yellow.

- Yellow means "act now or earned": primary button, checked set, filled cycle position, timer bar while a rest or countdown runs. Nothing else is yellow.
- Yellow is a fill under ink text, never a text colour. One yellow serves both themes; ink on it reads 12.4:1 in sun or in a dim garage.
- Numbers carry the screen: cycle position, timer and set inputs use heavy tabular figures, large enough to read at arm's length.
- Controls have 2 px borders and 48 px targets. One card per screen at most: the current exercise.
- Primary action sits at the bottom, under the thumb.

Rejected: system font with a teal accent. Teal needs a different shade per theme to pass contrast as text and as fill, and reads as "done" green beside a checked set. Kept from that suggestion: system font and the dumbbell.

Rejected: a condensed webfont for numerals. System fonts on both phones have tabular figures at weight 800; cost 0 kB.

## Tokens

```css
:root {
  color-scheme: light dark;

  --bg:          light-dark(#EEF0F4, #15181F);
  --surface:     light-dark(#FFFFFF, #20242E);
  --ink:         light-dark(#14171F, #F2F4F8);
  --muted:       light-dark(#4F5666, #A9B0BF);
  --line:        light-dark(#D3D8E0, #343A48);
  --border:      light-dark(#697184, #808899);
  --track:       #687080;
  --accent:      #FFD21F;
  --on-accent:   #14171F;
  --accent-edge: light-dark(#14171F, #FFD21F);
  --danger:      light-dark(#B42318, #FF9C91);
  --danger-bg:   light-dark(#FDECEA, #3A1E1C);
  --focus:       light-dark(#14171F, #FFD21F);

  --font:      system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --text-s:   0.875rem;
  --text-m:   1.0625rem;
  --text-l:   1.375rem;
  --text-xl:  2rem;
  --text-num: 3.5rem;

  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 0.75rem;
  --space-4: 1rem;
  --space-5: 1.5rem;
  --space-6: 2rem;
  --space-7: 3rem;

  --radius-control: 8px;
  --radius-surface: 16px;
  --stroke: 2px;
  --target: 3rem;
  --target-primary: 4rem;

  --fast: 120ms;
  --slow: 200ms;
}
@media (prefers-reduced-motion: reduce) {
  :root { --fast: 0ms; --slow: 0ms; }
}
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
```

## Color

Ratios computed with the WCAG 2 formula (script, not estimate). Text needs 4.5, control edges and fills need 3.

| Pair | Use | Light | Dark | Min |
|---|---|---|---|---|
| `--ink` on `--bg` | body text | 15.70 | 16.13 | 4.5 |
| `--ink` on `--surface` | card text, inputs | 17.92 | 14.09 | 4.5 |
| `--muted` on `--bg` | secondary text | 6.45 | 8.16 | 4.5 |
| `--muted` on `--surface` | secondary text in card | 7.35 | 7.13 | 4.5 |
| `--on-accent` on `--accent` | primary button, timer bar | 12.36 | 12.36 | 4.5 |
| `--danger` on `--bg` | error text | 5.76 | 8.81 | 4.5 |
| `--danger` on `--surface` | error text | 6.57 | 7.70 | 4.5 |
| `--danger` on `--danger-bg` | error heading, path | 5.75 | 7.53 | 4.5 |
| `--ink` on `--danger-bg` | error message | 15.67 | 13.80 | 4.5 |
| `--border` on `--bg` | control edge | 4.28 | 4.99 | 3 |
| `--border` on `--surface` | input, check edge | 4.89 | 4.36 | 3 |
| `--track` on `--bg` | unfilled position | 4.36 | 3.57 | 3 |
| `--accent` on `--track` | filled position | 3.44 | 3.44 | 3 |
| `--accent-edge` on `--bg` | yellow control edge | 15.70 | 12.26 | 3 |
| `--focus` on `--bg` | focus ring | 15.70 | 12.26 | 3 |
| `--focus` on `--surface` | focus ring | 17.92 | 10.71 | 3 |

Lowest text ratio: light 5.75 (`--danger` on `--danger-bg`), dark 7.13 (`--muted` on `--surface`). Lowest non-text: 3.44 in both (`--accent` on `--track`).

Rules:

- `--accent` never colours text or icons. Text on it is `--on-accent`, never `--muted`.
- Yellow on a light ground gets a `--accent-edge` border; yellow on white alone is 1.4:1.
- `--track` sits on `--bg` only (2.85 on dark `--surface`).
- `--line` divides, it marks no control. Control edges use `--border` or `--ink`.
- `--danger` marks import and validation errors only.

## Type

System font, weights 400, 600, 800 (700 for exercise names and inputs).

| Token | Size | Line height | Weight | Use |
|---|---|---|---|---|
| `--text-s` | 14 px | 1.4 | 400, 600 | captions, phase names, set-row labels |
| `--text-m` | 17 px | 1.45 | 400, 600 | body, buttons, list rows |
| `--text-l` | 22 px | 1.25 | 700, 800 | exercise name, set inputs, primary button |
| `--text-xl` | 32 px | 1.1 | 800 | screen title, goal |
| `--text-num` | 56 px | 1 | 800 | cycle position, rest timer |

- Numbers: `font-variant-numeric: tabular-nums`; at `--text-num` add `letter-spacing: -0.02em`.
- Sentence case everywhere. No all-caps labels.
- `--font-mono` for JSON paths in import errors, nowhere else.
- Body lines stay under 38 rem.

## Spacing and radii

- Spacing steps: 4, 8, 12, 16, 24, 32, 48 px. Screen edge padding `--space-4`. Between blocks `--space-5`. Inside a set row `--space-2`.
- `--radius-control` (8 px): buttons, inputs, checks. `--radius-surface` (16 px): card, error panel. Position segments 4 px.
- No shadows. Depth comes from `--surface` on `--bg`.
- Laptop, from 48 rem wide: list and detail side by side, each column at most 30 rem (see List and detail). Media queries cannot read custom properties, so write `48rem` literally.

## Components

**Button.** Min height `--target`, `--stroke` border, `--radius-control`, weight 600.
- Primary: `--accent` fill, `--on-accent` text, `--accent-edge` border, height `--target-primary`, full width, `--text-l` at 800. One per screen, at the bottom. Session setup keeps it in a sticky bar, Back on its left. Finish follows the last exercise in a session, not sticky, Back on its left: the timer bar takes the bottom edge.
- Secondary: transparent, `--ink` border and text.
- Link drawn as a button (Watch video): secondary, no underline.
- Reshuffle: secondary, full width, session setup, between the status line and the exercises. Invalid minutes: disabled, "Reshuffle (check minutes)". When the new session has no new main exercise, the status line says "About 28 min. Reshuffle found no other main exercise."
- Start set: secondary, full width of the card, below the set rows. Names the first open row ("Start set 2"), and the side when the other is checked ("Start set 2, right side"). `duration` and `weight_duration` only; hidden while a countdown runs.
- Quiet: no border, underlined `--ink` text, still 48 px tall. For Settings on Home, Export data, Import backup, Discard session, Sign out, Add a set, Remove set, Past sets, Swap, Remove, Add back, Never again, and Restore in Cycle review.
- Disabled: `--muted` text, `--line` border. Say why in the label ("Watch video (offline)").
- Pressed: `scale(0.97)` over `--fast`.

**Chip.** Radio button drawn as a control: min 48 × 48 px, `--stroke` `--border` edge, `--radius-control`, weight 600. Selected: `--ink` fill, `--bg` text. Chips in a row wrap. Several at once: checkboxes, as in the Cycle review filters.

**Select.** Native `<select>`, label above at 600: 48 px tall, `--surface`, `--stroke` `--border`, `--radius-control`, weight 600, `--ink` arrow at the right.

**Card.** `--surface`, 1 px `--line`, `--radius-surface`, padding `--space-4`. Marks the current exercise in a session. Home, empty state and collapsed rows use no card.

**Cycle position.** Number at `--text-num` ("12 h 40"), then "of 27 h" in `--muted`. Below: three equal segments, one per phase, 16 px tall, `--track`, filled with `--accent` from the left. Below: phase names at `--text-s`; current phase in `--ink` at 800, others `--muted`. Mark up as `role="progressbar"` with `aria-valuetext="12 h 40 of 27 h, Build"`.

**Home stats.** Below the cycle position, `--text-m` `--ink`, one paragraph each, gap `--space-2`. No heading, no card, no yellow.
- "95 of 135 min, last 7 days". The first number may exceed the second.
- "At your pace the cycle ends about 14 Mar 2027". Before the first session: "The end date shows after your first session". After 28 days without trained minutes: "No end date: no trained minutes in the last 28 days".
- At the cycle total, in place of the date: "Cycle complete. Time for a new goal. Until then, sessions continue the Peak phase."
- "Last session: today", "yesterday", "3 days ago". No finished session, no line.

**Error list.** Panel: `--danger-bg`, `--stroke` `--danger` border, `role="alert"`. Heading names the file and the count. One line says nothing was imported. Each item: JSON path in `--font-mono` `--danger`, message below in `--ink`, items split by a 1 px `--danger` rule. Import buttons stay under the panel.

**Set row.** Grid `1.25rem 1fr 4rem 3.25rem 3rem`, gap `--space-2`: set number, last value (`--muted` `--text-s`), weight, reps, check. One header row labels the columns; each input also carries an `aria-label`.
- Input: 48 px tall, no side padding, letter spacing −0.04em so "102.5" fits, `--surface`, `--stroke` `--border`, `--text-l` 700, centred, `inputmode="decimal"` or `"numeric"`.
- Check: 48 × 48, `--surface` with `--border` edge; checked: `--accent` fill, `--accent-edge` border, `--on-accent` tick.
- Checked row: inputs lose border and fill, values stay `--ink`.
- `reps` and `duration` measures drop the weight column: `1.25rem 1fr 4rem 3rem`. 1200 s needs the wider input.
- Per-side `duration`: two checks under "L" and "R", `1.25rem 1fr 4rem 3rem 3rem`, labeled "Set 1 left" and "Set 1 right". One side checked: the inputs stay editable. A logged set shows both checked.
- `weight_duration`: weight, seconds, check, `1.25rem 1fr 1fr 3rem`; per side two checks, as for `duration`, `1.25rem 1fr 1fr 3rem 3rem`. The last value has its own line under the inputs: "Last 12.5 kg × 40 s", or "Last –". Row gap `--space-1`. Per side below 22 rem the inputs use `--text-m`, so "102.5" fits at 320 px.
- Other per-side exercises: one check. Above the header row in `--muted` `--text-s`: "One set = left and right. Check after both."
- At 320 px the last value may wrap.
- Below the rows: Add a set, Remove set (quiet).

**Collapsed exercise row.** Min height 56 px, 1 px `--line` below, name at 600, dose in `--muted` `--text-s`. The dose shows the target, not the range: "3 sets of 8 reps, each side", "3 sets of 30 s". With a target load: "3 sets of 8 reps at 12.5 kg, each side", "3 sets of 30 s at 20 kg, each side". In session setup the row ends in quiet Swap and Remove buttons.
- Next to a name under 10 rem wide, as at 320 px, the buttons wrap below it, right-aligned.
- No candidate: Swap is disabled and reads "No swap".
- A swapped-in exercise takes the row's place.
- A removed row keeps its place, name crossed out in `--muted`, one button: "Add back".
- A row skipped in a session looks the same, without underline. Below the name in `--muted` `--text-s`: "Skipped" or "Skipped, 1 of 3 sets logged". Add back opens its card.

**Exercise name.** Underlined = opens the how-to sheet: the setup row (name and dose are one button), the open card's title and its harder variant, a session detail's row (name and sets are one button), the title of past sets and of the Cycle review detail, min height `--target`. A removed row keeps underline and line-through. A collapsed session row has no underline: its tap expands the row. Nor has a Cycle review row: its tap opens the detail.

**Cues.** Open card only, under the dose and any harder variant: first three, separated by commas, `--text-m` `--ink`. No cue, no line.

**Harder variant.** Open card only, between dose and cues, when progression suggests it: "Ready for a harder variant: Pull-up" at `--text-s`.

**First time badge.** Session screen, collapsed rows only, until a finished session has logged the exercise. "First time" at `--text-s` 600 `--ink`, no border, no fill.

**How-to sheet.** Native `<dialog>` at the bottom edge, max 30 rem wide, max 85dvh high, `--surface`, top corners `--radius-surface`, backdrop black at 50%.
- Exercise name, then Why, Setup, Steps, Cues, Mistakes; headings `--text-m` 600. An empty section is left out.
- Why: one or two sentences, at most 200 characters. Main muscles first, then how they serve the goal, or general health: "Lats and grip. Holds the boom on long runs." No dose, no schedule.
- Text scrolls. Footer stays: Close, Watch video, both secondary. No yellow: the sheet has no primary action.
- From the open card the footer also holds Swap and Skip, secondary, equal width, above Close and Watch video. Not for its harder variant.
- From the open card, not for its harder variant: Favorite right of the name, Never again (quiet, left) after the text.
- Favorite: 48 × 48 px star, inline SVG, `--ink`, no border. Outline = off, filled = on, with `aria-pressed`. The sheet stays open.
- Never again bans at once and opens the reason sheet. Open sets are skipped. For a banned exercise it reads "Restore", lifts the ban and closes the sheet.
- Swap and Skip that cannot act stay and say why: "Swap (sets logged)", "No swap", "Skip (all sets logged)".
- Swap closes the how-to before the swap sheet opens. After Skip the next open card takes the focus; without one, Finish; with Finish disabled, the screen title.
- Close, Esc, a backdrop tap and the back gesture close it; focus returns to the name.
- Slides in over `--slow`, closes at once.
- May cover the timer bar.

**Swap sheet.** Same shell as the how-to sheet (`web/Sheet.tsx`). Title "Swap Pull-up".
- Up to 3 candidates, best first: secondary buttons, full width, text left, name above dose (`--muted` `--text-s`). A tap swaps and closes.
- Footer: Close. On a swapped row also "Swap back to Pull-up" (secondary): undoes that row's last swap.
- No how-to from here: one sheet at a time.
- Focus returns to the row's Swap button.
- In a session Swap in the how-to sheet opens it. The new exercise's card opens and its name takes the focus; Close returns the focus to the name. "Swap back" shows until a set is logged. A countdown that logs a set under the sheet closes it.

**Reason sheet.** Same shell, after a ban. Title "Pull-up banned", one line that says the reason is optional.
- Hurts, Dislike, No equipment, Too hard, Boring: secondary, full width. A tap saves the reason and closes.
- Footer: Close, Restore. Restore lifts the ban, adds the row back and opens its card.
- Without a logged set the swap sheet follows, if it has something to offer. Its Close leaves the exercise skipped.
- Closed for good, it returns the focus to the control that opened the first sheet; if that is gone, to the open card's name, else Finish, else the screen title. In session setup: to the row's Swap button, or the screen title when the ban disables it.
- In session setup the banned exercise's row counts as removed, without Add back.

**Never again question.** The browser's own confirm, after a swap, for every third session in a row that swaps the exercise out: "Never again Pull-up? You swapped it out 3 sessions in a row." Yes bans it, keeps the swap and opens the reason sheet. Swap back never asks, nor does swapping out an exercise swapped in during this session.

**Sign-in screen.** Title "Workout", one line of text, primary "Sign in" at the bottom. No input: the passkey names the user. An error shows above the button as plain text with `role="alert"`, no `--danger`.

**Enrollment screen.** Opened by the owner's link. Title "Set up sign-in", one line on what a passkey does, primary "Create passkey". Then "Passkey saved": a line sends phone users to the installed app, and "Continue here" (secondary) opens the app in this browser. Errors as on sign-in.

**First pull.** Title "Getting your data", in place of "No cycle yet" until the server's data is here. No import. Without a connection: "No connection. Connect to the internet and try again." and primary "Try again". Errors as on sign-in.

**Sync problem.** One line above the buttons on Home and on "No cycle yet", plain text with `role="alert"`, no `--danger`. Only when waiting does not help: the server refused changes, the sign-in session ended (adds Reload), this version cannot read some data, or an unexpected error such as a full disk (adds Reload). Offline shows nothing.

**Sign out.** Quiet, last in Settings, on "Getting your data" and on "No cycle yet". The app syncs, label "Sign out (please wait)", then the browser's own confirm asks: "Sign out? This deletes all workout data on this device." It adds "2 changes are not on the server and will be lost." and "The session in progress will be lost." when true. A failure shows under the button: without a connection it says nothing was deleted; any other adds Reload.

**Resume banner.** Home, above "Resume workout", while a session is unfinished and has a logged set or a running timer, or for 12 hours after a swap or a skip. "Session in progress" at 600, below it "5 of 14 sets logged, started 18:05" in `--muted` `--text-s`. The total leaves out the open sets of skipped exercises. No card, no fill. While it shows, Discard session (quiet) sits between "Resume workout" and "Settings". Its dialog: "Discard session? 5 logged sets will not count.", or "Discard session? No sets logged."

**Home buttons.** In order: Start or Resume workout (primary), Discard session (quiet, see Resume banner), Settings (quiet). Nothing else: a new action goes in Settings.

**Settings.** Title "Settings", which takes the focus. Below it, in order: View history, Review cycle (secondary), Export data, Import backup, Sign out (quiet). Back (secondary) in a sticky bar. Back from History and Cycle review returns here. Only with a cycle.

**Import backup.** Merges a backup of the same cycle into the app, per item the later edit. Below the button, plain text with `role="status"`: "Imported kettlebells.json", or "Nothing new in kettlebells.json". The error list shows above the button. It refuses a cycle file and a backup of another active cycle.

**List and detail.** `.columns`: list first, detail second; `.columns-open` once a row is picked.
- Below 48 rem: one column shows, the list or the detail. From 48 rem: both, gap `--space-6`. Without a pick the detail says "Select a session." or "Select an exercise." in `--muted`.
- The detail is sticky with its own scroll, so it stays in view far down the list. It ends at the Back bar once the page has scrolled past the title.
- Picked row: `aria-current="true"`, `--surface` fill, 4 px `--ink` bar at the left. The text does not move. No yellow, no card.
- One Back button (secondary) in a sticky bar, one step per press. Picking another row while a detail shows adds no step.
- Focus: going deeper focuses the detail's title; Back focuses the control that opened the place left.
- Title of the screen: `h1`, always on top. Title of the detail: `h2`. Groups in it: `h3` at `--text-m` 600.

**Session row.** History, newest first, every cycle. Date at 600 ("Sat, 26 Dec 2026"), below it start time, trained minutes and count of exercises with a logged set in `--muted` `--text-s` ("18:05, 42 min, 6 exercises"). The row is one button. Empty: "No finished session yet. Start workout on Home begins one."

**Session detail.** Date as title, then Warmup, Main, Cooldown. Each row: name, sets on one line at `--text-s`, unit in `--muted`: "12.5 × 9, 12.5 × 8 kg × reps", "8, 8, 7 reps, each side", "30 s, 30 s", "20 kg × 40 s, 20 kg × 30 s each side". No logged set: "Skipped" in `--muted`. The row ends in a quiet "Past sets". An exercise missing from the library shows its id, no underline, no unit.

**Cycle review filters.** First in the list, in this order; the phone hides them with the list.
- Select "Show": Base, Build, Peak, Whole cycle, Whole library. Opens on the current phase. Select "Focus": Goal and health, Goal, Health. Side by side, stacked at 320 px.
- Checkbox chips Anchors, Favorites, Banned: checked shows only those. All filters combine.
- Below, `role="status"`: "26 exercises", "1 exercise", or "No exercise matches. Change the filters."
- They keep their values from list to detail and back, and reset on leaving Cycle review and on reload.

**Cycle review row.** Groups under `h2`: Warmup, Power, Strength, Accessory, Core, Conditioning, Cooldown, Not in this cycle; no empty group. By name. The row is one button: name at 600, below it in `--muted` `--text-s` "Goal, anchor, favorite". Banned: name crossed out, "banned" last.

**Cycle review detail.** Name as title, Favorite on its right. The filters do not affect it.
- "Strength, goal, anchor" or "Core, health, rotating"; warmups and cooldowns say neither. Then phases, "3 sets of 6–10 reps, each side, 90 s rest", "Banned: hurts" or "Banned", Why. Outside the cycle: "Not in this cycle".
- Make anchor or Remove anchor: secondary, full width; main exercises of the cycle only. Banned: disabled, "Make anchor (banned)".
- Refused: under the button, plain text with `role="alert"`, no `--danger`: "Not changed. At most 6 anchors per phase. Too many in: Base, Build." It goes with the next pick or a change that passes.
- Never again or Restore: quiet, full width. Never again opens the reason sheet; no swap sheet follows. The how-to opened from the title has no actions.
- A failed save shows above Back, once the sheet closes.

**Past sets.** Exercise name as title. "Best set" with its date: heaviest weight, then most reps or seconds; in a tie, the first. Below, one row per session with a logged set, newest first: date and time at 600, sets as in the session detail. None: "No sets logged yet."

**Timer bar.** `position: sticky; bottom: 0`, full column width, bottom padding `--space-3`. The browser reserves its height. The bar takes the free space of a short session, so Finish keeps its place when the bar grows. `scroll-padding-bottom` has one rule per bar state: measure again when the bar changes.
- Between rests: `--surface`, `--stroke` `--line` top border, one line: session clock left ("24:10", "1:04:10"), "About 16 min left" right, `--text-s` 600. Without open sets: "No sets left".
- Resting: whole bar turns `--accent` with `--on-accent` text. Adds "Rest" and the countdown at `--text-num` on the left; −15 s, +15 s and Skip (secondary buttons, `--on-accent` border) on the right.
- Countdown: same yellow bar. Label "Get ready", "Set 2", "Set 2, left side" or "Set 2, right side", time at `--text-num`, Stop on the right.
- Sound off: while a timer runs, a row between clock and time: "Sound off." at 600 with `role="alert"`, "Turn sound on" (secondary) on the right. Any tap in the app does the same. The focus goes from the button to the time. Not under a sheet. Skip and Stop keep their place.
- At 320 px the rest buttons wrap below the time.
- The time uses `role="timer"`.

**Save-error bar.** On top of the timer bar in the same sticky block: `--bg`, 1 px `--line` top border, message with `role="alert"`, Reload (secondary, full width). It stays off the yellow: its `--ink` text is unreadable there in the dark theme. In session setup it sits above Back and Start. "Could not save. Reload and try again. (disk full)". A failed star or ban shows here too, once the sheet closes; a later session save does not clear it.

## Icon

Ink dumbbell on a full-bleed `--accent` square. Glyph fits the maskable safe zone (centre circle, 80% of width), so one source serves Android maskable (192, 512, `"purpose": "any maskable"`) and the iOS touch icon (180, opaque, iOS rounds the corners). Manifest `theme_color` and `background_color`: `#15181F`.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#FFD21F"/>
  <g fill="#14171F">
    <rect x="72" y="236" width="368" height="40" rx="8"/>
    <rect x="104" y="184" width="44" height="144" rx="10"/>
    <rect x="156" y="140" width="52" height="232" rx="10"/>
    <rect x="304" y="140" width="52" height="232" rx="10"/>
    <rect x="364" y="184" width="44" height="144" rx="10"/>
  </g>
</svg>
```

## Motion

- Motion answers a tap only: button press (`--fast`), check fill (`--fast`), timer bar colour change (`--slow`), sheet slide (`--slow`).
- No entrance animation, no looping animation. The countdown changes digits, nothing pulses.
- `prefers-reduced-motion: reduce` sets both durations to 0.

## Wording

- Use `CONTEXT.md` terms: cycle, phase, cycle position, session, exercise, set, swap, skip.
- Sentence case. Buttons start with a verb and say what happens: "Start workout", "Import a file", "Load the example cycle", "Export data", "Import backup", "Sign in", "Create passkey".
- Units in full with a space: "12 h 40 of 27 h", "90 s rest", "About 16 min left".
- Errors name the file, the path and the fix. No apology, no exclamation mark.
- Empty state says what to do next.
- Cues stay as the cycle wrote them.
