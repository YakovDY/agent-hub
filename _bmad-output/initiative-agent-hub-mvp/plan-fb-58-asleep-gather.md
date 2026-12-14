---
title: 'FB-58: asleep slimes gather in one dormitory (yawn, walk, sleep)'
type: feature
ticket: ''
created: '2026-12-14'
status: planned (design; user answers 2026-12-14 applied; awaiting the art round)
baseline_revision: '64a878f'
route: full
route_source: architect
risk: medium
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/docs/backlog.md (FB-58, FB-14, FB-30, FB-31, FB-32, FB-46, FB-47, FB-50)'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-54-2-waiting-animations.md'
  - '{project-root}/docs/decisions.md (FB-31, FB-30 part 2, FB-47, E05 story 5, FB-54 part 2)'
---

# FB-58: asleep slimes gather together

## 1. What the user asked

When an agent falls asleep, its slime moves to the largest group of asleep slimes on the meadow. When the user turns on a project that has asleep agents, those slimes appear right in that group. When the slime is far from the group, it yawns as it falls asleep, walks there with an ordinary walk animation, then plays the existing sleep animation. This changes AD-89, which says asleep slimes do not move.

## 2. Facts the design rests on (checked in the code at 64a878f)

- **What `asleep` means.** `asleep` is a core state: the session's process is gone (spine AD-3). The activity kind is `sleeping`, and `mapStatus` maps it to `sleep`. Waking always comes from outside the session: the user continues it (resume), or a nudge does (AD-92). So asleep flaps are rare. The common transitions are idle → asleep when a process exits, and asleep → working when the session is resumed.
- **Many sleepers at once.** Asleep sessions pile up. The hub once showed hundreds. FB-13 keeps them for 24 h, and FB-50 sweeps them per project (2 h / 12 h / 24 h / never). So the meadow must cope with hundreds of sleepers at once, mostly created at a first snapshot.
- **One shared field.** Since FB-31 there are no project regions: `computeLayout` gives every project the same field rectangle (`Layout.regions` holds the same `Rect` for each project). Each home is seeded by `sessionId` over the whole field (`homeIn`).
- **Motion today (`model/motion.ts`).** Motion covers main slimes only:
  - `gaitOf(anim)` is `wander` for `idle`, `hop` for `search`, and `still` otherwise.
  - A `Trip` (from, to, hop/creep, whole cycles, progress `u`) advances at `moveSpeed`, and the walk art drives the position.
  - `hold(ids)` stops held slimes. `place()` puts a dropped slime down.
  - `sync()` rescales positions when the scale changes, so nothing jumps.
  - The engine draws the walk row whenever a trip exists and the gait is not `still`.
- **A selected sleeper wanders today.** `Scene` shows a selected asleep slime as `idle`, and keeps it awake 10–30 s after deselecting (OQ-E05-5). Because `gaitOf("idle")` is `wander`, the slime wanders off. With a dormitory it would wander out of the pile.
- **Arrival and project activation.** `Scene.apply` creates a slime when a session first becomes visible:
  - new, or its project was made active again;
  - first snapshot or resync (`observed` false), or live.
  A session that is already known fades in (`FADE_MS` 300 ms). Only a genuinely new one plays `appear`, and never when it is born `sleep`.
- **Atlas parts (AD-85).**
  - Base: variant 1 of every row, the walk rows, the dot.
  - Extra (`…|x`): the other variants and `appear`.
  - Wait (`…|w`): FB-54 part 2, baked only when needed.
  The selected look has its own `…|sel` and `…|sel|x`. An extra part is about 2.84 MB RGBA per (colour, shape). One frame of the 56×66 cell is 14.8 KB.
- **FB-47.** While frozen, `setFrozen(true)` stops the loop and holds back relayouts. Thawing makes one relayout, which calls `Motion.sync`.

## 3. Key decisions

### D1. One dormitory for the whole meadow

"Largest cluster" only needs a search when several groups can exist. With one dormitory there is exactly one group by construction. Every sleeper goes there, except one the user carried somewhere else (D9).

