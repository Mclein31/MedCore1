# AQROMED / MedCore: TODO (Operational Brain)

Status key: ⬜ to do · ✅ done · 👤 needs the owner. Order inside each group is priority order. Last verified against the v2 code: 2026-11-16.

## Demo 2026-12-10 readiness (from 2026-11-13 audit)
- 👤 Apply migrations `0002_doctor_pf_timeout`, `0003_notification_reads` and `0004_promissory_installment_payments` (added 2026-11-28) to Neon `demo` (backup branch `demo-backup-2026-11-18` already taken; history shows 0000–0001 applied): `cd apps/api && DATABASE_URL=<demo direct URL> node --import tsx src/db/migrate.ts`. Must happen BEFORE the Worker deploy (the Worker reads the new column, and every ledger recalculation reads the new `promissory_installment_payments` table).
- 👤 Then deploy the Worker: `npm run deploy -w @medcore/api`; confirm `placement.region gcp:asia-southeast1` and one AI call from a Philippine network. This also ships the 2026-10-28 one-call Cora and cooldown fallback, the 2026-11-13 API fixes (staffEncounters, hmoAppealService, patientPortal, gatePass) and the 2026-11-28 API fixes (installment payments, eSOA void guard, atomic invite/lockout, cron purge log). Rebuild the Vercel dashboard after the push.
- 👤 Shift demo dates on 2026-12-09: `cd apps/api && DATABASE_URL=<demo direct URL> SHIFT_ALLOW_REMOTE=<host> npm run db:shift-demo-dates -- --apply` (dry run without `--apply`; take a Neon branch first). Calendar reminder set for 2026-12-05.
- 👤 iPhone: run `npm run native:prebuild -w @medcore/mobile` (new speech-recognition plugin), open `apps/mobile/ios/MedCore.xcworkspace`, pick a signing team, Release config, Developer Mode on; free-team installs expire in 7 days, reinstall the day before. Rebuild after any JS change.
- 👤 Check Cloudflare Workers/Hyperdrive plan limits; set up Gemini billing (free tier 15 RPM for Flash Lite; Cora now makes 1 call per answer, was ~3). Local `.env` `GEMINI_PRO_MODEL` set to `gemini-3.1-flash-lite` on 2026-10-28.
- 👤 Watch the final cut (`docs/media/production/medcore-final.mp4`, V6) and review V7 / the 32 s promo end to end with sound against the competition checklist and honesty notes before submitting.
- 👤 PGC Digital Innovation Challenge presentation 2026-12-10, SP Session Hall, Capitol Compound, Tuguegarao City (12-slide deck `MedCore_Presentation_Deck.pptx`, kept outside the repo; 5-minute pitch and 10-minute defense).
- Notes from the audit (no action): CF4 checks and RTH score now come from the latest AI pre-flight audit and never-audited claims stay neutral; the statutory "45 mins (DOH AO 2021-0037)" citations stay on the radar and velocity chart by design; no dashboard OCR UI ever existed, so OCR stays mobile-only (D6); retired password-login / patient-selector code paths are left in place, unused (M5).

## Open: product and data
- ⬜ Refunds/reversals flow for `ledgers.credit_cents` (a waiver after payment shows a refund due but there is no refund action yet; voiding is blocked once money moved).
- ✅ Trapped capital differs between RCM Analytics (₱65,250 tile) and the Overview briefing (₱21,350); align the definitions — done 2026-11-16: shared `sumTrappedCapitalCents` in `@medcore/domain` sums unpaid `balanceCents` for `HMO_FINAL_LOA` and `PENDING_SETTLEMENT` across both views.
- ✅ Appeal letter admission date and clearance header MRN label (filming rough edges) — done 2026-11-16: `APPEAL_SYSTEM_PROMPT`/`hmoAppealService` enforce `letterDate` and reject `admissionDate` in the letter date header; `ActiveDischargeRadar`, `EncountersLedgerPage`, and `PrintDocumentContainer` table headers changed from `Patient & MRN` to `Patient & Encounter`.
- ✅ Cora's money explanations varied between calls (once ₱350 → ₱3,500, once said the HMO ₱5,000 made up the balance), so ground the reply's numbers in the ledger — done 2026-11-16: `coraService` passes structured `server_record.authoritativeLedger` figures (charges, `deductionsReducingBill`, `patientResponsibilityBreakdown` including `coverageShortfall`, payments, remaining balance) with `₱` formatting, prompts restrict replies to those numbers and separate deductions from balance, and `findUngroundedPesoAmounts` triggers one automatic correction retry listing allowed ledger figures before falling back cleanly (without caching) to a labelled deterministic ledger summary (`buildDeterministicLedgerSummary`).
- ⬜ Remaining filming rough edges: RN warning "Unsupported dashed / dotted border style". (Pass buttons, Home draft-bill overlap, ISO appeal deadline, computed AR aging, appeal date, encounter header, trapped capital alignment and Cora ledger grounding were fixed 2026-10-29 / 2026-11-13 / 2026-11-16.)
- ✅ Dashboard main JS chunk was 570 KB (Vite 500 KB warning); re-check after the 2026-11-13 code splitting — done 2026-11-16: `npm run build` emits `index-*.js` at 340.74 kB (106.48 kB gzip) and `OriginalWorkspace-*.js` at 267.67 kB (55.89 kB gzip) with no >500 KB warning; no further splitting needed.
- ⬜ 15-second teaser (S1 hook, S5 waterfall, S9 payment, logo): would need to be cut from `medcore-final.mp4` (production sources are not in the repo).
- ⬜ Mobile follow-ups: EAS project and signed store builds, physical-device checks (keychain, Dynamic Type, VoiceOver, safe areas, reduced motion, native photo selection for OCR), push notifications when a bill is ready, refund display once the API has refunds.

