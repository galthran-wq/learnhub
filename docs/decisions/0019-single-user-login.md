# 0019: Single-user login: password + TOTP, long-lived sessions, device tokens
Status: proposed (not yet discussed) · Date: 2026-12-04

## Context
- The server is reachable from the public internet (the user chose a public domain over a private network).
- There is one user, on an iPad app and a PC browser.
- The iPad app is sideloaded unsigned, so it has no associated domains: **passkeys can't work in its web views**.

## Decision
- One account, configured on the server: an Argon2 password hash and a TOTP secret in the server data dir (plain files, 0016).
- **Browser:** login form → session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, 30 days, sliding).
- **iPad:** a native login screen once → a device token stored in the Keychain. The app sends it as a header for native calls and sets it as the session cookie for its web views.
- Sessions and device tokens are listed in settings and can be revoked. Login is rate-limited; repeated failures lock out for a while.
- Every API route and the WebSocket require a session; only `/login` and static assets don't.

## Alternatives considered
- **Passkeys:** best for the browser, impossible in the unsigned iPad app. Can be added for the browser later.
- **Private network (Tailscale):** simpler and safer, but the user prefers a public domain.
- **OAuth via GitHub:** a third party for a single-user app; more moving parts.

## Revisit when
- The app gets signed (paid developer account): passkeys everywhere.
- More than one user.
