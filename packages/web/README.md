# @agent-hub/web

Our web client: the desktop page, the phone pages and the meadow. React, PixiJS for the meadow, built with Vite.

It is one possible interface, not a part of the core. It knows the hub only through API v1 of [`packages/contract`](../contract/README.md) and has no rights that another interface would not get. If you want something completely different, build your own instead of bending this one: see [Extend it](../../README.md#extend-it). This page is about changing **this** client.

| Where                                       | What                                |
| ------------------------------------------- | ----------------------------------- |
| `index.html`, `src/main.tsx`, `src/App.tsx` | the desktop page                    |
| `m/index.html`, `src/phone/`                | the phone pages                     |
| `src/api/`                                  | everything that is asked of the hub |
| `src/auth/`                                 | the device key and sign-in          |
| `src/state/`                                | the state, kept fresh by events     |
| `src/components/`, `src/pages/`             | the screens                         |
| `src/theme/`                                | colours                             |
| `src/meadow/`                               | the meadow                          |
| `src/i18n/uk.ts`                            | every text of the interface         |

## Run and test

```sh
npm run dev                                   # a development hub with live reload
npx vitest run --project @agent-hub/web       # all tests of this package
npm run build                                 # what the hub serves: packages/web/dist
```

## Change the colours

Every colour is a token in `src/theme/tokens.css`, with a light and a dark value:

```css
--accent: light-dark(#2563eb, #6ea8ff);
```

To change a theme, edit the values in its block (`.theme-clear`, `.theme-contrast`, `.theme-warm`).

To add a theme, for example `forest`:

1. `src/theme/theme.ts`: add `"forest"` to `THEME_IDS`.
2. `public/theme-init.js`: add it to `themes`. This script sets the theme before the first paint.
3. `src/theme/tokens.css`: copy a whole theme block, name it `.theme-forest`, change the values. Every token must be there.
4. `src/i18n/uk.ts`: add the name, `"theme.forest": "Лісова"`.
5. `src/components/AppearanceSettings.tsx`: add `forest: "theme.forest"` to the list of labels, and the same key to its type.
6. Run the tests:

   ```sh
   npx vitest run --project @agent-hub/web src/theme
   ```

   The tests in `src/components/AppearanceSettings.test.tsx` count the themes; update the number there.

The theme tests check that text has a contrast of at least 4.5:1 and borders 3:1, that no token is missing, and that no colour is written outside `tokens.css`.

## Change the meadow

**There is no setting and no plugin for this. You edit the code of this client and build it again.** With each new version of the hub you bring your changes along. It helps that the parts are separate:

| You want                              | Look at                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| another animation for a state         | `src/meadow/model/status-map.ts`: one file from state to animation                                                                             |
| other creatures or grass              | `src/meadow/art/`: `shapes.ts`, `palette.ts`, `grass.ts` and the `*-frames.ts` files. The pictures are drawn by code; there are no image files |
| other movement                        | `src/meadow/model/`                                                                                                                            |
| another drawing library               | `src/meadow/render/renderer.ts`: write a `MeadowRenderer`. Only `render/pixi/` knows PixiJS                                                    |
| something else in place of the meadow | `src/App.tsx` loads `src/meadow/Meadow.tsx` as one component. Put your component there                                                         |

`Meadow.tsx` takes no properties. It reads the sessions, the selected session and the commands directly from the client's stores (`src/app-state.ts`, `src/router.ts`, `src/meadow/commands.ts`). Your component would do the same.

Look at all creatures and animations without a hub:

```sh
npm run meadow:showcase
```

It prints an address; open it.

The pictures are protected by a test with stored checksums (`src/meadow/art/golden.json`). After a wanted change of the art, `npm run meadow:golden` writes them again. That script also compares the art with the original drafts in `_bmad-output/`, so a new art style needs a change of the script too.

## Do not break

- **Only API v1.** No import from the core.
- **No code or font from elsewhere.** The hub's content policy blocks it, and `npm run build` checks for inline scripts.
- **No text in components.** Texts live in `src/i18n/uk.ts`; a test finds others.
- **No names of agents** outside `src/providers/`. Ask what the agent can do, not which one it is.
- The page must work with the keyboard, on a phone and with reduced motion.
- **The page stays with the core that served it (FB-116).** Another computer is opened by a link or a navigation to its own hub, only after `hubPageOrigin` accepted the address; `next` after pairing goes through `safeNextPath`.

System marks (FB-125, `components/OsIcon.tsx`): inline one-colour paths from Bootstrap Icons (MIT); nothing is loaded from outside. The header's icon links keep their names (`aria-label`, `title`); a long computer name is cut in the header's button only.
