import { createServer, type Server, type Socket } from "node:net";

/** Starts `server` on a free local port and returns that port. */
async function listenOnFreePort(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

const postgresUrl = (port: number) => `postgres://app:app@127.0.0.1:${port}/app`;

/** A local Postgres URL nothing listens at: a port that was listening, then closed. */
export async function closedPortUrl(): Promise<string> {
  const server = createServer();
  const port = await listenOnFreePort(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return postgresUrl(port);
}

/** A local Postgres URL that accepts connections and never answers, like a database that hangs. Call `stop` after. */
export async function silentServerUrl(): Promise<{ url: string; stop: () => void }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  const port = await listenOnFreePort(server);
  return {
    url: postgresUrl(port),
    stop: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}
