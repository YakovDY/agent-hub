/** `ws` ships no types; these are the parts the gateway and `@fastify/websocket` users touch. */
declare module "ws" {
  export class WebSocket {
    static readonly OPEN: number;
    static readonly CLOSING: number;
    static readonly CLOSED: number;
    constructor(url: string, options?: object);
    readonly readyState: number;
    readonly bufferedAmount: number;
    send(data: string | Buffer, options?: { binary?: boolean }): void;
    close(code?: number, reason?: string | Buffer): void;
    terminate(): void;
    listenerCount(event: string): number;
    // biome-ignore lint/suspicious/noExplicitAny: every event has its own arguments.
    on(event: string, listener: (...args: any[]) => void): this;
    // biome-ignore lint/suspicious/noExplicitAny: every event has its own arguments.
    once(event: string, listener: (...args: any[]) => void): this;
  }
}
