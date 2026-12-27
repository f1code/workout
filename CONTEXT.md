# Workout

Generates a personal training cycle for a goal and builds each workout session from it.

## Language

**Account**:
One user's identity on the server, made by the owner by hand. It holds one passkey.
_Avoid_: Profile (that is equipment, level, age, limitations), login

**Enrollment link**:
The one-time link that registers an account's passkey, replacing the earlier one.
_Avoid_: Invitation, sign-up link

**Sign-in session**:
What keeps a device signed in to an account. "Session" alone means a workout session.
_Avoid_: Session, login

**Exercise**:
A movement the user knows, with its how-to and logged history. It belongs to the user and outlives any one goal.
_Avoid_: Movement, drill

**Library**:
All of a user's exercises, across cycles.
_Avoid_: Catalog, exercise list

**Favorite**:
The user's mark on an exercise they want more often. It sits on the exercise in the library and outlives cycles.
_Avoid_: Thumbs-up, like (👍/👎 rates a session)

**Ban**:
The user's refusal of an exercise, with a reason. It holds across cycles until the user lifts it.
_Avoid_: Disable, pause, blacklist

**Cycle**:
What the user trains from while pursuing one goal: phases plus a prescription for each exercise in play. It holds no sessions and no schedule.
_Avoid_: Program, plan, block

**Prescription**:
One exercise's purpose, role and dose within one cycle: why, slot, focus, anchor or rotating, priority, phases, sets, range, rest.
_Avoid_: Program entry, assignment

**Phase**:
One of three equal parts of a cycle, each with its own emphasis.
_Avoid_: Block, stage, week

**Trained minutes**:
Estimated time of the sets the user logged. Idle time and open sets earn none, skipped or not.
_Avoid_: Session duration, clock time

**Exposure**:
A finished session with at least one logged set of the exercise, in any cycle. Progression reads the latest ones.
_Avoid_: Attempt, occurrence

**Cycle position**:
How far the user is through the cycle: trained minutes against the cycle's planned total, never calendar time or session count. It alone selects the phase.
_Avoid_: Week, program week, day, session number

**Pace**:
Trained minutes per calendar day of recent training, across cycles (rule: PRD O1). It sets the projected end date.
_Avoid_: Minutes per week (that is the cycle's plan)

**Swap**:
Replacing an exercise in today's session with another. Nothing lasting changes.
_Avoid_: Substitute, replace (a replacement follows a ban)

**Skip**:
Leaving a session exercise undone, or its open sets, with no replacement. Logged sets stay and count.
_Avoid_: Remove (that is before start)

**Anchor**:
An exercise with first claim on session time, so it recurs often enough for its load to progress. A phase has 4–6.
_Avoid_: Main lift, staple, core lift

**Rotating exercise**:
A main exercise that is not an anchor; it takes turns with the others for the rest of the session.
_Avoid_: Accessory (that is a slot), filler
