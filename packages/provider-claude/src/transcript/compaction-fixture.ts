/**
 * FB-93: builds an invented Claude Code transcript with context compactions, for the tests and
 * the measurement script. The row shapes follow what Claude Code writes (structure only): a
 * `compact_boundary` system row with `parentUuid: null` and a `logicalParentUuid`, then the
 * compaction summary as a user row, optionally with `preservedSegment` metadata.
 */

type Row = Record<string, unknown>;

export class TranscriptBuilder {
  readonly rows: Row[] = [];
  private last: string | null = null;
  private clock = Date.UTC(2026, 11, 1, 10, 0, 0);
  private count = 0;

  readonly sessionId: string;
  readonly dir: string;

  constructor(sessionId: string, dir: string) {
    this.sessionId = sessionId;
    this.dir = dir;
  }

  private stamp(): string {
    this.clock += 60_000;
    return new Date(this.clock).toISOString();
  }

  private base(type: string, uuid: string, parentUuid: string | null): Row {
    return {
      parentUuid,
      isSidechain: false,
      type,
      uuid,
      timestamp: this.stamp(),
      sessionId: this.sessionId,
      cwd: this.dir,
    };
  }

  /** The uuid the next row would be a child of. */
  get tip(): string | null {
    return this.last;
  }

  user(uuid: string, text: string): this {
    this.rows.push({
      ...this.base("user", uuid, this.last),
      message: { role: "user", content: text },
    });
    this.last = uuid;
    return this;
  }

  assistant(uuid: string, text: string): this {
    this.rows.push({
      ...this.base("assistant", uuid, this.last),
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
    this.last = uuid;
    return this;
  }

  /** One user message and one reply: `u-<n>` and `a-<n>`. */
  turn(n: string, filler = ""): this {
    return this.user(`u-${n}`, `question ${n} ${filler}`).assistant(
      `a-${n}`,
      `answer ${n} ${filler}`,
    );
  }

  /** The parent link of the next row names a row that was never written (FB-52). */
  orphan(): this {
    this.last = `lost-${this.count++}`;
    return this;
  }

  /**
   * A compaction: boundary `b-<n>`, then summary `s-<n>`. `preserve` names uuids written before
   * it that Claude Code keeps in context (`preservedSegment`); `logical` overrides
   * `logicalParentUuid` (undefined key = omitted).
   */
  compact(
    n: string,
    options: { preserve?: { head: string; tail: string }; logical?: string | null } = {},
  ): this {
    const logical = options.logical === undefined ? this.last : options.logical;
    const boundary: Row = {
      ...this.base("system", `b-${n}`, null),
      subtype: "compact_boundary",
      content: "Conversation compacted",
      isMeta: false,
      ...(logical === null ? {} : { logicalParentUuid: logical }),
      compactMetadata: {
        trigger: "manual",
        preTokens: 1000,
        ...(options.preserve
          ? {
              preservedSegment: {
                headUuid: options.preserve.head,
                tailUuid: options.preserve.tail,
                anchorUuid: `s-${n}`,
              },
            }
          : {}),
      },
    };
    this.rows.push(boundary);
    this.last = `b-${n}`;
    this.rows.push({
      ...this.base("user", `s-${n}`, this.last),
      isCompactSummary: true,
      message: {
        role: "user",
        content: `This session is being continued from a previous conversation that ran out of context. Summary ${n}`,
      },
    });
    this.last = `s-${n}`;
    return this;
  }

  /** The file's text. */
  text(): string {
    return `${this.rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
  }
}
