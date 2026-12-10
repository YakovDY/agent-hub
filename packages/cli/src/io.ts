import { createInterface } from "node:readline";

/** Where a command writes and what it knows about the terminal (tests replace it). */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  isTty: boolean;
  /** Prints `question` and resolves one line of input ("" at end of input). */
  ask(question: string): Promise<string>;
}

function askStdin(question: string): Promise<string> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.once("close", () => {
      if (!answered) done("");
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(answer);
    });
  });
}

export const processIo: Io = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  isTty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: askStdin,
};

/** CLI exit codes: 0 ok, 1 core not reachable or error, 2 usage or no TTY. */
export const Exit = { ok: 0, error: 1, usage: 2 } as const;
export type Exit = (typeof Exit)[keyof typeof Exit];
