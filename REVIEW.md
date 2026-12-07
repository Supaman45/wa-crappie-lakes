# Review rules for PNW Fish Camp

Read this before reviewing any change. CLAUDE.md says which changes need a review. This file says what the reviewer must check. Report only real problems, most serious first, each with the file, the line and a concrete way it goes wrong.

## Stop the ship

Any one of these blocks the change until fixed or until Seri says yes.

1. Database access. Every table in `public` keeps RLS on. Write policies (insert, update, delete) compare `(select auth.uid())` to the row's owner column, with the same test in `with check`. No policy grants anything to `anon`. `watch_state` keeps RLS on with no policies.
2. Invite gate. Signup stays invite-only. The `enforce_invite_on_signup` trigger on `auth.users` and `enforce_invite()` are untouched unless the change is about them. `enforce_invite` and `handle_new_user` stay non-executable by `anon` and `authenticated`. `invite_is_valid` returns only true or false, never a row.
3. No lost catches. Nothing deletes or rewrites rows in `catches`, `visits`, `trips` or `spots` except the owner's own explicit action in the app. No migration drops or renames a column that holds user data without a copy step. The Dexie outbox still retries a failed write and never drops it.
4. Lake ids are permanent. `lake_id` on a catch is the lake slug. A change must never alter an existing slug in `lakes.json` or `lakes-or.json`. Oregon slugs end in `-or` and must not collide with a Washington slug. If the Oregon fetch script changes, confirm it still reserves the Washington slugs first.
5. Secrets. No service role key, VAPID private key, cron secret or personal email address in the repo, in client code, or in a function response. The repo is public. Only the Supabase publishable key may appear.
6. Server functions. `/api/watch` sends pushes and writes state only with the cron secret. `dry=1` stays read-only. `/api/push-test` requires a signed-in user and sends only to that user's own devices. Service-role queries filter by the caller's user id.
7. Schema changes arrive as a named Supabase migration, and the security and performance advisors were run after.

## Check every user-visible change

- `npm run build` passes: asset check, `tsc --noEmit`, Vite build.
- `package.json` version is bumped and `docs/SPEC.md` has a dated section that matches what shipped.
- The service worker still precaches the app and still updates itself (`registerType: 'autoUpdate'`, the update check in `src/main.tsx`).
- It works offline: no new screen that is blank or throws without a network. Network failures show a plain message with a way to retry.
- It works at 390 px wide. Tap targets are at least 34 px tall. No horizontal scroll.
- Colors come from the tokens in `src/styles/app.css` `:root`. No new hard-coded hex outside that block, except map marker colors.
- Popups and map labels are built with DOM nodes or React, never `innerHTML` with outside text (stream names, rule titles, catch notes and profile names are outside text).
- Tabs other than Lakes stay lazy-loaded. The main chunk does not grow by more than about 20 KB gzipped without a reason in the spec.

## State rules

- Washington-only data stays on Washington waters: WDFW ramps, emergency rules, trout plants, the Catch Record Card, creek fish data. An Oregon lake must never show a Washington ramp, rule or plant, and a fish kept in Oregon stays off the Washington card.
- Never claim "no ramp" or "no fish" where the app has no data. Say unknown.
- Coast and river rules (beach driving dates, net schedules) cite their source in the code comment and match it. A date or boundary change needs the source link in the spec.

## Copy

Anything Seri reads is plain language, active voice, "you". No em dashes, no semicolons.

## Skip these

Do not report style nits, naming preferences, missing tests for pure UI, or refactors nobody asked for.