## Open: security and release gates (prototype only today)
- ⬜ H8: confirm ownership of `medcore1.vercel.app` (it served an unrelated site on 2026-10-16) and drop it from `ALLOWED_ORIGINS` in `apps/api/wrangler.jsonc` if it is not ours.
- ✅ No staff AI rate limiter in v2 (only per-patient Cora/OCR) — done 2026-11-16: added Postgres-backed `LIMITS.staffAi` (`staff-ai`, 60 per 600 s per `staff.id`) enforced across all `/api/v1/staff/ai/*` endpoints.
- ✅ Re-check H6 login fixes & M5 public health endpoint (from 2026-10-16 audit) against v2 — done 2026-11-16: H6 is implemented in v2 (`Email` trim/lowercase, uniform `401 INVALID_CREDENTIALS` across missing/inactive/locked/bad-password, `verifyAgainstDummy` keyed by iteration count, `timingSafeEqual`, `12–128` password policy with `128`-char login cap, patient email OTP + admin invite reset; expanded tests in `security.test.ts`); M5 `/api/health` returning only `{ status, database: 'ok' | 'error' }` (503 on error) matches the audit's exact fix with details behind auth (added 503 non-leak test).
- ✅ M9 and D13 re-checked against v2 (2026-11-28). M9: the old criticals (`shell-quote`) and Tailwind 3 chain are gone and CI has an audit gate; residuals are below. D13: the hourly cron purges login codes and MFA challenges (24 h after expiry), rate-limit buckets (24 h) and sessions (30 days after expiry or revocation), now covered by `retention.test.ts`; `ai_result_cache` and `sms_dispatches` no longer exist. Gaps are below.
- ⬜ Abuse controls beyond the current rate limits (patient email-code identity is done).
- ⬜ Backend-bound expiring magic links (the Clarify selector is a demonstration); real gateway confirmation and legal signing (simulated by design; see DECISIONS); production controls for staff simulation workflows.
- ⬜ npm audit residuals (2026-11-28): server/web production graph clean; whole repo 10 (9 moderate, 1 high), mobile production 3 moderate. The high is dev-only `undici` 7.29.1, pinned by `wrangler` 4.151.0's miniflare. `picomatch` GHSA-fc5q-39xc-vjpf was withdrawn 2026-11-18. Plain `npm audit fix --dry-run` no longer hits ERESOLVE, but it would also move expo, Babel and wrangler, so it was not applied. See suggested improvements.
- ⬜ Official PhilHealth eSOA DTD conformance is unproven (current XML is syntactically valid with the circular namespaces).

## Open: database and environments
- 👤 Delete the Ohio Neon project after the rollback window (permanent). Local Ohio `.env` backups were deleted 2026-10-22.
- ⬜ For a real pilot, point Hyperdrive at the `production` branch (schema only, 0 rows).
- ⬜ Local sign-in: confirm which backend (local or hosted) the user's mobile account was created on; reseeding deletes locally created accounts and local and hosted accounts do not sync.
- ⬜ Hosted guarantor Juan (`mcleinonza0531+juandelacruz@gmail.com`) resolved to a patient with zero encounters in the v1 data; re-check on the v2 `demo` seed.

