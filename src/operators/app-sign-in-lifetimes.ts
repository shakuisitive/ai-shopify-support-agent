import { loadEnv } from "../config/env";
import type { SignInSessionLifetimes } from "./sign-in";

let lifetimes: SignInSessionLifetimes | undefined;

/** The web app's sign-in session lifetimes, read from env once per server process. */
export function appSignInSessionLifetimes(): SignInSessionLifetimes {
  if (!lifetimes) {
    const env = loadEnv();
    lifetimes = { absoluteHours: env.OPERATOR_SESSION_ABSOLUTE_HOURS, idleHours: env.OPERATOR_SESSION_IDLE_HOURS };
  }
  return lifetimes;
}
