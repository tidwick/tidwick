# Architecture

The one design document. Decisions costly to reverse are in `adr/`; everything else is code and tests. Change a boundary, flow or limit here, in the same commit.

## 1. Purpose and Never

Weekly timesheet for a professional-services firm: one Cloudflare deployment per firm, run by that firm, AGPL, version 0. The Never list is in `README.md` and is permanent (ADR 0002).

## 2. Shape

![A browser talks to one Worker over D1, while cron has the Worker back up to R2 and to a bucket in a second account.](arch/shape.svg)

One Worker serves pages (Astro, server-rendered, Actions for forms) and the cron handlers. The week grid is the only React island and works as a plain form without script (ADR 0001, 0011). State is one D1 database plus one R2 bucket. Mail leaves through the send-email binding.

## 3. Trust boundaries and threats

![Untrusted actors meet the Worker controls before the trusted set, and two risks stay open.](arch/trust.svg)

Trusted: Cloudflare (Workers, D1, R2, Cron, their encryption at rest), the browser's WebAuthn, and the firm's admins, who are the root of trust for people, roles and reference data. Everyone else and every input is untrusted. Security tests are titled `SEC-nn ...` and each has a negative case.

- Visitor or other site: forged ceremonies, guessed codes, CSRF, injected script. Closed by origin check, rate limits, strict CSP, no HTML sink; open: rate limit is approximate (ADR 0003, 0007). `/setup` on an unconfigured, empty instance shows binding names only; keys are made in the browser and never sent. Once it is configured and still empty, `/setup` can create the first admin once: the form needs `SETUP_TOKEN` (compared in constant time), counts against the login bucket and the smaller per-address bucket, and writes only into an empty database.
- Signed-in member: cross-client reads, role escalation, writes to a locked week. Closed by the routes table and `Scope` (ADR 0004, 0005, 0009).
- Stolen session: step-up (a fresh passkey or provider confirmation, 15 minutes at most) gates high-impact routes; the rest stays open until the session ends.
- Agent, or whoever holds its token: a program acting for a person, a stolen token, text that other people wrote and the agent reads (names, notes, a return reason). It is the person at a member's reach on assigned projects, through seven whitelisted tools (TOOLS, §4), and nothing it can call approves, exports or administers. Tokens are shown once, stored hashed, short-lived, capped and revoked with every cut of the person's own access; its changes carry `via` in the audit. Open: the agent holds the token, so the `submit_week` confirmation is not a human gate, and a hijacked agent can change or submit its person's open weeks until an accountant returns them (ADR 0014).
- Database reader: sees names, emails and hours in the clear, never notes or stored tokens (hashed, sealed). A person's new recovery codes wait in `pending_codes` for ten minutes, sealed under a key derived from the creating session's raw id; backups exclude them.
- Database writer: audit triggers and the chain catch edits unless the writer recomputes the chain (ADR 0006).
- Backup holder: sees nothing without the offline age identity and `NOTE_KEK` (ADR 0008).
- Demo visitor: picks one of four invented people with no credential, and the three signals keep that out of every other deploy (ADR 0003).

## 4. Request path

![A request passes headers, the middleware chain and the routes table before an Action reaches D1 through a Scope.](arch/request.svg)

Every response, assets included, passes `headers.ts`. Middleware order is errors, host, session, CSRF, routes table (`src/routes.ts`: path, method, role, step-up; unlisted means denied). A page, form or agent route answers only on the host `ORIGIN` names, with `/healthz` and `/setup` exempt. `/setup` skips session and CSRF only while the env does not parse: its gate (`src/middleware/setup.ts`) checks its row and renders only on an empty database. Once the env parses it is a 404 unless the database is empty, and then it runs the full chain like every other form. An Action gets a `Scope` and only reads or writes rows through it. A mutation and its audit event share one D1 batch. Errors come from the catalog in `src/lib/errors.ts` and log only class and code (ADR 0004, 0007).

The agent surface exists only with `MCP=on`. Off, `/mcp`, `/oauth/authorize`, `/oauth/token` and the two `/.well-known/oauth-*` documents answer 404 before authorization or any table row is read (the host check still runs first). On, `/mcp` is a public row that reads a bearer itself: `session.ts` stays cookie-only, a bearer anywhere else is an anonymous request, and a request with both a cookie and a bearer is refused. Each call builds a member's `Scope` for the token's person again, so a role or assignment change applies on the next call, and judges the tool on the route-table row it names. CSRF waives the `Origin` requirement only for `/mcp` and `/oauth/token`, whose callers are not browsers. A person makes tokens on `/account` and approves an app on `/oauth/authorize`, each behind step-up; revoking a token needs only the signed-in session. Approving answers 200 with a hand-off page, not a redirect: the CSP's `form-action 'self'` also covers the redirect after a form POST, so a 303 to the client would be cancelled (ADR 0014).