## Open: verification gaps
- ⬜ Exhaustive browser E2E certificate is BLOCKED: approval review rejected a live uncapped ₱21,000 QuickSign, and a user handoff is pending. Do not bypass the held action.
- ⬜ Persisted parity, PostgreSQL rollback and concurrency, and native synchronization were verified only on local or synthetic setups.
- ⬜ Dashboard scorecard and footer metrics are legacy values, not certified live measurements.

## Done
- ✅ (2026-11-13) Demo-readiness fixes on dashboard, mobile and API; standalone Release builds for iPhone/Android; Cora voice input; per-patient AI limits; `db:shift-demo-dates` script.
- ✅ (2026-11-09) Product video V7 and 32 s promo committed (`docs/media/production/`); final cut V6 `medcore-final.mp4` (about 4:40) with `MEDCORE_SCRIPT_FINAL.md` (2026-10-29). Production sources are not in the repo, so the films cannot be re-rendered from repo files.
- ✅ (2026-10-28) Per-IP limits raised to network-wide ceilings; mobile defaults to the hosted Worker; Gemini cooldown and one-call Cora (code; Worker deploy pending above).
- ✅ (2026-10-17) v2 rebuild merged into `main` after the full `TESTING_GUIDE.md` acceptance suite passed; deployed: Neon `demo` migrated and seeded with the v2 schema, Worker `medcore-backend` (version `f6062a1e-d871-49e0-ba0a-55ee1a48ac3f`) with Hyperdrive `b611eac58efa4966b649dfa7d1631b2a`, Vercel `https://med-core1.vercel.app` via root `vercel.json`.
- ✅ (2026-10-17) Original v1 mobile and dashboard UI restored on the v2 API (v2 staff login/MFA kept); v1 server capabilities ported (AI stack with PHI scrubbing, notifications and simulated SMS outbox, coverage detail, RCM analytics, facility SLA, admission edits, promissory installments).
- ✅ (2026-10-16) v2 domain package, hardened API, staff dashboard (patient web portal removed; patients use the mobile app), v2 mobile app, shared `@medcore/icons`; CI workflow.
- ✅ 2026-10-16 audit items implemented in v2 by design (verified in code 2026-11-15): C1 (no password prefill, `SEED_PASSWORD`, seed refuses remote hosts), C2 (patient email-code sign-in only), C3 (Postgres rate limits on login, codes, MFA, gate-pass verify, payments and patient AI), H1 (PIN derived not stored, 5 wrong PINs void the pass), H2 (`SameSite=Strict` + `x-medcore-csrf` header + Origin/Fetch Metadata), H3 (no web token in `localStorage`; cookies only), H4 (`env.ts` validation, `GATE_PASS_SECRET` required, no public fallback), H5, H7 (30 min staff idle timeout), H9, H10 (physicians scoped to own patients), M1 (client IP from `cf-connecting-ip` via `TRUST_PROXY=cloudflare`), M2 (security headers), M3 (audited PHI reads), M4 (AI input caps), M6 (`PATIENT_ONLINE_PAYMENTS`), M8 (waiver separation of duties), D15 (append-only audit log), staff TOTP MFA and invitations, Vitest + CI + lint, `encounters.ts` split into route modules.
- ✅ Obsolete (v1 only, superseded by the v2 schema 2026-10-17): v1 migration drift D12 (`__drizzle_migrations` 0004–0007 on `demo`), the draft security migration `0006`/`0008`, `ai_conversations`/`ai_audit_logs` telemetry tables, and the Oct 11–14 v1 dashboard/mobile publication task.

## Suggested improvements (research 2026-11-28)
Found but not done. Items marked (UI) would change something a user sees or does, so they wait until after the demo or need the owner.

### Defects confirmed
- ✅ `POST /api/v1/staff/promissory-notes/:id/installments/:seq/pay` always returned 500: it rewrote `schedule`, which the `promissory_notes_terms_frozen` trigger rejects — done 2026-11-28: migration `0004` adds the append-only `promissory_installment_payments` table; `payPromissoryInstallment` (`services/settlement.ts`) locks the encounter then the note, records a payment and official receipt for the scheduled amount, links them to the installment (unique per note and sequence), and marks the note `SETTLED` (status only) after the last one. `recalculateLedger` counts financed as active principal minus paid installments, so each installment moves from financed to paid and the balance never reopens. Optional body `{ rail, payerName, externalReference }` (default cash by the borrower), so the existing `v2Bridge.ts` call with `{}` works. Errors: 409 `INSTALLMENT_ALREADY_PAID`, `NOTE_NOT_ACTIVE`, `STAY_VOIDED`; 404 for an unknown installment. Route test in `money.test.ts`. Not deployed (needs `0004` first, see Demo readiness).

