# Third-party notices

This repository carries copies of other people's software: the BMad planning and build tools that are used to develop the hub. They are not part of the hub, its release bundle or its web client. They keep their own licence, printed below. The hub itself is under the [Apache License 2.0](LICENSE).

The libraries that the hub is built with are not copied here; npm installs them. A release bundle carries their licence texts in `THIRD-PARTY-LICENSES.txt`.

One library is in no release bundle: Anthropic's Agent SDK (`@anthropic-ai/claude-agent-sdk`, © Anthropic PBC, all rights reserved). The installer and the updater fetch the version a release names from the npm registry to your computer and check its SHA-512.

## What is copied where

| Source | Commit | Copied to |
|---|---|---|
| [BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) | [`6f79ae32`](https://github.com/bmad-code-org/BMAD-METHOD/tree/6f79ae327c59d65be3ee502c0fd0fd625caa7978) | `.claude/skills/bmad*` and `.claude/skills/bmod*` except those of the two rows below; `_bmad/scripts/`; `_bmad/method/scripts/` |
| [bmad-loop](https://github.com/bmad-code-org/bmad-loop) | [`8224d535`](https://github.com/bmad-code-org/bmad-loop/tree/8224d535e09a68c9ed5144e32e0842396acc646d) | `.claude/skills/bmad-loop-*`, `.claude/skills/bmod-bmad-loop` |
| [Test Architect module](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise) | [`b19840e4`](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/tree/b19840e4adacba4bf0b6b882f1347185f5a9d2fd) | `.claude/skills/bmad-tea`, `.claude/skills/bmad-tea-*`, `.claude/skills/bmod-tea` |

[`skills-lock.json`](skills-lock.json) names the source and commit of every copied skill. `.claude/skills/hub-agent-drift` is the hub's own.

## BMAD-METHOD and bmad-loop

Both repositories carry this text, word for word. The `CONTRIBUTORS.md` and `TRADEMARK.md` that it names are in those repositories: [contributors](https://github.com/bmad-code-org/BMAD-METHOD/blob/6f79ae327c59d65be3ee502c0fd0fd625caa7978/CONTRIBUTORS.md), [trademark guidelines](https://github.com/bmad-code-org/BMAD-METHOD/blob/6f79ae327c59d65be3ee502c0fd0fd625caa7978/TRADEMARK.md).

```text
MIT License

Copyright (c) 2025 BMad Code, LLC

This project incorporates contributions from the open source community.
See [CONTRIBUTORS.md](CONTRIBUTORS.md) for contributor attribution.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

TRADEMARK NOTICE:
BMad™, BMad Method™, and BMad Core™ are trademarks of BMad Code, LLC, covering all
casings and variations (including BMAD, bmad, BMadMethod, BMAD-METHOD, etc.). The use of
these trademarks in this software does not grant any rights to use the trademarks
for any other purpose. See [TRADEMARK.md](TRADEMARK.md) for detailed guidelines.
```

## Test Architect module

```text
MIT License

Copyright (c) 2025 BMad Code, LLC

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

TRADEMARK NOTICE:
BMad™ , BMAD-CORE™ and BMAD-METHOD™ are trademarks of BMad Code, LLC. The use of these 
trademarks in this software does not grant any rights to use the trademarks 
for any other purpose.
```

## Bootstrap Icons

The glyphs in `packages/web/src/components/OsIcon.tsx` are paths from [Bootstrap Icons](https://icons.getbootstrap.com) 1.13. The Apple, Windows and Linux (Tux) logos belong to their owners; this project is not affiliated with them.

```
The MIT License (MIT)

Copyright (c) 2019-2024 The Bootstrap Authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
