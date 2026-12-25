# Operators sign in with email and password, handled by our own module

Operators are the store's own staff: a small, known set of people, never public sign-ups. Each one signs in with an email and a password. A small module in this codebase owns the Operator records, the password hashes (argon2id), the sign-in sessions held in Postgres and the rate limit on failed attempts. No hosted auth service is involved, and no auth framework that depends on one. Operators are created, reset, deactivated and reactivated only from a command-line tool run inside the web container. There is no sign-up page, no default account and no reset-by-email. Every page, API route and server action checks the sign-in session through one guard function. The only exceptions are the sign-in page with its action, and the health check, which the container runtime polls without a session and which returns no data. Each Operator has a permanent id that the audit trail records with every decision, and Operators are deactivated, never deleted.

## Considered Options

- **Sign in with Google.** Rejected. The OAuth client that reads the store Inbox only authorizes the one Google account that created it, so staff sign-in would need a second OAuth client with its own test-user list and redirect URIs. That is extra setup for every store that deploys the app.
- **Magic links by email.** Rejected. The only mail sender is the store Inbox, and connecting it already requires a signed-in Operator. A disconnected Inbox would lock every Operator out.
- **One shared password.** Rejected. Decisions on Actions must name the person who made them.
- **A hosted auth service.** Rejected. It adds an outside dependency and account setup for the core of the app, and its free tiers can change.

## Consequences

- The app runs the same on a laptop and on a server, with no outside service and no cost.
- Session handling, password hashing and rate limiting are our code, so they need their own tests, including a test that every route and server action is guarded.
- Forgotten passwords are reset by whoever runs the server, not by the Operator. This is fine for a handful of staff accounts but would not suit a larger team.
- Adding a single sign-on provider later means adding a second way to establish the same sign-in session, not replacing the Operator records.
