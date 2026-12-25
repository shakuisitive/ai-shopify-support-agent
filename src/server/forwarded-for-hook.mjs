// Loaded with `node --import` before Next.js starts (see the web scripts in package.json and
// Dockerfile.web). Next.js gives the app no socket address and keeps a client-sent
// X-Forwarded-For as it is, so without this a client could choose the IP that sign-in limits
// count against. Every incoming request's header is set here, before Next.js sees it.
import http from "node:http";
import https from "node:https";
import process from "node:process";
import { forwardedForToPass } from "./forwarded-for.mjs";

for (const Server of [http.Server, https.Server]) {
  const emit = Server.prototype.emit;
  Server.prototype.emit = function emitWithForwardedFor(event, ...args) {
    if (event === "request") {
      const request = args[0];
      const value = forwardedForToPass({
        clientHeader: request.headers["x-forwarded-for"],
        socketAddress: request.socket?.remoteAddress,
        // Read on each request: `next dev` and `next start` load .env after this file runs.
        trustProxy: process.env.TRUST_PROXY === "true",
      });
      if (value === undefined) delete request.headers["x-forwarded-for"];
      else request.headers["x-forwarded-for"] = value;
    }
    return emit.call(this, event, ...args);
  };
}