Why one rather than one per project region:
- **Regions are gone.** Since FB-31 every project has the same region rectangle. "One per region" now means one pile per active project.
- **Clutter.** With 10+ projects, ten piles would scatter across the field, the clutter FB-31 removed.
- **Colour still shows.** In one pile, projects stay readable by colour and shape (FB-31's own argument).

Fallback if the user later wants per-project piles: see D2. The user chose one pile on 2026-12-14 (U1).

### D2. A dynamic pile, founded by the first sleeper (user's answer, 2026-12-14)

**User's rule.**
- **Founding.** With no asleep slime on the field, a slime that falls asleep sleeps where it is and founds the pile.
- **Later sleepers.** Every later sleeper walks to that pile.
- **A project switch with a pile.** Sleepers brought by the switch appear in the existing pile.
- **A project switch with no pile.** When the project brings more than one asleep slime, one appears first and founds the pile, then the rest appear in it.

**Anchor state.** The `Dormitory` holds `anchor: { fx, fy } | null`, a fraction of the walkable field rectangle: `fx = (x − field.x) / field.w`, and the same for y. It lives in memory for the page's life and is never stored. `null` means there is no pile.

**Founding live.** A slime whose shown animation becomes `sleep` while `anchor` is `null` is the **founder**:
- the anchor is its current ground point; if it was mid-walk, the trip is dropped where it stands;
- it takes slot 0, which is the anchor point itself;
- it sleeps in place, with no yawn and no walk (the yawn only comes before a walk).

Any concurrent sleeper on the same model step joins as an ordinary member.

**The anchor stays while the pile has members.** Members are the slimes holding a slot: resting, yawning or walking to it. This holds whatever happens to the founder: it wakes, is swept, its project is turned off, or it is carried away. The founder's slot 0 simply becomes a hole, and the next sleeper fills it (nearest first). So the pile never moves while anyone sleeps in it.

**The pile dissolves** when its last member leaves: `anchor = null`. Then:
- **No asleep slime is left on the field.** The next slime to fall asleep founds a new pile where it is.
- **An outsider sleeper is still on the field.** This is a sleeper the user carried away (U4), or the defensive no-slot case in D3. The user's rule says a new pile is founded only when no asleep slime is on the field. So the **oldest outsider** (`stateSince`, then `sessionId`) re-founds the pile at once, where it stands. It does not move, and later sleepers walk to it.
- **The only member is carried away.** By the same rule, it re-founds the pile where it is dropped. The pile moved with it.

**Why no hysteresis or density search is needed.** There is always at most one pile, and its anchor only changes when the pile is empty. No slime can drift between two groups.

**Rejected:**
- a fixed corner (my first recommendation; the user prefers the dynamic pile);
- a live density search (unstable between equal groups, and O(n) per change).

**Fallback if the user later wants one pile per project.** One `Dormitory` per project, with the same founding rule per project. Everything else in this plan holds per pile.

### D3. Packing: a hex grid of slots around the anchor, filled nearest first, never re-packed

**Slot list.** Ground points on a hex grid centred on the anchor:
- pitch `DORM_DX = 20` art px across and `DORM_DY = 14` art px between rows;
- odd rows shifted by `DORM_DX / 2`;
- only points inside the walkable field (`INSET`) kept;
- sorted by distance from the anchor, ties broken by angle, so the order is deterministic.

**Anchor near an edge.** The founder may sleep anywhere, including against an edge or in a corner of the field. FB-31 removed the regions, so the field edge is the only boundary. Slot points outside the field are skipped, so the pile grows lopsided, away from the edge, and the overflow rings carry on outward:
- `slotPoints` enumerates ring after ring (ring k: the points whose hex distance is k) until enough valid points are found;
- in a corner, roughly a quarter of each ring is valid, so the pile stretches along the two edges and into the field;
- the slot order stays "nearest valid point first", so the pile stays as compact as the edge allows.

Awake slimes standing in the pile area are not pushed away. Wandering and search hops ignore the pile as they ignore every slime, and z by ground y keeps it readable. A sleeper's own slot is never shared with another sleeper (see the no-overlap invariant below).

The pitch suits the look. A sleeping body is about 18 px wide, and the half-size Z's rise above the head. A 14 px row step lets the slime in front cover the lower part of the one behind, a cosy pile that still shows every face and Z. The pitch is a constant in `model/dormitory.ts`, not a setting. A setting `dormSpacing` can be added later if the user asks, since AD-94 allows numbers only.

**Sizes.** Only main slimes sleep. A subagent is never `asleep`: when its session's process goes, the watchdog ends it with `session_gone`, and it leaves with `sub-err`. A subagent still alive while its parent sleeps stays in its orbit, and the orbit's clamp pulls it along the parent's walk. So there is one slot size. All four shapes have the same half-width R 9, and the taller drop only reaches higher, which the pitch allows.

**Slot identity is the index** in that sorted list. A slime keeps its index while it is a member. On a relayout (resize, thaw, scale change):
- the list is rebuilt for the new field;
- the anchor point is recomputed from its stored field fraction, so the pile keeps its relative place on the field;
- each member is placed at its index's new point (a snap, see D10);
- members walking to their slot are re-aimed to it.

**No re-packing.** When members leave (wake, swept, project turned off), the holes stay. The next sleepers fill the holes nearest the anchor first, so holes close naturally. Re-packing would make sleepers shuffle around, which goes against the spirit of AD-89 (a sleeper stays put). A reload founds and packs the pile afresh anyway (D6).

**No overlap invariant.** A slot is free only when it has no owner, and a slot whose former owner woke up is blocked until that owner is at least one pitch away from it (D8). So a new sleeper is never put on top of a waking one.

**Capacity.** The AD-88 coverage rule (24×20 footprint, ≤35% of the field) guarantees at least about 4.9 slots per main slime: a slot covers 280 art px², a footprint at 35% coverage 1,371. So a full field never runs out. A defensive fallback still exists: a sleeper with no free slot stays where it fell asleep, as an outsider (D2).

### D4. Who belongs to the dormitory, and when the walk starts (AD-87 hold)

A main slime becomes a **member** when smoothing *shows* `sleep`. The raw value alone is not enough, so the AD-87 hold (`holdMs`, default 2 s) already filters out short flaps before anything moves. A raw `sleep` that turns back within the hold never shows, and nothing moves. No extra delay is added:
- asleep comes from a process exiting, so flaps are rare;
- the yawn (≈1.3–1.5 s, D11) plays in place before the walk, as a second buffer;
- a raw change during the yawn cancels the walk before the slime has moved.

**A selected sleeper stays a member.** Selected, or inside the 10–30 s awake window, it shows `idle` but stays a member. It stands in its slot (gait `still`) instead of wandering off as it does today (U6, accepted). This is the only behaviour change outside the gather rule.

### D5. The sequence when a slime falls asleep (seen live)

When smoothing shows `sleep` and **there is no pile**, the slime founds it where it stands (D2): no yawn, no walk, the sleep row starts at once. Otherwise it takes the nearest free slot `P`, at distance `d` from where it stands.

1. **Yawn, if `d ≥ YAWN_MIN_PX` (40 art px, two pitches).**
   - The `yawn` row plays once in place.
   - It is presentation in the model, like the FB-54 entry parts: `slime.dorm = { phase: "yawn", since }`. Smoothing never sees it.
   - It is skipped when the extra atlas part (where it lives) is not baked yet, as `appear` is skipped.
2. **Walk to `P`.**
   - The ordinary walk: hop or creep, seeded per walk exactly as wander picks it (`gaitFor`).
   - A straight line, no collision avoidance. Slimes overlap freely on the meadow today, and z by ground y keeps it readable.
   - Speed: `moveSpeed × gatherSpeedFactor` (new setting, default 2, so 20 art px/s). The walk cycle plays proportionally faster, as it does for any speed.
   - A trip of `d < 0.5` px is skipped, as today.
3. **Sleep.** On arrival the slime stands at `P` exactly and the sleep row starts (`frameSince = arrival`, so the Z's begin fresh).
   - A slime nearer than 40 px skips the yawn and makes a short walk (or none) into its slot.

**Distance cap.** The setting `gatherMaxWalk` (art px, default 200, range 0–2000) is about 10 s at the default speed. For `d > gatherMaxWalk`:
- after the yawn, the slime fades out where it stands (300 ms);
- it fades in at the point `gatherMaxWalk` from `P` on the line toward `P`;
- it walks the rest.

The walk therefore never takes longer than about 10 s, while the user still sees it walk into the pile. `gatherMaxWalk` 0 means no walk at all: fade out, fade in at `P`. Why a cap: at scale 3 the field is about 510×320 art px, but at scale 1 (hundreds of slimes) it is about 1,600×1,000. An uncapped walk could take more than 90 s at 20 px/s, and for all that time the sleep art would not show.

**Interruptions.**
- **The raw status leaves `sleep` during the yawn or the walk.** The slime is resumed or nudged:
  - the yawn is cut and the trip dropped;
  - the slime stands where it is and shows its new status after the usual hold;
  - its slot is released. It never reached the slot, so nothing blocks it.
- **`call` and `end`** are urgent (AD-87) and cut the yawn and the trip at once.

### D6. A slime that first appears already asleep goes straight to the pile

This covers:
- a first snapshot or resync, including every reload;
- a project turned on (inactive → active);
- a session that becomes visible again;
- a session that is new on a live roster but already asleep (rare: a discovered dead session).

Such a slime never walks or yawns. It only gets the usual 300 ms fade-in.

**When a pile exists**, which includes a project switch while others sleep:
- every such slime gets a slot at creation;
- its walker is created at the slot instead of its seeded home;
- that is the user's rule: "they appear in the existing pile".

**When there is no pile**, which includes every reload, because the anchor lives only in memory:
- **Founder.** The oldest asleep slime of the batch founds the pile at its seeded home (`homeIn`), the spot it would have appeared at anyway. Oldest means `stateSince` ascending, ties by `sessionId`.
- **The rest.** The others take slots in the same order: oldest in the middle, newer ones around, the same shape the pile grows into live.
- **Staggered appearance.** The user's rule is "one appears first and founds the pile, then the rest appear in it". So the rest have `bornAt = now + FADE_MS`, and their fade-in starts when the founder's has finished (alpha clamped at 0 before that).
- **Reproducible on reload.** The founder and the order depend only on roster data. So a reload of the same roster founds the same pile at the same spot, and resizes keep it there through the field fraction (D2, D3).

**A resync while the page stays open** keeps the in-memory anchor as long as one of its members is still in the roster. Otherwise the pile has dissolved, and the rule above founds a new one.

`StatusSession` picks `stateSince` too. It is already on the wire, so this is not a contract change.

### D7. Slot bookkeeping lives in a pure module

`model/dormitory.ts` (new, pure, unit-tested):
- `slotPoints(field, anchor, n)`: the first `n` valid slots, enumerated ring by ring from the anchor, clipped to the field and extended lazily;
- `class Dormitory` with:
  - `anchor: { fx, fy } | null` and `anchorPoint(field)`;
  - `found(id, point, field)`: sets the anchor from the point's field fraction and gives the founder slot 0;
  - `size`: members holding a slot. When it reaches 0 the anchor clears (dissolve), and the scene then applies the outsider re-founding rule (D2);
  - `assign(id)`: the lowest free index;
  - `release(id)`;
  - `block(index, ownerId)`;
  - `unblockFar(positions)`: frees a blocked slot once its owner is at least one pitch away;
  - `assignBatch(ids sorted, foundAt)`: founds with the first id when there is no pile;
  - `relayout(field)`;
  - `pointOf(id)`.

The scene decides membership (D4–D6) and the motion executes the trips. `Motion` gains:
- a gait `"gather"`;
- `gatherTo(id, point, opts)`: optional yawn delay, cap and fade;
- `leaveTo(id, point)`;
- a fade alpha per walker for the cap's skip.

`gaitOf` gets a second input, so that `sleep` (or awake-shown members) is `still` except while a dormitory trip is in progress.

### D8. A slime that wakes in the dormitory steps out of it

When a member's raw status leaves `sleep` and smoothing shows the new status, the slime makes one short **leave trip**:
- **Where:** to the point one pitch outside the pile's current radius, on the ray from the anchor through its slot, plus a seeded jitter of ±8 px, clamped to the field.
- **Speed:** `moveSpeed × gatherSpeedFactor`, with the ordinary walk rows, typically 2–4 s.
- **Then:** it stands there in its status (a working status is `still`). An `idle` slime wanders on from there as usual.

Why not walk back to its seeded home: the home can be across the field, up to the full diagonal. A long walk would hide a working status behind walk rows for many seconds. The point of the meadow is status at a glance (OKR-4, AD-87: smoothing delays only the animation, by at most `holdMs`). Staying inside the pile is worse: a busy slime among sleepers misreads, and its slot would have to stay blocked indefinitely. The user accepted this (U3).

**Rules:**
- `call` (urgent) shows at once in place. The leave trip waits until the shown animation is no longer `call`. The slot stays blocked until the slime is a pitch away.
- `end` (swept, removed, project turned off) plays in the slot. The slot is freed when the slime leaves.
- A leave trip in progress is dropped by a hand (held), as every trip is.

This one-off trip is the only time a working status moves. It is part of the AD-89 amendment (section 6).

### D9. Interactions

- **Lift, carry, shake, slam (AD-91).**
  - A held slime drops any gather or leave trip (`Motion.hold`, as today).
  - A carried sleeper set down gently stays where it was dropped, as AD-91 says for every slime. It leaves the dormitory and its slot is released at once, because it is no longer there.
  - It does not walk back (U4, accepted). It rejoins the next time it falls asleep.
  - The founder carried away leaves the anchor where it was, if others still sleep there (D2).
  - The only member carried away re-founds the pile where it is dropped (D2).
  - A shake or slam sends the nudge, which continues an asleep session (AD-92), so it will wake anyway.
- **Selection (AD-90).**
  - Selecting a member shows it awake in its slot (D4). Selecting one mid-walk lets the walk finish with the `sel` walk rows, then it shows `idle` in the slot.
  - The `sel` atlas has the walk rows. The `yawn` row is in `…|sel|x`, falling back to the plain extra part as the wait part does.
- **Hover (FB-33)** and **hit testing** use the drawn position: no change. In a dense pile the top-most (front) slime wins, as everywhere. The 14 px row step leaves most of each slime clickable.
- **The unseen dot (FB-26)** is drawn at the walker's position, so it follows the yawn and the walk. `showsDot` already covers `sleep`.
- **FB-47 freeze.**
  - While frozen, nothing steps, so yawns and trips pause with the canvas.
  - On thaw, the single relayout rebuilds the anchor point from its fraction and the slot points (D3). Resting members snap to them, and walking members are re-aimed.
  - A window resize is debounced to one relayout the same way.
- **`moveSpeed` 0, or the user's reduced-motion preference.**
  - Nothing walks. A new member fades out and fades in at its slot (300 ms + 300 ms) and the yawn still plays: status frames are not reduced (AD-89 Assumptions).
  - A waking slime fades to its leave point.
  - The dormitory stays consistent either way.
- **Leaving.** A swept or ended member plays `end` in its slot, and the slot is freed when it leaves. A project turned off removes its sleepers (their `end`), and the holes stay (D3). If that empties the pile, it dissolves (D2).
- **Settings changes** (`gatherSpeedFactor`, `gatherMaxWalk`) apply to the next trip. No relayout is needed.

### D10. Performance and memory (AD-95, FB-32/FB-46)

- **CPU.**
  - The dormitory work runs on roster changes and relayouts only, never per frame.
  - `slotPoints` enumerates rings lazily up to the members needed, a few hundred points (under 1 ms, even for 500).
  - Per frame, a gather or leave trip is an ordinary `Trip` step, so the frame cost is unchanged.
  - A snap on relayout is O(members).
- **Bench.** Add an "asleep churn" to `meadow:bench`: about 2% of the sessions fall asleep and 1% wake per second, so trips and slot bookkeeping run under load. A slice of the 500 starts asleep, which exercises batch placement on the first snapshot. The gate is unchanged: ≥60 fps displayed, JS p95 ≤4 ms, bake ≤30 ms per slot.
- **Atlas memory.** The `yawn` rows go into the **extra** part, next to `appear`, the other once-only transition.
  - Each picked take of about 12 frames costs 177 KB per (colour, shape) atlas; two takes cost 355 KB.
  - That is +12% on the extra part and +6% on base + extra.
  - The `sel` extra part gains the same, only for the selected slime.
  - No new atlas part, no new bake slot type.
  - For a typical 4-colour hub it adds about 1.4 MB, small against FB-46's 200–360 MB meadow figure.
- **No change to the core or the wire.** No added request or event (AD-82, AD-95).

### D11. The `yawn` art (round 8) and how the user picks

**Workflow:** as FB-14 and rounds 1–7.
- **Page.** A new page `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-8.html` uses the round-5 kit verbatim, as rounds 6 and 7 did: cell 56×66, cx 26, gy 53, R 9, the four shapes, the 12 project colours, translucency slider, speed slider and `?t=` time freeze.
- **Takes.** It offers **three yawn takes** for every shape.
- **Sequence strip.** Under the takes, a strip plays one slime through the whole sequence: rest, yawn take N, a 40 px walk (the accepted round-4 hop and creep, verbatim), and the sleep (page 4 half-size Z and "Бульбашка з носа"). The user judges the takes in context, not in isolation.
- **GIFs.** One GIF per take (`gif/animations-8-a-yawn-<n>-<name>.gif`) and one of the sequence (`gif/animations-8-b-sequence.gif`), recorded from the page with `?t=`.
- **Showing them.** They are shown to the user in the chat, or the page is opened in Google Chrome (memory: show visuals directly). The user picks one or more takes, or sends drawn corrections, and the round repeats until accepted.

**Proposed takes.** Each is **12 frames at 8 fps** (1.5 s; FB-14 requires at least 5 frames). Each starts and ends on the neutral rest pose with open eyes, so it splices with the status before it and the walk after it. The walk rows start from rest.
1. **«Широкий позіх»** (wide yawn): the body stretches up about 25% and narrows, the eyes squeeze shut, the mouth opens into a tall "O" for 3 frames, then the body settles back with a small wobble.
2. **«Потягується»** (stretch): the body leans back and widens (a stretch to both sides), a small yawn, then one blink and a slight droop before it recovers.
3. **«Клює носом»** (nodding off): two slow nods with half-lidded eyes, a short yawn, and one half-size Z puffing up from the head and fading. The Z is the page 4 glyph, a bridge to the sleep row.

**Walk and sleep rows are reused unchanged**, because the user asked for "any ordinary walk animation". A sleepy walk (half-lidded hop) is a possible later take, not part of this plan.

**More than one pick:** several picked takes alternate at random on each entry, through `pickVariant`, as every other state does (decision 2026-12-09 "Variants switch at random").

## 4. Data and module changes (web only)

| Where | Change |
|---|---|
| `meadow/model/dormitory.ts` (new) | Dynamic anchor (field fraction, found and dissolve), slot enumeration clipped to the field with overflow rings, `Dormitory` class (D2, D3, D7) |
| `meadow/model/scene.ts` | `StatusSession` picks `stateSince`. `Slime.dorm?: { phase: "yawn" \| "walk" \| "rest" \| "leave"; since; slot }` (presentation; smoothing untouched). Membership on shown `sleep` (D4); founder when there is no pile, re-founding by the oldest outsider (D2); created-asleep batch with a founder and the staggered fade (D6); wake → leave (D8). Awake-shown members keep their slot |
| `meadow/model/motion.ts` | Gait `gather`. `gatherTo` / `leaveTo` with speed factor, cap skip and fade. `gaitOf(anim, dormTrip)`. New walkers of created-asleep slimes start at their slot. Relayout snap and re-aim |
| `meadow/engine.ts` | Feeds settings into the trips. The yawn part is drawn like a wait part (`part` path) with the extra-atlas check. A walk row is drawn while a dormitory trip runs even though `slime.anim` is `sleep`. Fade alpha multiplies the draw alpha. `#drop` releases the slot. `canYawn` is passed to `Scene.apply` like `canAppear` |
| `meadow/art/yawn-frames.ts` (new), `art/variants.ts`, `art/frames.ts` | Port of the picked page-8 takes: row `yawn.<n>` in the extra part; `holdsLast("yawn")` |
| `src/meadow-settings/schema.ts` | `gatherSpeedFactor` (default 2, 0.5–4, step 0.25) and `gatherMaxWalk` (default 200, 0–2000 art px, step 10). They appear in the "Галявина" section automatically |
| `scripts/meadow-golden.ts`, `art/golden.json` | Load page 8. Digests for `yawn.*` over every shape, kind and colour. Existing digests unchanged |
| `scripts/meadow-bench/` | Asleep churn and asleep slimes at the start (D10) |
| `scripts/meadow-showcase/` | The scripted roster lets sessions fall asleep and wake, so the user can see the pile form |

## 5. Stories

| # | Story | Size | Depends on | Tests |
|---|---|---|---|---|
| S1 | **Art round 8: yawn takes.** Page `slime-animations-8.html` with 3 takes × 4 shapes, the sequence strip and the GIFs. Shown to the user and revised until picked. Record the pick in `docs/decisions.md` and FB-58 | ~0.5 day, page about 350 lines | none (the pick answers U7) | None: art page; the user's eyes |
| S2 | **Dormitory placement and motion (no yawn).** `dormitory.ts` (dynamic anchor, founding, dissolve, clipped slots), scene membership, gather/leave trips, cap and fade, created-asleep placement, interactions (D9), the 2 settings, bench churn, showcase sleep/wake, docs (AD-89/AD-94 amendments, decision entry, backlog status). Can build in parallel with S1 | ~600–800 changed lines with tests; full route, one review pass | user answers 2026-12-14 (taken) | See the unit test list below; `meadow:bench` |
| S3 | **Yawn wired in.** Port the picked takes (`yawn-frames.ts`, extra part, `sel\|x`), golden page 8, yawn before the walk (D5), skips (near, not baked, first snapshot, raw change). Contact sheet from the production atlas into `gif/fb-58-yawn-contact-sheet.png`. AD-86/AD-85 notes | ~250–350 lines; oneshot if ≤100 changed lines of logic plus the verbatim port, otherwise full | S1 pick, S2 merged | Golden `--check` (new rows from the page's own frame code, existing digests unchanged); cell-edge test over `yawn.*`; scene/engine tests below |

### S2 unit tests (node, vitest, `model/dormitory.test.ts` and additions to `model.test.ts` and `engine.test.ts`)

- **Dormitory module.**
  - `found` stores the founder's point as a field fraction, and the founder gets slot 0 at that point.
  - The anchor follows the field fraction across a resize and a scale change.
  - The anchor stays while any member remains: founder released, swept or carried, others kept.
  - Releasing the last member clears the anchor (dissolve).
  - An anchor in a corner and one against an edge: every slot lies inside the field, the order is nearest valid first, and the overflow rings supply enough slots for 500 members.
  - Slots are inside the field, ordered by distance and deterministic.
  - No two slots are closer than the pitch.
  - `assign` takes the lowest free slot; `release`.
  - A blocked slot is not handed out until its owner is a pitch away.
  - The batch order is `stateSince` then `sessionId`.
  - A relayout keeps indices and moves points.
  - With no free slot, the slime stays put.
- **Scene.**
  - A raw `sleep` that returns within `holdMs` gives no membership and no trip.
  - With no pile, the first shown `sleep` founds the pile where the slime stands: no trip, no yawn, a mid-walk wander dropped.
  - A later shown `sleep` assigns a slot and starts a trip to it.
  - Created asleep with a pile (project activated, known session visible again) places the slime at its slot with no trip and the fade-in.
  - Created asleep with no pile (first snapshot or reload, a project with several sleepers):
    - the oldest founds at its seeded home and the rest take slots oldest first;
    - the rest's fade starts after the founder's (`bornAt + FADE_MS`);
    - the same roster gives the same pile twice.
  - The pile empties while an outsider (carried) sleeper exists: the oldest outsider re-founds in place, and the next sleeper walks to it.
  - The only member carried away re-founds the pile at the drop point.
  - A resync that keeps a member keeps the anchor; one that keeps none refounds.
  - An awake-shown member (selected, or the awake window) stays `still` in its slot.
  - `end` frees the slot after the play.
- **Motion.**
  - A gather trip ends exactly at the slot at `moveSpeed × gatherSpeedFactor`.
  - Beyond `gatherMaxWalk`: fade, relocation to `cap` from the slot, then walk. Cap 0 places with the fades.
  - `moveSpeed` 0 or reduced motion places with the fades.
  - A raw change mid-trip drops the trip and releases the slot.
  - Held drops the trip. A gentle drop leaves the dormitory and does not walk back.
  - Waking makes a leave trip to outside the pile radius. `call` delays it. The slot stays blocked until the slime is away.
  - Subagents stay within `subagentRadius` of a walking parent.
- **No-overlap simulation.** 300 sessions over 10 simulated minutes, falling asleep, waking and being swept at random. At every rest point, no two members are closer than the pitch − ε, and no member stands on a blocked slot.
- **Engine.**
  - A sleeper on a dormitory trip draws the walk row, then the sleep row from arrival.
  - Frozen: no step. Thaw: one relayout re-snaps.
  - The dot follows the walker.

### S3 tests

- **Yawn.**
  - Plays once before the walk when `d ≥ 40`.
  - Not played when nearer, on a first snapshot, or with the extra part not baked.
  - A raw change during the yawn cuts it with no move.
  - The yawn never changes smoothing's `since`.
- **Golden and edges.** The golden run and the cell-edge test pass.
- **Checks at the merge.** Build, typecheck, `npx biome check .`, `npm test`, `meadow:golden -- --check`, `csp:scan`, `meadow:bench`, and `npm run e2e:changed` once at the merge (web only; the real-`claude` e2e is not needed).

### Manual acceptance (added to the E05 checklist)

1. With no sleeper on the field, close an agent's terminal: its slime falls asleep where it stands and founds the pile. Close a second one: it yawns, walks to the first, and sleeps beside it.
2. With several agents asleep, a reload shows them in one pile founded at the oldest sleeper's spot, oldest in the middle.
3. Close another agent's terminal: after about 2 s its slime yawns, walks to the pile, and sleeps in a free spot without overlapping.
4. Turn a project with sleepers off and on: they leave with `end`, then fade in straight in the pile.
5. Continue a sleeper: it steps out of the pile and shows its status.
6. Carry a sleeper elsewhere: it stays there.
7. Select a sleeper: it shows awake in its spot and does not wander.
8. Resize the sidebar: the pile follows the field after the release.
9. Wake the founder while others sleep: the pile stays where it is. Turn off a project whose sleepers fill the whole pile, then put another agent to sleep: it founds a new pile where it is.

## 6. How AD-89 changes (text for the arch-epic, S2)

Current text: "Main slimes move only in two animations: `idle` wanders, `search` hops; `think`, `write`, `run`, `call`, `sleep` and `end` stand still."

**Amended (FB-58):**
- Main slimes move in `idle` (wander) and `search` (hops), and on two one-off dormitory trips.
- **Founding.** With no pile, a slime whose shown animation becomes `sleep` founds the pile where it stands and does not move.
- **Gather trip.** Otherwise the slime takes the free slot nearest the pile's anchor and walks there with the ordinary walk rows:
  - it yawns first when it is at least 40 art px away;
  - speed `moveSpeed × gatherSpeedFactor`;
  - beyond `gatherMaxWalk` it fades and reappears that far from the slot.
- **Arriving asleep.** A slime first seen asleep (first snapshot, resync, project made active) is placed in its slot. With no pile, the oldest of them founds it at its seeded home, and the rest fade in after it.
- **Standing in the slot.** A member stands still in its slot, also while it shows awake because it is selected.
- **Leave trip.** A member that wakes steps one pitch outside the pile, after any `call` has shown.
- **Everything else stands still:** `think`, `write`, `run`, `call` and `end` stand where they are.
- **Hand and motion rules.**
  - A hand drops any trip. A carried sleeper stays where it was set down and leaves the dormitory.
  - `moveSpeed` 0 and reduced motion replace the trips by fades.
- **Dormitory rules.**
  - One pile for the whole field (FB-31).
  - The anchor is the founder's spot, kept in memory as a fraction of the field for the page's life. It stays while any member sleeps there and dissolves when the pile empties. If a sleeper is left outside the pile at that moment, the oldest one re-founds it in place. A reload re-founds the pile.
  - Slots on a 20×14 art px hex grid are clipped to the field, filled nearest first and never re-packed.

AD-86 gains a note: `yawn` is a presentation part of the sleep entry, like the FB-54 entry parts. AD-87 is unchanged: smoothing never sees the yawn or the trips. AD-94's table gains the two settings.

## 7. User answers (2026-12-14, `docs/decisions.md` "User answers: FB-62, FB-58, …")

All answered; nothing is open.

| # | Question | Answer |
|---|---|---|
| U1 | One pile for all projects, or one per project? | **One for all** (as recommended) |
| U2 | Where is the pile? | **Dynamic** (the user's own rule, not the recommended fixed corner): with no asleep slime on the field, the first sleeper founds the pile where it is; later sleepers walk there; sleepers brought by a project switch appear in the existing pile; with no pile, one of them appears first and founds it, then the rest appear in it (D2, D6) |
| U3 | Where does a waking slime go? | **Just outside the pile** (as recommended) |
| U4 | Does a carried sleeper walk back? | **No, it stays where it was dropped** (as recommended) |
| U5 | Far walks? | **2× wander speed, capped at about 10 s (200 art px) with a fade** (as recommended) |
| U6 | A selected sleeper? | **Stays in its spot** (as recommended) |
| U7 | Yawn takes and when? | **Three takes on round 8 for the user to pick; the yawn plays only before a walk** (as recommended). The pick itself comes in S1 |

## 8. Not in scope

- A sleepy walk cycle.
- Compaction of the pile.
- A per-project sub-grouping inside the pile.
- Any core, contract or wire change.
- The phone (the meadow is desktop only, AD-96).