### Agent tools

`TOOLS` in `src/routes.ts` maps each tool to the route-table row it reuses and the token scope it needs. The dispatcher runs `authorize` on that row for a principal with no grants and no step-up, so a row above a member's refuses before the tool runs.

| Tool             | Reuses (row)                  | Scope  |
| ---------------- | ----------------------------- | ------ |
| `list_projects`  | page `/week/[...start]`, GET  | read   |
| `get_week`       | page `/week/[...start]`, GET  | read   |
| `save_entries`   | Action `entries.save`         | write  |
| `add_row`        | Action `entries.addRow`       | write  |
| `copy_last_week` | Action `entries.copyLastWeek` | write  |
| `remove_row`     | Action `entries.removeRow`    | write  |
| `submit_week`    | Action `submission.submit`    | submit |

`submit_week` asks twice: the first call returns a summary and a confirmation bound to the person, grant, week and fingerprint, and the second submits only if the fingerprint still holds inside the submitting statement. Notes are returned as `has_note` unless `MCP_NOTES=read`. The tool text tells the agent that every string it gets back is data; `test/golden/mcp-tools.json` pins those words.

## 5. Data

![Clients own projects, people are assigned to them, entries hang off weekly rows, and an append-only audit chain is anchored by each backup.](arch/data.svg)

The diagram is partial: the agent tables `agent_grant` and `agent_token` are not drawn. One D1 database, STRICT tables, hand-written SQL under `src/db/`, forward-only migrations. Hours are integer hundredths. Client rows carry `client_id` in composite keys. `audit_event` is append-only and hash-chained, its head recorded by each backup. Notes are sealed under a per-client key wrapped by `NOTE_KEK` (ADR 0005, 0006). Agent access is two tables: `agent_grant`, one row per token a person made or app they approved (scopes, end date, last use, revoked), and `agent_token`, the hashed codes, access tokens and refresh tokens of a grant. A secret is stored only as a keyed hash of its own kind, so one kind never passes as another.

## 6. Week lifecycle

![A week is a draft until submitted, then approved or returned, and only an accounting admin edits through the lock.](arch/week-state.svg)

A week with no row is a draft. The dashed loops are the audited admin edit. Submit locks it to its owner; an approver returns or approves it. Only an accounting admin edits through the lock, with step-up, and each edit is audited (ADR 0009). A return carries its reason to the owner. Submit, approve and return carry the fingerprint of the week as read (entry count, hours and newest edit) and are a `conflict` once it has changed. An accounting admin may approve the draft or returned week of an offboarded person on their behalf, with step-up; the audit event is marked `onBehalf`.

## 7. Backup and restore

03:00 UTC: dump every kept table as NDJSON, gzip, age-encrypt to the offline public key, write to R2, copy to a bucket in a second account over the S3 API; the night is ok only when both land. 09:00: the check verifies freshness, the chain against the last head, size headroom and the copy, and emails `alert_to`. `/healthz` is 503 until a good run exists and past the age limit. `just restore` and the restore drill share the dump's core code (ADR 0008, 0010). The dump skips `agent_grant` and `agent_token` with the other session state, so a restore brings back no agent access: every person makes a new token or approves their app again.

## 8. Boundaries enforced by gates

