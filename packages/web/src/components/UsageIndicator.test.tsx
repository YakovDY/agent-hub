/** FB-49 P8: the indicator is hidden without a snapshot, an indicator or the capability. */

import { readFileSync } from "node:fs";
import type { UsageSnapshot } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WebProvider } from "../providers/capabilities.ts";
import type { UsageStore } from "../state/usage.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { UsageIndicator, UsagePanel } from "./UsageIndicator.tsx";
import { newestUsage, resetText, updatedText } from "./usage-model.ts";

const NOW = Date.parse("2026-12-17T10:00:00.000Z");

const SNAPSHOT: UsageSnapshot = {
  indicator: { valuePct: 57, label: "57%", tone: "ok" },
  panel: {
    title: "Обліковий запис і використання",
    sections: [
      { title: "Обліковий запис", rows: [{ kind: "text", label: "План", value: "Max" }] },
      {
        title: "Ліміти",
        rows: [
          {
            kind: "bar",
            label: "Сесія (5 год)",
            usedPct: 43,
            valueText: "43%",
            resetsAt: new Date(NOW + 3 * 3_600_000).toISOString(),
            tone: "warn",
          },
          { kind: "note", text: "Примітка" },
        ],
      },
    ],
  },
  fetchedAt: new Date(NOW - 2 * 60_000).toISOString(),
  refreshable: true,
};

function store(snapshot: UsageSnapshot | null): UsageStore {
  const state = new Map([["alpha", { snapshot, refreshing: false }]]);
  return {
    getState: () => state,
    subscribe: () => () => {},
    ensure: () => {},
    refresh: async () => {},
  } as unknown as UsageStore;
}

const provider = (info = FULL_INFO) => ({ ...info, legacy: false });
const withUsage = {
  ...provider(),
  capabilities: { ...FULL_INFO.capabilities, usage: true },
};

