/** FB-106: values of a newer core reach the views as they were sent; none may throw or show raw. */
import type {
  ConversationItem,
  CoreOs,
  Device,
  FolderStatus,
  MachinePairing,
  ProjectLaunch,
  UsageSnapshot,
} from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addStep } from "./components/AddMachineDialog.tsx";
import { kindLabel } from "./components/AttentionCard.tsx";
import { statusWord } from "./components/folder-browser-state.ts";
import { QuestionCard } from "./components/QuestionCard.tsx";
import { UsagePanel } from "./components/UsageIndicator.tsx";
import { kindText } from "./components/WatchdogLog.tsx";
import { ArtifactBadge } from "./pages/ArtifactPage.tsx";
import { deriveChoices } from "./pages/LaunchPage.tsx";
import { deviceKindLabel } from "./pages/SettingsPage.tsx";
import { pathFormKey } from "./project-path.ts";
import { LEGACY_PROVIDER } from "./providers/capabilities.ts";

const NEW = "brandnew";

describe("values of a newer core", () => {
  it("read in general words", () => {
    const words = [
      kindLabel(NEW),
      kindText(NEW),
      statusWord(NEW as FolderStatus),
      deviceKindLabel({ kind: NEW } as unknown as Device),
      renderToStaticMarkup(<ArtifactBadge state={NEW} />).replace(/<[^>]*>/g, ""),
    ];
    for (const word of words) expect(word).toMatch(/^[а-яіїєґ’ ]+$/i);
    expect(pathFormKey(NEW as CoreOs)).toBeNull();
  });

  it("a question in an unknown state, answered in an unknown place", () => {
    const question = { toolUseId: "t", questions: [], answers: [] };
    const card = (extra: object) =>
      renderToStaticMarkup(
        <QuestionCard
          item={{ question: { ...question, ...extra } } as unknown as ConversationItem}
          outcome={undefined}
          time={null}
        />,
      );
    expect(card({ state: NEW })).toContain("інший стан");
    expect(card({ state: "answered", answeredAt: NEW })).toContain("є відповідь");
  });

  it("a pairing, a usage row and a launch option of an unknown kind", () => {
    const pairing = { pairingId: "p", state: NEW, reason: null } as unknown as MachinePairing;
    expect(addStep(pairing, [pairing], []).kind).toBe("failed");
    const usage = {
      panel: { title: "", sections: [{ title: "", rows: [{ kind: NEW }] }] },
    } as unknown as UsageSnapshot;
    const panel = renderToStaticMarkup(
      <UsagePanel snapshot={usage} now={0} refreshing={false} onRefresh={() => {}} />,
    );
    expect(panel).not.toContain("NaN");
    const launch = {
      providers: [
        {
          provider: LEGACY_PROVIDER.id,
          available: true,
          options: [{ kind: NEW, id: "x" }],
          markersMatch: false,
        },
      ],
    } as unknown as ProjectLaunch;
    expect(deriveChoices([LEGACY_PROVIDER], launch)[0]?.options).toEqual([]);
  });
});
