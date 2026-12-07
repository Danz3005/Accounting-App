# Users and access

Sign-in, sessions, companies and who can see what.

**Code:** `src/lib/auth`, `src/app/actions/member.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

- **Sign-in.** Email and password. Passwords are hashed with argon2id (Node's built-in `crypto.argon2`). Sessions are stored in the database: the HttpOnly cookie holds a random token and only its SHA-256 hash is saved. Sessions last 30 days, are extended when used, and are revoked on sign-out.
- **Brute-force protection.** Login errors never reveal whether an email exists. After 5 failed attempts the account locks for 15 minutes.
- **Companies.** A user sees only the books of a company they belong to (`company_members`, role `owner` or `member`). Owners add people (who must register first) and remove them on the Members page. A company always keeps at least one owner. Anyone without a company can set up their own.
- **Registration** is open by default. Set `REGISTRATION_OPEN=false` in `.env` to close it.
- **Accountability.** The audit log records the user behind every change, and journal entries record who created and who posted them.
- **Where it's enforced.** Every page and server action checks the session against the database, plus membership for ledger data. `src/proxy.ts` only redirects visitors with no cookie to `/login` early.
