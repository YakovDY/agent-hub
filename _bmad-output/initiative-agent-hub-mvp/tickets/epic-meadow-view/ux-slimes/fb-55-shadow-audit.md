# FB-55 shadow audit (2026-12-14)

Contact sheet: `gif/fb-55-shadow-audit-contact-sheet.png` (every row of the plain main and subagent atlases, shape 0, frame by frame at 2x). Made by `node packages/web/scripts/meadow-shadow-audit.ts <out.png> [summary.json] [row-regex]`, which bakes the production atlases and tests every frame for visible ground-shadow pixels (the `kit.shadow` colour). On the sheet an orange dotted line is the ground point, the bar under a frame is green (shadow visible) or red (none), and the number in a row's first cell is its index in the summary (main rows 0 to 52, subagent rows 53 to 81, in atlas order).

Verdicts: OK = shadow in every frame; **held** = the baked row has no shadow and the engine's separate ground shadow `h:<id>` covers it; none by design = the slime is gone, hidden or inside its parent.

## Fixed in this story

| Row | Was | Now |
|---|---|---|
| `land.1-3` (main and sub, 4 frames) | No shadow: baked with the held rows' `noShadow`, and the engine dropped `h:<id>` when the fall ended | The engine keeps `h:<id>` (ground point, lift 0, same size as in the hand) for the whole `land` overlay; the idle row's own shadow takes over when it ends. No art change, goldens untouched |

## Every row

| Row (main unless noted) | Shadow | Notes |
|---|---|---|
| think.1-2, write.1, search.1-2, run.1, call.1, idle.1-2, sleep.1-2, end.1, end.3, oops.1 | OK | |
| write.2 (index 3) | OK (2 px visible) | The desk prop covers the shadow; fine |
| end.2 (13) | none by design, frames 4-7 | The slime has burst into sparks; frame 4 on has no body |
| wait-shell.1-4, wait-monitor.1, wait-wakeup.1, wait-watch-look.1, wait-monitor-in/user/out.1, wait-wakeup-in/out.1 | OK | |
| appear.1 puddle (21) | missing frames 0-16 (of 24) by the audit's pixel test | Fixed (FB-55b): `noShadow: Bk < 0.35`, so the shadow is drawn from frame 13, where the dome first clearly rises. Frames 0-12 have none by design (the drop, the splash ring, the flat puddle). From frame 13 to 16 the shadow lies over the opaque puddle as a darker rim, so the audit's grass-colour test still reads it as missing; the contact sheet and `gif/fb-55-puddle-appear-shadow.gif` show it, and the pop at frame 17 is gone |
| appear.2 cloud (22) | none by design, frames 0-1 | The cloud has not formed and no slime exists; the cloud has its own shadow from frame 2 |
| lift-in.1-3, lift.1-3, lift-dizzy.1-3, shake.1 (main and sub) | held | Baked with `noShadow`; the engine draws `h:<id>` while the slime is in the hand (`lifted`), at the ground point, lighter and smaller by the FB-14 rule; covered by the engine test "holding lifts the slime ... with a shadow" |
| slam.1 | OK | |
| land.1-3 | fixed (see above) | |
| dizzy.1 | OK | |
| shadow.1 | is the shadow | |
| walk-hop/creep, search-hop (l and r) | OK | |
| dot.1 | none by design | Marker, not a slime |
| sub sub-in.1 (53) | none by design, frames 0-2 | The slime comes out of its parent's body (14 px left, 0.1-0.4 R from the parent), `noShadow: i < 3` hides it inside the parent; the shadow is there from frame 3 |
| sub sub-in.2 (54) | none by design, frames 0-1 | The slime shoots out of the parent (`noShadow: p < 0.2`, still at the parent); shadow follows the arc from frame 2 |
| sub sub-work.1-2, sub-silent.1, stuck.1-3, sub-done.3, sub-err.1 | OK | |
| sub sub-done.1 (61) | none by design, frames 6-7 | The slime has dissolved, sparks only |
| sub sub-done.2 (62) | none by design, frames 4-7 | Burst into sparks (frame 3 is a flat blob and keeps its shadow) |
| sub sub-err.2 (65) | none by design, frames 5-7 | The puff cloud and sparks, no body |
| sub lift-in/lift/lift-dizzy/shake/land, slam, dizzy, shadow | as for main | |

## Proposals (not built: art changes, user's pick)

1. (Done in FB-55b, see the appear.1 row; the art page `slime-animations-3.html` carries the same threshold.) Puddle `appear` (variant 1, `appear-frames.ts`, `noShadow: Bk < 0.6`): the shadow is missing for frames 13-16 where the dome already rises out of the puddle and appears at frame 17 with a pop. Lower the threshold (about `Bk < 0.35`, or tie it to the dome's frame in `k.r`) so the shadow fades in with the dome. It changes baked pixels of `appear.1`, so it needs `npm run meadow:golden` and the user's look at the puddle GIF.
2. Nothing else is a clear gap. Candidates the backlog listed (`shake`, `lift-dizzy`, cloud `appear`, subagent `sub-in` rows) are either covered by `h:` or hidden/inside the parent as designed. A possible polish: `sub-in.1` frame 2 (slime 0.4 R from the parent, 55 % size) could show a faint shadow, a one-line change (`i < 2`) that alters baked pixels and goldens; left as is because the parent's body covers it.