### Found by reading the code (not reproduced unless noted)
- ⬜ An expired (24 h) or voided (5 wrong PINs) exit pass cannot be reissued: no route does it. Check demo passes before 2026-12-10.
- ⬜ (UI) `/encounters/:id/notify` needs only `encounter:read`, so an HMO coordinator (reproduced) can write free text that appears in the patient's timeline.
- 👤 Waiving a PF or room charge clamps the patient excess to remaining `COVERED` lines only, ignoring `EXCLUDED` ones — checked 2026-11-28, kept by design: an excess (room-upgrade differential, PF above the ceiling) is the part of a payer-covered line above the payer's allowance (`MedCore_Vault/DOMAIN/hmo.md` §2, `ONTOLOGY.md` Excess PF), and an `EXCLUDED` line is already fully the patient's. Counting `EXCLUDED` lines would charge the excess twice (worked case: ₱1,000 more for the patient and ₱1,000 less PhilHealth) or make the waiver fail with 422 "Patient-only amounts exceed the gross bill". Fixed instead the real defect in that calculation: removed lines were counted, so a waiver after a removed room/PF line kept an excess with nothing under it and failed with 422. Pinned in `money.test.ts`. Owner call only if an excess should ever sit on an `EXCLUDED` line; related: `sign-pf` and `/adjustments` already allow an excess on a category whose only lines are `EXCLUDED` (the waterfall bound counts them), which double-charges the same way.
- ✅ eSOA export still worked for a voided stay — done 2026-11-28: `GET /encounters/:id/esoa.xml` returns 409 `STAY_VOIDED` like the other voided-stay guards; tested in `money.test.ts`.
- ✅ Two concurrent accept-invite calls with one token could both set a password; failed-login counting was not atomic — done 2026-11-28: accept-invite spends the token in the same conditional `UPDATE` that sets the password (`WHERE` token hash, expiry, active; the loser gets 410 `INVITE_INVALID`); a wrong password is counted by one atomic `UPDATE` from the stored count that sets the lock exactly once and does not count failures that land after the lock. Concurrency tests in `security.test.ts`.
- ⬜ v2 exposes `/staff/ai/cora/chat`, but a carried-forward decision says staff cannot call Cora. Reconcile.
- ✅ The Worker `scheduled` handler did not log purge counts (Node did) — done 2026-11-28: both runtimes call `runRetentionPurge` (`services/retention.ts`), which logs `retention purge` with the counts or `retention purge failed`; tested on the real Worker handler in `retention.test.ts`. Note: in both runtimes the logger redacts the `codes` count (its key contains "code"); left as is.
- ⬜ Refunds are still missing; a waiver after payment records `creditCents` and still issues the exit pass (now tested).

### Retention (D13)
- ⬜ No retention period for `audit_logs` (append-only; holds IP, user agent, staff/patient email and SMS message text), timeline events or patient records. Owner/DPO policy decision under RA 10173.
- ⬜ Not purged: `staff_notification_reads`, used recovery codes, expired invite token hashes, abandoned pending MFA secrets.

### Dependencies (M9), after the demo
- ⬜ `npm install -D wrangler@^4.165.0 -w @medcore/api` clears the `undici` high; then test `wrangler dev` and a deploy. A root `overrides` entry was tried and rejected (`npm ls` reported an invalid tree).
- ⬜ `drizzle-kit` → old `esbuild` (moderate) and `@expo/fingerprint` → `minimatch` (moderate): npm offers only breaking downgrades.
- ⬜ `expo install --check` (2026-11-28): `expo` 58.0.25 → ~58.1.0, plus patches for `expo-crypto`, `expo-notifications`, `expo-splash-screen`. Needs a native rebuild and device check.

### MedCore-Website (read only, nothing changed)
- ⬜ The contact form sends nothing: `src/main.js` waits 700 ms, then says "Received" and that the team will reply within 1 business day.
- ⬜ The copy uses figures `NOTES.md` §2 retracted (15–20% RTH, 8-hour discharge, PHAPi ₱4–10B) and calls demo economics "verified". Check before judges see it.
- ⬜ It says the exit pass PIN has 4 digits (two places); it has 6.
- ⬜ Canonical URL is the placeholder `medcore.example.com`; `og:image` is a relative SVG, which many link previews ignore.
- ⬜ `vite` 6.4.4 has a moderate dev-server advisory (compatible fix available); `vercel.json` sets no security headers.

