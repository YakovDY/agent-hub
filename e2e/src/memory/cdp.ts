/** A minimal Chrome DevTools Protocol client over Node's built-in WebSocket (no dependency). */

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class Cdp {
  private next = 1;
  private readonly pending = new Map<number, Pending>();

  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
      };
      if (message.id === undefined) return;
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.reject(new Error(`CDP: ${message.error.message}`));
      else waiting.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const waiting of this.pending.values()) waiting.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`CDP: cannot open ${url}`)), {
        once: true,
      });
    });
    const cdp = new Cdp(socket);
    await cdp.send("Runtime.enable");
    return cdp;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluates `expression` in the page (a promise is awaited) and returns its JSON value. */
  async evaluate<T>(expression: string): Promise<T> {
    let answer:
      | {
          result: { value: T };
          exceptionDetails?: { text: string; exception?: { description?: string } };
        }
      | undefined;
    for (let attempt = 0; answer === undefined; attempt += 1) {
      try {
        answer = (await this.send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })) as {
          result: { value: T };
          exceptionDetails?: { text: string; exception?: { description?: string } };
        };
      } catch (error) {
        // A navigation or reload swaps the page's execution context for a moment.
        const gone = /execution context/i.test(String(error));
        if (!gone || attempt >= 40) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    if (answer.exceptionDetails)
      throw new Error(
        `page: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`,
      );
    return answer.result.value;
  }

  close(): void {
    this.socket.close();
  }
}