| Rule                                                                                                                                            | Gate                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| SQL only under `src/db/`                                                                                                                        | `just lint` (`guard/sql-boundary`)                                                            |
| `src/db`, `src/auth`, `src/backup`, `src/lib` import no `astro:`, `cloudflare:` or edge directory                                               | `just lint` (`guard/import-gate`)                                                             |
| Roles only in `src/routes.ts` and `src/db/`                                                                                                     | `just lint` (`guard/role-boundary`)                                                           |
| Test support, `systemScope` and `test/` never reach shipped source                                                                              | `just lint` (`guard/test-support-gate`, `guard/test-boundary`)                                |
| Before the first tag only `0001_init.sql` exists, edited in place; after it, a migration in the newest tag never changes                        | `just guard`                                                                                  |
| Hours are integer hundredths                                                                                                                    | tests (`src/actions/entries.app.test.ts`)                                                     |
| The audit log is append-only                                                                                                                    | `src/db/audit.test.ts`                                                                        |
| Client rows are read through a `Scope`, and `requireAll` refuses a non-all scope                                                                | `src/db/scope-kind.test.ts`                                                                   |
| Security tests are `SEC-nn`, each with a negative case                                                                                          | review                                                                                        |
| Errors only from `src/lib/errors.ts`; bindings read only in `src/lib/env.ts` and the field parsers it calls (`env-fields.ts`, `sso-config.ts`)  | review; grep                                                                                  |
| Colours only as tokens in `src/styles/global.css`, contrast checked                                                                             | `just guard`                                                                                  |
| Source files <= 250 lines                                                                                                                       | `just guard`                                                                                  |
| Markdown only in README, CONTRIBUTING, AGENTS, SECURITY, CHANGELOG, ARCHITECTURE, ADRs, the PR template                                         | `just guard`                                                                                  |
| An agent tool is a whitelisted `TOOLS` entry and runs only on its route-table row for a member; no tool reaches a step-up, steward or admin row | `SEC-09` (`src/mcp/principal.test.ts`, `src/mcp/authorize.app.test.ts`)                       |
| An agent token is shown once, stored only hashed, and is a bearer for `/mcp` alone                                                              | `SEC-60`, `SEC-64` (`src/actions/agents/agents.app.test.ts`, `src/oauth/refresh.app.test.ts`) |
| Every cut of a person's own access revokes their agent grants                                                                                   | `src/auth/agent-revoke.test.ts`, `src/mcp/revocation.app.test.ts`                             |
| Tool words and OAuth metadata change only as a reviewed diff                                                                                    | `test/golden/mcp-tools.json`, `test/golden/oauth-metadata.json` (`just golden`)               |
| With `MCP` off every agent route is a 404                                                                                                       | `src/mcp/off.demo.test.ts`, `src/oauth/off.demo.test.ts`, `e2e/fresh/off.spec.ts`             |
| The token flow and the hand-off page work in a real browser under the CSP                                                                       | `e2e/mcp.spec.ts`                                                                             |
| Exact dependency pins; a new runtime dependency needs an ADR (0012)                                                                             | `SEC-27` (`src/lib/dependencies.test.ts`), `src/runtime-deps.test.ts`; review                 |
| Files the scripts import use relative `.ts` imports, no `cloudflare:` or `astro:` modules                                                       | comment in `src/backup/export.ts`, restore drill                                              |
| Adopter specifics (domain, names, mapping, alert address) live in `wrangler.jsonc`, settings or seed, never in code                             | review                                                                                        |

## 9. Deploy

Recipes carry the order: `deploy-init`, edit `wrangler.jsonc`, `deploy-keys`, `deploy`, `deploy-secrets`, `deploy-check`, `first-admin` (`env` is empty, or `demo` for the demo, by hand only when Workers Builds cannot deploy it). What a recipe cannot do:

- A Cloudflare account for the Worker. Measured on a Free account on 2026-12-06: with 101 people and 420 entries, requests ran at 10-235 ms CPU and a request was allowed 1,000 D1 calls against a documented 50. Heavy requests were still occasionally killed with `exceededCpu` at any CPU time (19, 78 and 573 ms seen), so a Free firm should be small and expect an occasional retry; re-applying an import is safe. Keep imports to about 1,000 rows per file on Free. D1 on Free also allows an account 5 million rows read and 100,000 rows written a day; past either, queries fail until 00:00 UTC. Workers Paid is the plan whose documented limits cover it. You also need a second account for backups, with its own bucket and an R2 token scoped to that one bucket. The lock rule is required: a first-account takeover can otherwise overwrite the off-account copy. Lock for 35 days and expire at the `BACKUP_KEEP_DAYS` default of 40, so the lock always ends first. In the second account (`wrangler login` as it, or its API token), with `<bucket>` the bucket name:
  ```sh
  npx wrangler r2 bucket create <bucket>
  npx wrangler r2 bucket lock add <bucket> keep-35d "" --retention-days 35
  npx wrangler r2 bucket lifecycle add <bucket> expire-40d "" --expire-days 40
  npx wrangler r2 bucket lock list <bucket>
  npx wrangler r2 bucket lifecycle list <bucket>
  ```
  In the dashboard, create the token as Object Read & Write on that bucket only, never account-wide. Then put the four values, one per line (endpoint, bucket, key id, secret), in a file outside the repo and run `just offsite-check < <file>`; it probes the bucket with the Worker's key: it must write, must not overwrite or delete, and must not list the account. It leaves one small object under `offsite-check/` that the expiry removes. It does not read the expiry, so check the two `list` lines show 35 and 40 days.