describe("UsageIndicator", () => {
  it("shows the battery, the share left and the provider name as the tooltip", () => {
    const html = renderToStaticMarkup(
      <UsageIndicator provider={withUsage} store={store(SNAPSHOT)} />,
    );
    expect(html).toContain("usage-btn");
    expect(html).toContain("57%");
    expect(html).toContain('title="Alpha"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("style=");
  });

  it("renders nothing without a snapshot, an indicator, the capability or a provider", () => {
    const hidden = (el: React.ReactElement) => renderToStaticMarkup(el);
    expect(hidden(<UsageIndicator provider={withUsage} store={store(null)} />)).toBe("");
    const noIndicator = { ...SNAPSHOT, indicator: undefined };
    expect(hidden(<UsageIndicator provider={withUsage} store={store(noIndicator)} />)).toBe("");
    const noCap = { ...provider(BARE_INFO), id: "alpha" };
    expect(hidden(<UsageIndicator provider={noCap} store={store(SNAPSHOT)} />)).toBe("");
    expect(hidden(<UsageIndicator provider={undefined} store={store(SNAPSHOT)} />)).toBe("");
  });
});

describe("UsageIndicator popover (FB-91)", () => {
  it("opens downwards from the header; the context ring keeps the default (up)", () => {
    const usage = readFileSync(new URL("./UsageIndicator.tsx", import.meta.url), "utf8");
    expect(usage).toContain('direction="down"');
    const ring = readFileSync(new URL("./ContextRing.tsx", import.meta.url), "utf8");
    expect(ring).not.toContain("direction=");
    const pop = readFileSync(new URL("./ChipPopover.tsx", import.meta.url), "utf8");
    expect(pop).toContain('direction = "up"');
  });
});

describe("UsagePanel", () => {
  it("draws sections, rows, the reset and updated texts and an icon refresh button", () => {
    const html = renderToStaticMarkup(
      <UsagePanel snapshot={SNAPSHOT} now={NOW} refreshing={false} onRefresh={() => {}} />,
    );
    expect(html).toContain("Обліковий запис і використання");
    expect(html).toContain("План");
    expect(html).toContain("Max");
    expect(html).toContain("<progress");
    expect(html).toContain("tone-warn");
    expect(html).toContain("скидається через 3 год");
    expect(html).toContain("оновлено 2 хв тому");
    expect(html).toContain('aria-label="Оновити"');
    expect(html).toContain("Примітка");
    expect(html).not.toContain("@");
    expect(html).not.toContain("style=");
  });

  it("has no refresh button when the snapshot is not refreshable and disables it while busy", () => {
    const fixed = renderToStaticMarkup(
      <UsagePanel
        snapshot={{ ...SNAPSHOT, refreshable: false }}
        now={NOW}
        refreshing={false}
        onRefresh={() => {}}
      />,
    );
    expect(fixed).not.toContain("usage-refresh");
    const busy = renderToStaticMarkup(
      <UsagePanel snapshot={SNAPSHOT} now={NOW} refreshing={true} onRefresh={() => {}} />,
    );
    expect(busy).toContain("disabled");
    expect(busy).toContain('aria-busy="true"');
  });
});

describe("usage times", () => {
  it("words the reset distance and adds the date when it is not today", () => {
    expect(resetText(new Date(NOW + 45 * 60_000).toISOString(), NOW)).toContain("через 45 хв");
    expect(resetText(new Date(NOW + 3 * 86_400_000).toISOString(), NOW)).toContain("через 3 д");
    expect(resetText(new Date(NOW - 1000).toISOString(), NOW)).toBe("щойно скинуто");
  });
  it("words the age of the snapshot", () => {
    expect(updatedText(new Date(NOW - 10_000).toISOString(), NOW)).toBe("оновлено щойно");
    expect(updatedText(new Date(NOW - 90 * 60_000).toISOString(), NOW)).toBe(
      "оновлено 1 год 30 хв тому",
    );
  });
});

describe("one account on two computers (FB-83 R7)", () => {
  const bar = (resetsAt: number) => ({
    kind: "bar" as const,
    label: "5 год",
    usedPct: 10,
    resetsAt: new Date(resetsAt).toISOString(),
  });
  const read = (ageMs: number, resets: number[], label = "57%"): UsageSnapshot => ({
    ...SNAPSHOT,
    indicator: { valuePct: 57, label, tone: "ok" },
    panel: { title: "t", sections: [{ rows: resets.map(bar) }] },
    fetchedAt: new Date(NOW - ageMs).toISOString(),
  });

  it("draws the newer reading only when every bar resets at the same time", () => {
    const own = { ...read(600_000, [NOW + 1000, NOW + 9000]), refreshable: false };
    const newer = read(1000, [NOW + 1400, NOW + 9000], "40%");
    expect(newestUsage(own, [newer])).toEqual({ ...newer, refreshable: false });
    expect(newestUsage(newer, [own])).toBe(newer);
    for (const other of [
      read(1000, [NOW + 1000, NOW + 3_600_000]),
      read(1000, [NOW + 1000]),
      read(1000, []),
      null,
    ]) {
      expect(newestUsage(own, [other])).toBe(own);
    }
  });

  it("shows the computer's newer reading in this hub's chat, never another local agent's", () => {
    const state = new Map([
      ["alpha", { snapshot: read(600_000, [NOW + 1000]), refreshing: false }],
      ["pc", { snapshot: read(1000, [NOW + 1000], "12%"), refreshing: false }],
    ]);
    const two = { getState: () => state, subscribe: () => () => {} } as unknown as UsageStore;
    const computer: WebProvider = {
      ...withUsage,
      id: "pc",
      machine: {
        label: "Windows",
        link: "online",
        since: new Date(NOW).toISOString(),
        lastSeenAt: null,
        version: null,
        os: null,
      },
    };
    const draw = (providers: WebProvider[]) =>
      renderToStaticMarkup(
        <UsageIndicator provider={withUsage} providers={providers} store={two} />,
      );
    expect(draw([withUsage, computer])).toContain("12%");
    expect(draw([withUsage, { ...withUsage, id: "pc" }])).toContain("57%");
  });
});
