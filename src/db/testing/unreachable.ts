import { createServer, type Server, type Socket } from "node:net";

/** A local Postgres URL nothing listens at: a port that was listening, then closed. */
export async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `postgres://app:app@127.0.0.1:${port}/app`;
}

/** A local Postgres URL that accepts connections and never answers, like a database that hangs. Call `stop` after. */
export async function silentServerUrl(): Promise<{ url: string; stop: () => void }> {
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `postgres://app:app@127.0.0.1:${port}/app`,
    stop: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}