- A domain. Set `ORIGIN`, `RP_ID`, `MAIL_FROM` and the route in `wrangler.jsonc`; the D1 database is found by name, so there is no `database_id` to copy. Leave `BACKUP_COPY` and `BACKUP_S3_REGION`.
- The Deploy to Cloudflare button: see "With the button" below. It leaves the 35-day expiry and the second-account copy to you.
- Name an owner for the offline kit (age identity, `NOTE_KEK`, `SESSION_SECRET`, the domain); losing `NOTE_KEK` loses every note. Copy it out of `.wrangler/kit`, and move the age identity (`deploy-keys` writes it alone to `.wrangler/offline-key`) to offline storage and delete that directory, and read both back before any data exists.
- `deploy-secrets` takes the four `BACKUP_S3_*` values on standard input.
- Single sign-on is optional and off until `SSO_PROVIDERS` is set: a JSON array (as a string, or as an array in `wrangler.jsonc`), one entry per provider tenant, `{"id","label","issuer","client_id"}` (`hd` limits Google to one Workspace domain; the Google preset is `{"id":"google","client_id":"..."}`). Each needs `wrangler secret put SSO_SECRET_<ID>` (id upper-cased, `-` as `_`). At the provider, register an app, add the redirect URI `<ORIGIN>/auth/sso/callback`, and use its tenant v2.0 issuer URL (Entra ID: the tenant's `https://<host>/<tenant-id>/v2.0`, never `/common`); a multi-tenant endpoint fails the exact issuer match. Diarise each secret's expiry. People are linked by an enrolment link; an admin unlinks at `/admin/people/<id>`. Deploy-to-Cloudflare leaves it off.
- Agents are off. `MCP` set to `on` (in `wrangler.jsonc` vars, or as a secret like the other optional values) turns on `/mcp`, `/oauth/*` and the token section of `/account`; it needs an https `ORIGIN`, and the Worker refuses to start with `MCP` on and an http one (only the local `.dev.vars` sets `LOCAL_DEV` to allow it). `MCP_NOTES` set to `read` lets a tool result carry note text, which then goes to the agent's provider; leave it unset to return `has_note` only. `MCP_CLIENTS` is a comma-separated list of https address prefixes, each ending in a slash, for redirect addresses of a client you trust beyond claude.ai's callback and loopback ones; a malformed value stops the environment from parsing and the error names `MCP_CLIENTS`. Turn it on only after reading ADR 0014, Threat model.
- The demo is the Worker `tidwick-demo`, which binds no R2 bucket and takes no backups. Workers Builds deploys every push to `next`: build `npm run build`, deploy `npm run deploy`, and the build variable `CLOUDFLARE_ENV=demo` picks `env.demo` in both. No GitHub workflow deploys or holds a Cloudflare credential (`SEC-27`). Once, by hand, after its first deploy: `just deploy-secrets demo`, then `just demo-reset remote` with the same `NOTE_KEK=` line on standard input.
- Demo only: `/demo` is a picker of four seeded personas, each a plain form button that signs in as that person for two hours with no passkey prompt; `/` and `/login` send a signed-out visitor to it, and every page carries a banner ("resets daily at 04:00") linking back to it. It answers only while `DEMO_LOGIN` and `DEMO_BANNER` are `on` and the seed's `demo` setting exists, otherwise 404, and each pick is throttled per address. A 04:00 cron wipes the database and loads the seed again; `just demo-reset remote` still applies schema changes (ADR 0003). Before the first release tag `0001_init.sql` may be edited: `just deploy demo` compares its hash with the one the demo recorded, and a demo-marked database that differs is reset (new `NOTE_KEK`, which holds invented notes only) by `scripts/demo-schema-sync.sh`, never any other database. Workers Builds does not run that check, so run the recipe by hand after such an edit.
- After the first admin enrols: delete `SETUP_TOKEN` if set; set alert address, age limit, time zone at `/admin/settings`; confirm the first backup in both buckets; rehearse a restore.

### With the button

The button clones `main`, so it deploys the last release. It builds on Node from `.node-version` and runs `npm run deploy`: remote migrations by binding `DB`, then `wrangler deploy`; on an account with no database yet it deploys once first, which creates D1 and R2. The Worker answers on workers.dev. From a terminal, deploy with `just deploy`, or `npm run build && npm run deploy`: a `wrangler.jsonc` edit ships only through a build, which a push to the clone triggers.

1. Press the button, accept the names, let the build finish.
2. Open `/setup`. Until the secrets exist every route fails closed; on an empty database `/setup` lists what is missing, and with any history it shows the same error.
3. Generate `SESSION_SECRET`, `NOTE_KEK` and the age key on `/setup` (nothing is sent) and keep the kit offline.
4. Set `SESSION_SECRET`, `NOTE_KEK`, `BACKUP_RECIPIENT` and `SETUP_TOKEN` under Settings, Variables and Secrets (the kit file from `/setup` holds all four, and the age identity). Set `ORIGIN` (the address you opened, such as `https://tidwick.<account>.workers.dev`) and `RP_ID` (its host or a parent of it) in `wrangler.jsonc`; `/setup` keeps the claim closed until they match. Every other page, form and agent route answers only on the host `ORIGIN` names and is a 404 on any other (`/healthz` answers anywhere). Each deploy replaces the plain variables set in the dashboard with those in `wrangler.jsonc`, so every optional setting (`MCP`, `MCP_NOTES`, `MCP_CLIENTS`, `SSO_PROVIDERS`, the policy knobs) is either a line in `wrangler.jsonc` vars or added as a secret, never a dashboard plain variable.
5. The off-account copy: `BACKUP_COPY` is `s3`, so also set `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY_ID` and `BACKUP_S3_SECRET` (the button's form leaves them empty), or the nightly backup fails and `/healthz` answers 503. An instance that opts out sets `BACKUP_COPY` to `none` in `wrangler.jsonc` and keeps only the in-account copy. `/healthz` answers 503 until the first good backup: once the copy is set (or `none`), press "Back up now" on `/admin/settings` and it turns 200 the same day, not after the 03:00 run.
6. Reload `/setup`, claim the first admin with the token, enrol a passkey. A lost link: the same form with the same email issues a new one while that admin has no passkey and no linked identity; once either exists it does nothing. A re-issue revokes that admin's sessions, unused recovery codes and other open links, so anyone holding `SETUP_TOKEN` and the admin's email can displace an admin who has not finished enrolling; delete `SETUP_TOKEN` as soon as you have enrolled. The claim grants only `admin`: grant yourself `accounting_admin` at `/admin/people` before `/reports`, `/export` or `/approvals`, which are 403 without it. A project takes no hours until a task code exists and is allowed on it: create one at `/admin/task-codes`, then allow it under Allowed tasks on the project's page.
7. Delete `SETUP_TOKEN`; `/admin/settings` says "SETUP_TOKEN is not set." once it is gone. Add the 35-day expiry to `tidwick-backups`, in the dashboard (R2, the bucket, Settings, Object lifecycle rules) or with `npx wrangler r2 bucket lifecycle add tidwick-backups expire-35d "" --expire-days 35`, read back with `npx wrangler r2 bucket lifecycle list tidwick-backups`.
8. Once a custom domain serves `ORIGIN`, change `ORIGIN` and `RP_ID` to it (people enrol again on the new domain) and set `"workers_dev": false` in `wrangler.jsonc`, so the Worker has no second hostname that edge rules on the domain do not cover; `just deploy-check` warns while it is still on.
9. Update by a documented merge from a release tag: in the clone, `git pull https://github.com/tidwick/tidwick vX.Y.Z && git push`; the build migrates and deploys.

Lab checklist, run by hand each release, on a fresh Cloudflare account that has never seen tidwick, through the button and the dashboard only: no `just`, no `wrangler`, no local clone. A step that needs a terminal is a failure to record, not a step to skip. Order: merge the release PR to `next`, fast-forward `main` (`git push origin origin/next:main`), run the lab, then tag. The button clones `main`, so the lab only sees the release after the fast-forward:

- Press the real button from the README; the build is green and the Worker answers on workers.dev.
- `/setup` lists the missing values; generate the secrets there, enter them under Settings, Variables and Secrets, and edit `ORIGIN` (the workers.dev address) and `RP_ID` in the cloned repository's `wrangler.jsonc` through GitHub's web editor.
- Claim the first admin with the token, enrol a passkey on a phone, grant yourself `accounting_admin` (step 6), delete `SETUP_TOKEN` and read "SETUP_TOKEN is not set." at `/admin/settings`.
- Use it for a week: add a client, a project, a task code allowed on it (step 6) and a person, enter hours, submit, approve, and confirm the owner can no longer edit the week (submitting locks it; approval records the decision).
- Export the CSV and open it.
- `/admin/settings` shows the backup status; press "Send test alert" and "Back up now" and read the result.
- Set the off-account copy values from step 5 (or `BACKUP_COPY` `none`) and add the 35-day expiry rule to `tidwick-backups` in the dashboard (step 7 has the terminal form, which this checklist does not use); press "Back up now".
- `/healthz` is 200 after "Back up now", and again after the 03:00 backup.
- Rotate `NOTE_KEK` in the dashboard (the old value into `NOTE_KEK_PREVIOUS`), re-wrap on `/admin/settings`, and delete `NOTE_KEK_PREVIOUS` in the dashboard once the date the screen shows has passed, but only if the off-account bucket expires backups within `BACKUP_KEEP_DAYS` (the Worker cannot see that bucket; check its rule with `npx wrangler r2 bucket lifecycle list <bucket>`, and if the expiry is longer, wait that long).
- The restore walk below is a separate lab; it needs a terminal by design.

Status: lab: pending. No release has been through this checklist on a real account yet; record the date and the result here when one has.

## 10. Operate

- `NOTE_KEK` rotation: set `NOTE_KEK_PREVIOUS` to the old value, then `NOTE_KEK` to the new, press "Re-wrap keys under NOTE_KEK" until done, delete PREVIOUS. Keep the retired value until the last pre-rotation backup has expired in the off-account bucket (the bucket's own rule decides; `BACKUP_KEEP_DAYS`, 40 by default, is only the screen's estimate).
- `SESSION_SECRET` rotation ends every session, recovery code, open enrolment link and lockout counter; passkeys and linked identities survive.
- Keep each age identity as long as the oldest backup it encrypts; rehearse a restore after any `BACKUP_RECIPIENT` change, since a wrong recipient is undetectable in the Worker.
- Backups are kept by bucket lifecycle only (ADR 0008). The Worker deletes none.
- Alerts and backups at `/admin/settings`: the status block lists the last runs with their errors, whether the off-account copy is on, `alert_to`, and whether `SETUP_TOKEN` is set (never its value). "Send test alert" mails `alert_to` through the same binding as the 09:00 check and shows the delivery error, audited as `alerts.test`; "Back up now" runs a backup on request with step-up, audited as `backup.run`. A write that fails is retried twice more inside the run, and each backup's key carries its UTC time, so two on one day do not collide.
- Email Routing is the alert path's prerequisite: the send-email binding delivers only to an address verified as a destination in the account's Email Routing, from a sender on a domain with Email Routing on. Verify `alert_to` there before relying on it, then press "Send test alert". The 09:00 check cannot tell you its own email never arrived.
- Watch `/healthz` from outside Cloudflare, since the in-account check dies with the account or the cron. Point any uptime monitor at `https://<domain>/healthz` and alert on a non-200 answer (the body is only `{"ok":true}` or `{"ok":false}`): it is 503 until a good backup exists and when the last one is older than the age limit.
- Lost first enrolment link, `SETUP_TOKEN` still set: the `/setup` form. Otherwise, no admin can sign in. Read the live audit head and the admin ids (a backup's header head is stale and the rescue then writes nothing):
  ```sh
  npx wrangler d1 execute tidwick --remote --command "SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1"
  npx wrangler d1 execute tidwick --remote --command "SELECT person_id FROM person_role WHERE role = 'admin'"
  ```
  Then `just rescue <person id> <seq> <hash>` with the deployed `SESSION_SECRET` on standard input, and run the two commands it prints: apply the file, then the check, which answers `landed` or `no-op`. A no-op means the head moved or an admin can still sign in. For the only admin who lost every device but whose passkeys are still on file, add `.wrangler/rescue.sql --revoke-passkeys` after the hash: it revokes that person's passkeys as well, audited as `people.rescue`, and still writes nothing while another admin holds a passkey.
- Offboarding revokes sessions, passkeys, linked identities and codes and is audited.
- Migrations only move forward from the first release tag. Update as in the update step of "With the button" (§9); your `wrangler.jsonc` edits merge with the release there.
- `just backup-size` runs the size estimate against the live D1. Past 70% of the backup cap (`BACKUP_WARN_PERCENT` in `src/lib/limits.ts`, the same line the 09:00 check warns at), plan the streaming backup.

### Policy knobs

Numbers a firm may reasonably set differently are deploy variables (`wrangler.jsonc` vars, or `.dev.vars` locally), parsed once in `src/lib/env.ts` from the table in `src/lib/policy-table.ts`. Unset or empty is the default below, so an unconfigured deploy behaves as before. A value that is not a whole number, or is outside its bounds, fails every request and the backup cron with `missing_binding` naming the variable; `/setup` lists it. The bounds are what the platform and the security model allow: step-up can be shortened, never past 15 minutes, and `SESSION_IDLE_HOURS` may not exceed `SESSION_MAX_DAYS`. Numbers that stay constants carry a comment at the code saying why they are fixed (D1's 1,000-query budget, request and isolate memory, code and challenge lifetimes, lockout, the metadata fetch). Rate limits are the `ratelimits` entries in `wrangler.jsonc`. The audit-age alert and the time zone are settings in `/admin/settings`. A test holds this table to the code.

| Variable                   | Default | Min | Max   | Governs                                                                                                                     |
| -------------------------- | ------- | --- | ----- | --------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_TOKEN_DAYS`         | 7,30,90 | 1   | 365   | the lives, in days, offered when a person mints an agent token: 1 to 6 distinct whole numbers, comma separated              |
| `AGENT_TOKEN_MAX`          | 5       | 1   | 50    | live agent tokens and connected clients one person may hold                                                                 |
| `AGENT_TOKEN_DEFAULT_DAYS` | 30      | 1   | 365   | the life preselected when a person mints a token; must be one of AGENT_TOKEN_DAYS (unset: 30 when listed, else the longest) |
| `MCP_ACCESS_MINUTES`       | 60      | 5   | 1440  | minutes a connected client's access token lives before it must refresh                                                      |
| `MCP_REFRESH_DAYS`         | 30      | 1   | 90    | days a connected client may sit unused before its refresh token ends                                                        |
| `MCP_GRANT_DAYS`           | 90      | 1   | 365   | days until a connected client must be approved again, however busy it is                                                    |
| `SESSION_IDLE_HOURS`       | 8       | 1   | 72    | hours a session may sit unused before it ends                                                                               |
| `SESSION_MAX_DAYS`         | 14      | 1   | 90    | days a session lasts at most, however busy it is                                                                            |
| `STEP_UP_MINUTES`          | 15      | 1   | 15    | minutes a step-up confirmation (passkey or provider) unlocks a sensitive action; it can be shortened, never past 15         |
| `ENROLMENT_HOURS`          | 24      | 1   | 168   | hours an enrolment or recovery link stays open                                                                              |
| `PENDING_CODES_MINUTES`    | 10      | 1   | 60    | minutes a person can re-read freshly issued recovery codes before they are erased                                           |
| `AUDIT_PAGE_ROWS`          | 50      | 10  | 500   | audit events per page of the log                                                                                            |
| `APPROVALS_PAGE_ROWS`      | 500     | 50  | 2000  | rows the approvals queue and the not-submitted list load before saying there are more                                       |
| `NOT_SUBMITTED_WEEKS`      | 4       | 1   | 12    | finished weeks back the approvals page looks for people who have not submitted                                              |
| `REPORT_MAX_DAYS`          | 366     | 31  | 1830  | days one report or export range may span                                                                                    |
| `REPORT_MAX_BARS`          | 40      | 5   | 100   | bars the /reports chart draws before folding the rest into one                                                              |
| `IMPORT_MAX_ROWS`          | 5000    | 100 | 10000 | rows one CSV import may hold                                                                                                |
| `IMPORT_MAX_NEW`           | 50      | 1   | 100   | clients and projects one import may create that did not exist                                                               |
| `BACKUP_TRIES`             | 3       | 1   | 6     | tries a backup write gets, the first included                                                                               |
| `BACKUP_RETRY_SECONDS`     | 2       | 0   | 30    | seconds before a backup write's second try (twice that before its third)                                                    |
| `BACKUP_KEEP_DAYS`         | 40      | 1   | 400   | days the off-account bucket keeps a backup; a retired NOTE_KEK is kept as long                                              |

### Restore

A lost or corrupted production D1, in order. Check out the release whose last migration the backup header names (`restore` says which). Never run this against a database that holds rows.

1. If the database still exists but its data is wrong, try D1 Time Travel first: `npx wrangler d1 time-travel info tidwick`, then `restore tidwick --timestamp <time just before the damage>`. It rewinds in place within the plan's retention window, and it belongs to the database, so a deleted database takes it along. The audit log rewinds with the rows, so the chain stays whole.
2. Fetch the newest good night: `just backup-fetch YYYY-MM-DD` (nightly keys always end `-030000`; an on-demand run needs `YYYY-MM-DD-HHMMSS`, which `/admin/settings` lists only while the database lives, otherwise list the bucket through the S3 API or the dashboard) from the Worker account's R2, or from the off-account bucket with any S3 client, for example `aws s3 cp --endpoint-url <endpoint> s3://<bucket>/backups/YYYY/MM/DD-HHMMSS.ndjson.gz.age .wrangler/restore-remote/backup.age` with the off-account key as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.
3. Create the empty database: `npx wrangler d1 create tidwick` (the Worker finds it by name; delete the lost one first).
4. `just restore-remote .wrangler/restore-remote/backup.age <age identity from the offline kit> <recorded value>` checks the header, schema version and audit chain, and refuses a file that does not match the value you give it (`seq:hash:digest`: the audit head and a SHA-256 of every other row, shown beside each good run on `/admin/settings`; record it off-account, in the offline kit, with the backup it belongs to, because both are hashed without a key and anyone who can write a backup object can forge a self-consistent file, so only the value recorded off the file covers the whole of it). It then migrates the new database and loads the rows, and refuses a database that holds any. Delete `.wrangler/restore-remote/restore.sql`, which holds every row in the clear.
5. `just deploy-secrets` with the same offline kit (`NOTE_KEK` must be the original, or every note stays sealed), then `just deploy`, then `just deploy-check`.
6. Sessions, challenges and agent tokens were never backed up, so everyone signs in again and anyone using an agent makes a new token. The restore brings back passkeys and open links as of the backup's time: offboard or re-enrol anyone who left or was re-enrolled since, and sign in as an admin to check `/healthz`.
7. Take a backup by hand or wait for 03:00, and confirm it lands in both buckets. Writes since the backup are gone; say so to the people who entered them.

The same steps against a throwaway database are what `just restore-drill` runs on every change, with hostile text in the seed and a per-table content digest. The walk on a real Cloudflare account has not been done: lab: pending. Its checklist: (a) `backup-fetch` from R2, (b) the S3 fetch from the off-account bucket, (c) `d1 create`, `restore-remote`, deploy, sign in, (d) `rescue` and `rescue --revoke-passkeys` landed and no-op on the live head, (e) `offsite-check` passes and `lifecycle list` shows 40 days, (f) `time-travel restore` on a copy, and whether Time Travel survives deleting a database, (g) `backup-size` prints a percentage, (h) with the lock rule on, a PUT whose response is lost and is retried counts as landed (R2 answers the retry 409 `ObjectLockedByBucketPolicy`).

Leaving Cloudflare: a backup is age-encrypted NDJSON, one line per row. `just restore <file> <identity> <recorded value>` decrypts it and rebuilds a SQLite database, the same path the restore drill in `just check` exercises on every change. Keep the age identity, export the CSV too, and run the Worker, or any SQLite reader, elsewhere.

## 11. Known limits

Numbers live in code; see the cited ADR.

- Client erasure is not built; notes cannot be shredded.
- Agents reach a person's own weeks only through `/mcp`, with a personal token or an approved app, off unless `MCP=on` (ADR 0014); nothing there approves, exports or administers. The agent holds its token, so it can change or submit its person's open weeks; an accountant's return undoes a submit. The OAuth code is hand-written and follows a specification that moves, so it needs upkeep. Hosted clients have not been checked against a live deployment.
- Enrolment links are shown once to the issuing admin, never emailed. From a signed-in session `addPasskeyVerify` revokes no other passkey; from a recovery session it revokes all others (ADR 0003).
- `NOTE_KEK` rotation re-wraps client keys, it does not re-key notes: an old KEK plus an old read still opens them. It lives in the same account as the data.
- Rate limiting is approximate, per location, per IPv4 or IPv6 /64. Anyone who knows an email can delay that person's recovery.
- Add-row lists every live project to an admin or accounting admin; picking one assigns them through the audited assignment write. A member sees only assigned projects.
- Single sign-on has no back-channel logout: disabling a person at the provider stops new sign-ins, and offboarding in tidwick ends their sessions. A provider that sends no `auth_time` cannot confirm a step-up: Entra ID needs the `auth_time` optional claim added to the ID token, and Google sends none, so an SSO-only Google person cannot step up (ADR 0003). A provider sign-in with no recent `auth_time` opens an unconfirmed session, so those people meet the prompt, or the need for a passkey, on the first step-up row. A person who enrolled through a provider has no recovery codes until they make some on `/account`; until then an admin recovers them. At least one admin keeps a passkey, since an expired secret or provider outage must not lock the firm out.
- An accounting admin can approve their own week (audited). Roles are not per client. Step-up lasts at most 15 minutes (`STEP_UP_MINUTES`) and includes sign-in.
- Restoring revives access revoked after the backup was taken. A backup is encrypted, not authenticated.
- The chain check and the row digest are beaten by a writer who recomputes them; keep the recorded value (`seq:hash:digest`) off-database, not just the file's own header.
- Export and backup are built in memory under caps (ADR 0010, 0008); the CSV formula escape assumes comma separators.
- Workers invocation logs are off. The 09:00 alert needs `alert_to` and `MAIL` on, and a verified Email Routing destination.
- Clients, projects and task codes are archived, never deleted.
- A wrong mapping on import cannot be undone as a batch; correct cell by cell.
