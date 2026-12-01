import Fastify, { type FastifyInstance } from "fastify";

/**
 * Binds the hook port as the second single-instance guard (AD-28). It answers 404 to
 * everything; story 1.5 replaces it with the hook ingress routes.
 */
export async function startHookGuard(port: number, host = "127.0.0.1"): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 8 * 1024 * 1024 });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send());
  await app.listen({ port, host });
  return app;
}

export function boundPort(app: FastifyInstance): number {
  const address = app.server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}
