# Remember Me — Project Handover & Operations Guide

**Last updated:** 2026-12-23
**Current public release:** `2.4.0` (versionCode `22`)
**Pending preview:** none.
**Website picture attachments:** live on <https://remember-me-journal.vercel.app/>; **Android app attachments: live since `2.3.0`; Android hardware Back-button fix live in `2.4.0`** (see sections 4 and 6).
**Photo storage:** Cloudflare R2 private bucket behind the `remember-me-media` Worker gateway, with Supabase Storage kept as legacy dual-read fallback (see section 4).
**Live website:** <https://remember-me-journal.vercel.app/>  
**Shared backend:** Supabase project `adrfgcqwwmzcfyofcjfo`  
**Android package:** `com.umo.rememberme`

This is the master handover for the Remember Me website and Android app. It is written so a new developer or AI model can resume safely without access to the original chat. Keep it factual: if code and this document disagree, inspect the code and update this document.

There are three identical copies:

- `C:\Users\umerq\Desktop\RM Active\RememberMe-PROJECT.md` — Desktop copy for easy access
- `C:\Users\umerq\Desktop\RM Active\remember-me-app\PROJECT.md` — app repository
- `C:\Users\umerq\Desktop\RM Active\remember-me-glass\PROJECT.md` — website repository

Update all three together. The app and website repositories are the source of truth for code; this document is the source of truth for process.

(There is also an older archived copy inside `C:\Users\umerq\Desktop\RM Active\RM FULL PACKAGE UP TO 15-12-26\RememberMe-PROJECT.md`. It is a 2026-12-14 snapshot kept with that archive and is intentionally **not** updated; never use it as the current handover.)

---

## 0. Read this first

### The non-negotiable app workflow: preview → user testing → explicit approval → publish

**Every change to the Android app must first be delivered as a preview APK. Do not create a GitHub release, change `public/update.json`, deploy a new download link, or tell the user an update is published until the user has explicitly approved the tested preview.**

This is a product requirement, not a suggestion. A test passing, a build succeeding, or the user saying “looks good” while discussing the change is not the same as approval to publish. Wait for a clear statement such as “approved”, “publish it”, or “go ahead and release it.”

During preview:

- Build an installable APK with a `-preview.N` version name.
- Give the user the exact file, version name, versionCode, size, SHA-256, and a short test list.
- Do **not** touch the live `public/update.json`.
- Do **not** create or modify a GitHub release.
- Do **not** replace the MediaFire letter link.
- Do **not** announce the update as published.

After approval, rebuild/finalize the release, verify it, then follow the release runbook in section 12.

### Other hard rules

1. **Never test destructive operations against Ammu's real account or live journal data.** Use a dedicated Supabase test account. Credentials are private and must not be committed here or anywhere in either repository.
2. **Preserve the personal letter.** The letter at the top of the website Write tab is deeply personal. Do not rewrite its copy, style it into something generic, or change the MediaFire download button without an explicit request. Only obvious typo/capitalization fixes have been made.
3. **Preserve the look and feel.** Liquid glass, the flower/app mark, warm cream/rose/sage palette, kawaii sounds, gentle motion, and the handwritten feel are part of the product. Do not replace them with a generic template.
4. **Keep one shared identity.** The app and website must use the same Supabase project, the same Google provider, and the same user accounts. Entries and notebooks must continue to merge both ways.
5. **Keep the signing identity.** Existing installs can only update if every future APK is signed with the same certificate. See section 11.
6. **Commit and push both repositories after changes.** Do not leave a successful build only in `C:\rm`, which is not a Git repository.
7. **Do not expose secrets.** Never commit `.env`, `.env.local`, service-role keys, OAuth client secrets, Vercel tokens, GitHub tokens, or the signing keystore.
8. **Keep photos private.** Picture attachments live only in private storage: the Cloudflare R2 bucket `remember-me-journal-media` reached exclusively through the `remember-me-media` Worker gateway (which verifies the Supabase token and enforces the owner prefix), and the legacy Supabase `journal-media` bucket used for dual-read fallback until the owner explicitly approves deleting the originals. Never expose public URLs or make either bucket public, never put image bytes in localStorage or `entries.json`, and never sign or render sealed-capsule photos (except the owner-scoped copy-first migration and ZIP restore backups). Never put the service-role key or the Worker's `MEDIA_SIGNING_SECRET` in either repository or client. Test attachments only with disposable accounts, never Ammu's real journal.

---

## 1. Current status snapshot

| Item | Current value |
|---|---|
| Website | <https://remember-me-journal.vercel.app/> |
| Website repository | `umarduino/Remember_me_site`, branch `main`, public |
| App repository | `umarduino/Remember_me_app`, branch `main`, private |
| Release that produced v2.4.0 | App `2cd8818`; website `cbacb44` (R2 + release), `58d8588` (permanent photos note + MediaFire 2.4.0 letter link) |
| Live release | GitHub release `v2.4.0` in `umarduino/Remember_me_site` |
| Live APK size | `96,607,774` bytes |
| Live APK SHA-256 | `a4237979b60de73f303d0d210fea092a0305b28a9d010d142662c62e5c4cc5ba` |
| Update manifest | <https://remember-me-journal.vercel.app/update.json> |
| Latest APK URL | <https://github.com/umarduino/Remember_me_site/releases/latest/download/RememberMe.apk> |
| Letter APK link | <https://www.mediafire.com/file/3kt5k9e1wi4x3r5/RememberMe-2.4.0.apk/file> |
| Photo bucket (private) | Cloudflare R2 `remember-me-journal-media` |
| Photo gateway | Worker `remember-me-media` — <https://remember-me-media.rememberme-media-umo.workers.dev> |
| R2 Worker version | `d82b1fd2-43a0-4d0b-b041-551fa353ce2f` (Cloudflare account `b1589ad06e96c6166bfcd4ab6fc7d20b`) |
| OAuth app callback | <https://remember-me-journal.vercel.app/auth/app> |
| Supabase project ref | `adrfgcqwwmzcfyofcjfo` |
| Supabase URL | <https://adrfgcqwwmzcfyofcjfo.supabase.co> |
| App certificate SHA-256 | `FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C` |
| Android support | Android 7.0+ (`minSdk 24`), current build targetSdk 36 |

The v2.2.3 release was verified end-to-end on the Android emulator, including the updater path from 2.2.3-preview.1 (versionCode 12) to 2.2.3 (versionCode 13), with the saved draft and entry preserved. The v2.2.1 physical-device check also verified Google sign-in returning from Chrome to the app. Release `2.2.4` (versionCode `16`) was verified on the emulator installed over `2.2.4-preview.2` (versionCode `15`) with disposable test accounts only: per-account databases stayed isolated across sign-in/sign-out/delete, legacy `rm_local.db` stayed untouched, and sticker sync merged as an append-only union (including immediate `collector` awarding on notebook creation).

Release `2.2.5` (versionCode `18`) adds paged fetching for entries/notebooks in both clients: stable `created_at`+`id` ordering, 500-row pages, dedupe/no-progress guards, and abort-on-any-page-error so sync never infers deletions from an incomplete fetch. It was verified on the emulator with a disposable account seeded to 1,005 extra entries (all 1,015 pulled locally, oldest included; remote cleanup then propagated only in that account). `public/update.json` pointed at the `v2.2.5` GitHub release asset `RememberMe.apk` until `2.3.0` superseded it.

**Picture attachments and sync hardening shipped in `2.3.0` (versionCode `19`, 2026-12-22).** Website picture attachments went live on 2026-12-21; the additive Supabase migration `supabase-attachments-migration.sql` was applied to the live project by the user. The website was verified against the real backend with disposable accounts A/B (private uploads, signed-URL viewing, sealed-capsule hiding, realtime, PDF/Markdown/ZIP export, cross-account ZIP import re-keying, edit/delete cleanup, re-import dedupe, console hygiene). Android parity shipped in `2.3.0` with the same backend contract, ZIP v2 backup, deterministic cross-account re-keying for entries and notebooks, and a self-heal for notebook ids that earlier preview builds had pushed into conflict. Before release, the Android preview was verified on the emulator with disposable accounts A/B: photo write/edit/remove/add-limit, EXIF/GPS strip, metadata-only SQLite, thumbnails/gallery/lightbox, sealed-capsule hiding, guest mode text-only and guest photo-import abort, export ZIP/Markdown/PDF with photo bytes, ZIP re-import and legacy JSON import, delete/cascade cleanup scoped to the owner, a 24/24 cross-account RLS/storage probe, and cloud snapshot diffs showing zero changes to the other account. The final `2.3.0` APK was installed over the preview and verified signing in and syncing cleanly with the cloud unchanged. Until `2.4.0`, `public/update.json` and GitHub release `v2.3.0` pointed at the final `RememberMe.apk` (SHA-256 `0da78303a9c9f5bfa7b7a424090c87daa304161dd15081d01cefb31c974b1127`); the preview APK (version `2.2.5`/versionCode `18`) is archived as `RememberMe-2.2.5-preview.2-photos.apk`. Disposable test data was cleaned back to baseline: A = 6 entries / 5 collections, B = 10 entries / 3 collections, zero storage objects in both accounts. The MediaFire letter link was not touched.

**Cloudflare R2 photo storage and the Android Back-button fix shipped in `2.4.0` (versionCode `22`, 2026-12-23).** The website R2 rollout was committed at `cbacb44` (Worker `workers/media-gateway` + dual-read fallback + copy-first migration), Vercel env vars were set and the site deployed, while the live `update.json` and GitHub release stayed at `2.3.0`/`19` during previews. Preview.1 (`2.4.0-preview.1`/versionCode `20`, archived as `RememberMe-2.4.0-preview.1.apk`, SHA-256 `8191bc03094d2fdc5b83ca591cdc112aaf49d8f39010b9ca8c6548bf45fe74e3`) passed R2/migration/guest/isolation tests on disposable accounts A/B, including dual-read, copy-first migration with SHA-256/size verification, R2 upload/cleanup, sealed-capsule export behavior (ZIP includes all 4 photos; Markdown/PDF hide the sealed body and photos), and cross-account isolation; testing also reproduced the Android 15 hardware Back-button bug (Back exited from entry detail instead of returning to Entries). Preview.2 (`2.4.0-preview.2`/versionCode `21`, archived as `RememberMe-2.4.0-preview.2.apk`, SHA-256 `bc7088e01b35b06a21b03255125fca932d3a16b730c386e193e5ef649d810339`) carried the Back fix (`predictiveBackGestureEnabled: false`, manifest `enableOnBackInvokedCallback="false"`, `backBehavior="fullHistory"`, edit-mode `BackHandler`) and passed hardware-Back tests for entry detail, cross-tab history, edit cancel, delete alert, sheets and photo lightbox, plus R2-rendered photos and confirmed UI deletion cleanup. After the user's conditional approval, tests and isolation were re-verified (final A/B probe 29/29 passed including R2 owner-prefix allow/deny and RLS/storage checks; disposable accounts restored to baseline A = 6 entries / 5 collections / 0 objects, B = 10 / 3 / 0, zero Supabase objects and zero R2 keys). The final `2.4.0` APK (versionCode `22`) was rebuilt from the approved source, verified with `aapt`/`apksigner` (package `com.umo.rememberme`, certificate SHA-256 `FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C`), installed over preview.2 and smoke-tested. GitHub release `v2.4.0` and `public/update.json` point at the final `RememberMe.apk` (SHA-256 `a4237979b60de73f303d0d210fea092a0305b28a9d010d142662c62e5c4cc5ba`, `96,607,774` bytes). Preview APKs were archived separately and never uploaded to GitHub Releases or `update.json`; the MediaFire letter link was not touched. Real-account migration of Ammu's existing Supabase photos to R2 and any deletion of Supabase originals still require separate explicit owner approval (the migration is copy-first and never deletes originals). On 2026-12-23, at the user's explicit request, the website Write tab's photos announcement was made permanent (non-dismissible, no close button; the old `rm-photos-note-tucked-away` flag is no longer read) and the letter's download panel APK button was updated to the MediaFire copy of `2.4.0` (`https://www.mediafire.com/file/3kt5k9e1wi4x3r5/RememberMe-2.4.0.apk/file`; meta `Version 2.4.0 · 92 MB · Android 7.0+`) in site commit `58d8588`; the letter copy and signature were not changed.

### Data recovery status

- **Restored (2026-12-19):** The PDF backup was imported into `umarrbinqaiser@gmail.com` (`c10110dd-e083-4a67-bc57-604de5889b0a`) and the user confirmed all entries are back, including the 33 that had been missing. Take a fresh ZIP backup from Settings after sync settles so the restored journal has a clean backup.
- **Pending:** 23 older entries (14-25 March 2026) remain under `muhammadumar.uet.ee@gmail.com` (`dd0f9ceb-3fb6-4ea7-9593-d559a990ed14`). `C:\Users\umerq\Desktop\RM Active\recover-older-entries.sql` moves them to `umarrbinqaiser@gmail.com` by updating `user_id` only (no deletions); run it in the Supabase SQL Editor only if that move is still wanted.

---

## 2. What Remember Me is

Remember Me is a private journal for Ammu, made by Umo.

- The **website** is a warm, installable PWA with the same journal data. It contains the personal letter and an Android download button.
- The **Android app** is a sideloaded Expo/React Native app that is local-first and syncs to the same Supabase tables as the website.
- The **same Supabase account** gives the same journal on phone and browser.
- The app has an **in-app updater** that checks the website's `update.json`, downloads the newest GitHub release APK, verifies its SHA-256, and opens Android's installer.
- The letter's APK button points to a **MediaFire copy of 2.4.0** (<https://www.mediafire.com/file/3kt5k9e1wi4x3r5/RememberMe-2.4.0.apk/file>), separate from the GitHub updater. Keep these two distribution paths distinct.

### High-level map

```text
Browser / installed PWA
        │
        │ Supabase JS (auth + Postgres + Realtime)
        ▼
Vercel static website ──────────────► Supabase project
        │                              ▲ Postgres + Realtime
        │ /update.json                 │ legacy/fallback private bucket journal-media
        │ /auth/app                    │
        ▼                              │
Android app ───────────────────────────┘  same accounts and tables
        │
        ├── checks /update.json on the website
        ├── downloads latest GitHub release APK
        ├── opens Android package installer
        │
        └── photo bytes ──► Cloudflare Worker remember-me-media (verifies Supabase token,
                            enforces <ownerId>/ prefix, signs short-lived URLs)
                                      │
                                      ▼
                             private R2 bucket remember-me-journal-media
```

Photos upload to R2 when the provider flag is enabled (both clients in `2.4.0`). Reads are dual-read: R2 signed URLs/downloads first, with Supabase Storage fallback for legacy or missing objects.

Google OAuth flow:

```text
Android app
  → Supabase signInWithOAuth(provider=google, redirectTo=/auth/app)
  → Google account chooser
  → Supabase callback
  → https://remember-me-journal.vercel.app/auth/app#access_token=...
  → Android App Links hands that URL to com.umo.rememberme
  → app parses the fragment, calls supabase.auth.setSession()
  → cloud sync starts
```

---

## 3. Repositories and local workspaces

| Workspace | Purpose | Important notes |
|---|---|---|
| `C:\Users\umerq\Desktop\RM Active\remember-me-app` | App source repository | Git repo; `main`; private GitHub repo. Contains stale generated `android/` directory that is gitignored and **not** the build source. |
| `C:\Users\umerq\Desktop\RM Active\remember-me-glass` | Website source repository | Git repo; `main`; public GitHub repo; Vercel project linked in `.vercel/project.json`. |
| `C:\Users\umerq\Desktop\RM Active` | Active project folder | Holds `remember-me-app`, `remember-me-glass`, the handover copy, SQL files, backups, and the APK archive. |
| `C:\Users\umerq\Desktop\RM Active\apks version control` | APK archive | All release and preview APKs from 2.0.0 through 2.4.0 (including the 2.2.5/18 photo preview as `RememberMe-2.2.5-preview.2-photos.apk` and the 2.4.0 previews as `RememberMe-2.4.0-preview.1.apk` and `RememberMe-2.4.0-preview.2.apk`). |
| `C:\rm` | Native Android build mirror | Full working copy used to produce release APKs. **Not a Git repository.** Contains `C:\rm\android`, the authoritative native config (including `android:enableOnBackInvokedCallback="false"`), `C:\rm\android\app\debug.keystore`, and `C:\rm\.env` (Supabase + R2 provider flags). |
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\SETUP.md` | Old setup notes | Stale in places (old project name, old JDK path). This handover supersedes it. |
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\AGENTS.md` | Expo agent rules | Read before changing app code. It warns that Expo SDK 58 APIs must be checked against versioned docs. |
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\app.json` | Expo config | Package, version, App Link intent filter, permissions, plugins, `predictiveBackGestureEnabled: false`. |
| `C:\rm\android\app\build.gradle` | Native APK config | Authoritative `versionCode`/`versionName` and signing config for the APK. |

### Why `C:\rm` exists

The repository's own `android/` folder is stale (it contains v2.0.0 / versionCode 5) and is ignored by Git. The working native project used for current builds is `C:\rm\android`. Do not build from the repository's `android/` folder and assume it is current.

The app repository is still the source of truth for JavaScript/TypeScript, assets, and `app.json`. Before every build, sync those into `C:\rm`, then build from `C:\rm\android`. A successful build in `C:\rm` means nothing for source control until the same source changes are committed in `C:\Users\umerq\Desktop\RM Active\remember-me-app`.

### Git and access notes

- GitHub CLI (`gh`) is still **not** authenticated. Git's credential helper already holds a working GitHub credential for `umarduino`. The `v2.3.0` GitHub release was created and its asset uploaded through the GitHub REST API using that stored credential (a local disposable helper script; the token was never printed or committed). `gh auth login` or the GitHub web UI also works. Never print tokens or commit credentials/helper scripts.
- Vercel CLI is authenticated and the website is linked. The known-good deploy command is `vercel --prod --yes` from the website repository.
- The website repo is public. The app repo is private. Neither repo should contain secrets.

---

## 4. Shared Supabase backend

### Project and auth

- Project ref: `adrfgcqwwmzcfyofcjfo`
- URL: `https://adrfgcqwwmzcfyofcjfo.supabase.co`
- Auth providers in use: Google OAuth and email/password.
- Both clients use the **same** project and therefore the same accounts.
- The Supabase anon key is intentionally public in the clients. Protection comes from Row Level Security. **Never** ship the service-role key in the website or APK.
- The app stores its Supabase session in `expo-sqlite/kv-store` under `rm_cloud_auth`; the website uses browser storage managed by `@supabase/supabase-js`.

Supabase's redirect allow-list must contain both:

- `https://remember-me-journal.vercel.app`
- `https://remember-me-journal.vercel.app/auth/app`

The website's Google button redirects to the site origin; the app deliberately redirects to `/auth/app` so the App Link can take over. If either callback is removed from the allow-list, one of the two clients will stop signing in.

### Tables used by both clients

#### `journal_entries`

| Column | Type / meaning |
|---|---|
| `id` | uuid primary key; shared between local and cloud |
| `user_id` | uuid references `auth.users(id)`; RLS owner |
| `subject` | text, optional title |
| `content` | text body |
| `mood` | text key: `joy`, `calm`, `sad`, `love`, `fire`, `dream`, or null |
| `tags` | text array |
| `ai_nudge` | text, optional local/AI nudge |
| `time_capsule_date` | timestamptz; entry hidden until this date |
| `time_capsule_delivered` | boolean |
| `is_favorite` | boolean |
| `collection_id` | uuid, optional notebook |
| `attachments` | jsonb array, default `'[]'`; photo metadata only (added 2026-12-21). See “Picture attachments” below. |
| `word_count` | integer |
| `created_at` | timestamptz |
| `updated_at` | timestamptz |

#### `collections`

`id` uuid, `user_id` uuid, `name` text, `emoji` text, `color` text, `created_at` timestamptz. RLS owner-only.

**Caveat:** the website's `collections` table has no `updated_at` column. The app maps a cloud collection's `updatedAt` to `created_at`. Creating and deleting notebooks syncs; renaming/editing a notebook is not robustly synchronized. Do not add `updated_at` casually unless both clients are updated and tested.

#### `user_profiles`

`id` uuid (same as `auth.users.id`), `email`, `display_name`, `avatar_url`, `earned_stickers` text array, `word_count_goal` integer, `theme` text, `dark_mode` boolean, `reminder_time` text, `created_at`, `updated_at`.

The app syncs the display name, word goal, and earned stickers. The website keeps its theme/dark-mode preferences. Do not overwrite the website's theme preferences from the app without a product decision.

### Picture attachments (website live 2026-12-21; Android live in 2.3.0 on 2026-12-22)

Files (website): `src/lib/attachmentModel.ts`, `src/lib/attachments.ts`, `src/hooks/useAttachmentUrls.ts`, `src/components/Attachments.tsx`, `src/components/JournalEditor.tsx`, `src/components/EntryModal.tsx`, `src/components/EntryCard.tsx`, `src/components/Settings.tsx`, `src/lib/backup.ts`, migration `supabase-attachments-migration.sql`. Files (Android): `src/lib/attachmentModel.ts`, `src/lib/attachments.ts`, `src/hooks/useAttachmentUrls.ts`, `src/lib/importIds.ts`, `src/lib/backup.ts`, `src/lib/cloudSync.ts`, `src/lib/cloudSyncContext.tsx`, `src/app/(tabs)/index.tsx`, `src/app/entry/[id].tsx`.

Backend (migration applied to the live project on 2026-12-21; the script is strictly additive and idempotent):

- `journal_entries.attachments jsonb not null default '[]'` — metadata rides on the entry row and follows the same sync/LWW as the entry.
- Private Storage bucket `journal-media` (JPEG only, 10 MB object limit). **No public URLs and no public bucket policy.**
- Storage RLS policies allow a signed-in user to select/insert/delete only objects under their own `<auth.uid()>/...` prefix.
- Object paths are deterministic: `<ownerId>/<entryId>/<attachmentId>.jpg` and `<ownerId>/<entryId>/<attachmentId>.thumb.jpg`.

Metadata shape (`EntryAttachment` in `src/types/index.ts`):

`{ id, path, thumbPath, name, mimeType, size, width, height, createdAt }`

Client rules (website and Android implement the same contract):

- Max 4 photos per entry, ~10 MB source limit per photo. Photos are compressed client-side to ~1600 px long edge, JPEG quality ~0.80–0.82, EXIF/GPS stripped, and a 480 px thumbnail is generated.
- Image bytes are never stored in localStorage or embedded in `entries.json`; local state keeps only `EntryAttachment` metadata. Composer previews use temporary `blob:` URLs revoked on save/cancel/removal.
- Photos require a signed-in account on both clients. Guest mode stays text-only (inline hint/sign-in shortcut); guest import of a photo-bearing backup aborts with a sign-in message and imports nothing.
- Upload happens at save time (composer save, entry modal “Save changes”, backup import). A failed upload leaves the draft intact, shows the error, and removes any partially uploaded objects. If an entry disappears while an edit upload is finishing, the newly uploaded objects are cleaned up.
- `upsertEntry` tries to write `attachments`; if the column is missing (`42703` / `PGRST204`) it retries once without `attachments` so text entries keep syncing on an un-migrated database.
- Viewing/downloading photos uses short-lived signed URLs (1 hour TTL), requested in batches through `createSignedUrls` and cached in memory only; the cache is cleared on scope switch/account change and refreshed on expiry or image error. URLs are requested only when signed in and `activeScope === user.id`.
- Sealed time capsule entries never request signed URLs and never render photos: `EntryCard` returns early for locked capsules, the gallery is hidden while `capsuleLocked`, and existing-photo tiles in edit mode are hidden while sealed (newly added pending photos still preview).
- Deleting an entry removes its storage folder **only after** the remote row delete succeeds. Detaching a photo in an edit queues its paths in `pendingMediaDeletes` and removes them only after a full sync confirms every entry push/tombstone succeeded and the server holds the updated entry version (step 5b of `syncUser`).
- `cacheControl: '31536000'` is intentional (paths are unique per attachment id). Supabase/Cloudflare caches authenticated storage downloads/sign responses per user session, so deletion checks must use `list`/`info`/`sign` and refusal for another account rather than A’s own direct re-download.

Cross-account import re-keying (implemented in both clients' `src/lib/backup.ts`):

- `journal_entries.id` is a global primary key and RLS only lets an account update its own rows, so an entry from another account can never keep its original id on import.
- Backups include each entry’s `userId` (the exporting owner). When importing as account X: entries whose `userId === X` keep their original UUID id (same-account restore/merge, dedupes cleanly). Every other entry gets a fresh deterministic UUID: `SHA-256('remember-me:import:<importerKey>:<sourceEntryId>')`, first 16 bytes, formatted as UUID v4 (`importerKey` = owner id, or `'guest'` when signed out; falls back to `randomUUID()` only if SubtleCrypto is unavailable).
- The resolved target id is used before dedupe against `existingIds`, for upload paths, `uploadedByEntry`, local entries and tombstones. Attachment ids stay unchanged. Re-importing the same ZIP therefore dedupes with no uploads, and two importers of the same backup never collide on each other’s rows.
- A legacy JSON backup without `userId` is treated as foreign (re-keyed). JSON-only imports drop photo metadata with a notice (`droppedPhotos`); they never leave dangling attachment references on cloud entries.

Backup / export / import behavior (Settings → Data card):

- Backup (`.zip`, `fflate`): `entries.json` (`{ version: 2, exportedAt, entries }` with full entry objects including `userId` and `attachments`) plus `media/<attachmentId>.jpg` (main photo bytes, stored uncompressed `level: 0`). Download errors produce no storage-remove or upload side effects.
- Import accepts legacy `.json` and `.zip`. Photo-bearing imports are atomic: photos are re-uploaded under the importer’s account (480 px thumbnail regenerated), and on any failure/missing media/account change everything uploaded in that attempt is cleaned up and nothing is added.
- Markdown export embeds thumbnails as data URIs (fetched via signed URLs only while signed in).
- PDF export embeds photos via 1-hour signed URLs in a synchronously opened print window, waits for images (`load`/`error`, 20 s fallback), then calls `print()`; on error the popup is closed and an error notice shown.
- ZIP backup deliberately includes sealed-capsule photos (same as the website) because the backup is the restore path; Markdown and PDF exports exclude sealed-capsule content and photos. Sealed capsules show no dead-end edit control on the detail screen.

### Cloudflare R2 photo storage (live in 2.4.0, 2026-12-23)

Architecture, files, and infrastructure:

- Website Worker source: `workers/media-gateway/src/index.ts`, `workers/media-gateway/wrangler.toml`, `workers/media-gateway/test/worker.test.ts` (13 Vitest tests). Client files (website): `src/lib/mediaGateway.ts`, `src/lib/mediaMigration.ts`, `src/lib/attachments.ts`, `src/lib/backup.ts`, `src/hooks/useSupabaseSync.ts`, `src/components/Settings.tsx`. Client files (Android): `src/lib/mediaGateway.ts`, `src/lib/mediaMigration.ts`, `src/lib/attachments.ts`, `src/lib/cloudSyncContext.tsx`, `src/app/(tabs)/you.tsx`.
- Cloudflare account `b1589ad06e96c6166bfcd4ab6fc7d20b`; Worker `remember-me-media` at `https://remember-me-media.rememberme-media-umo.workers.dev`; deployed Worker version `d82b1fd2-43a0-4d0b-b041-551fa353ce2f`; private R2 bucket `remember-me-journal-media` (binding `MEDIA`). The bucket has no public access; the Worker is the only gateway.
- Worker config: `SUPABASE_URL=https://adrfgcqwwmzcfyofcjfo.supabase.co` in `wrangler.toml`, secrets `SUPABASE_ANON_KEY` and `MEDIA_SIGNING_SECRET` (at least 32 characters) set with `wrangler secret put` (never committed). The Worker verifies each caller's Supabase access token with `GET <SUPABASE_URL>/auth/v1/user` using the anon key, and requires every requested path to start with `<callerUserId>/`; mixed own+foreign path batches are rejected entirely.
- Worker endpoints: `GET /health`; `PUT /v1/object?path=...` (immutable JPEG upload, 409 if exists); `POST /v1/sign` (batch HMAC signed media URLs `/v1/media?path=...&exp=...&sig=...`); `POST /v1/delete`; `POST /v1/exists`; `POST /v1/list`; `POST /v1/verify` (SHA-256 + byte-size check). `GET /v1/media` serves bytes only with a valid, unexpired signature; unsigned/tampered requests are denied.
- Provider flags: website `VITE_MEDIA_PROVIDER=r2` + `VITE_MEDIA_WORKER_URL` (Vercel env set and site deployed); Android `EXPO_PUBLIC_MEDIA_PROVIDER=r2` + `EXPO_PUBLIC_MEDIA_WORKER_URL` (set in `C:\rm\.env`; changing these requires a rebuild). When the provider is unset or not `r2`, both clients keep using Supabase Storage exactly as before. `.env.example` documents the flags; values are not secrets but are deployment-specific.
- Uploads when R2 is enabled go to R2 through the Worker; deletions remove the R2 primary copy and any legacy Supabase copy, always only after confirmed row changes (same `pendingMediaDeletes`/row-delete rule as before). Reads are dual-read: signed URLs request R2 first and fall back to Supabase for missing/legacy/failed paths; byte downloads try R2 first and fall back to the Supabase copy on failure. Folder cleanup lists both the R2 and Supabase owner folders and removes both.
- Copy-first migration (`mediaMigration.ts` in both clients): after each successful sync (and after an entry push for the app), the signed-in owner's live entries' attachment paths (including sealed capsules, owner-only) are checked in R2; missing objects are downloaded from Supabase Storage, uploaded to R2, and verified by SHA-256 and byte size. It is resumable, idempotent, uses a small concurrency pool, skips unchanged already-verified sets, shares one run per account+path set, and stops when the account scope changes. **It never deletes Supabase originals.** You (app) and Settings → Data (website) show a “Photo storage: …” status line (ready / checking / backing up n/m / all n files verified / paused retrying / error).
- Rollback: the legacy Supabase bucket and originals remain intact, and unsetting the provider flag returns both clients to Supabase Storage for existing photos. New photos uploaded while R2 was live exist only in R2, so keep the Worker and bucket deployed (or re-enable R2 for reads) while any R2-only photos exist. Do not delete Supabase originals or the R2 bucket without a fresh backup and explicit owner approval.
- Sealed capsules: migration/backups may copy their photo bytes under the owner's own prefix, but UI, Markdown and PDF exports still never sign or render sealed-capsule photos; ZIP backup deliberately includes them (restore path).
- Verification (disposable A/B only): website R2/migration/guest/isolation E2E passed before the Android rollout; Android preview.1 (`2.4.0-preview.1`/20) verified R2 upload, dual-read, migration, guest text-only/abort, sealed export hiding, and cross-account isolation. Preview.2 (`2.4.0-preview.2`/21) verified R2-rendered photos in the entry gallery/lightbox and UI cleanup on delete. The final post-cleanup probe passed 29/29: A/B own-prefix listings, B can upload/list/sign/read/delete its own probe object, A is denied listing/signing/uploading/deleting/exists/verify on B paths, mixed path batches denied, unsigned/tampered/foreign signed URLs denied, unauthenticated listing denied, Supabase RLS/storage denials, and both R2 prefixes empty after cleanup. The temporary probe object was deleted and both prefixes ended at 0 keys.
- Baseline after cleanup: A = 6 entries / 5 collections / 0 Supabase objects / 0 R2 keys; B = 10 entries / 3 collections / 0 Supabase objects / 0 R2 keys. A before/after snapshot diff is empty; B's only pre-existing change was the unrelated `STICKER_SYNC_B_CAPSULE` delivered flag. **Real-account migration of Ammu's existing photos to R2 and deleting any Supabase originals have NOT been done and require separate explicit owner approval.**
- Worker operations: `cd workers/media-gateway`, `npm ci`, `npm run typecheck`, `npm test`, then deploy with Wrangler using the Cloudflare account (credentials are local/secret and never committed); update secrets with `wrangler secret put SUPABASE_ANON_KEY` / `wrangler secret put MEDIA_SIGNING_SECRET`. Verify `GET /health` after deploys.

### RLS, triggers, and realtime

- RLS is enabled on `journal_entries`, `user_profiles`, and `collections`.
- Policies allow a user to access only rows where `auth.uid()` matches the owner column.
- A trigger `on_auth_user_created` creates a `user_profiles` row when a new auth user is created.
- Supabase Realtime should remain enabled for `journal_entries`; the app also subscribes to `collections` and `user_profiles`, so keep all three published if live cross-device updates are expected. Without the publication/replication setup, sync still works on launch/write and through the app's 60-second safety sync, but live pushes stop.
- Indexes include user IDs and entry creation time. Do not remove them.
- On 2026-12-22 a 24-check cross-account probe against the live backend passed 24/24 with disposable accounts A/B: one account cannot select, delete, or upsert over the other account's entries or collections (even with forged `user_id`), and cannot download, delete, or list objects under the other account's storage prefix, while the owner's probe rows/objects stayed intact; probe rows/objects were removed afterwards.

### Schema recovery

The website repository contains the schema and historical migrations:

- `C:\Users\umerq\Desktop\RM Active\remember-me-glass\src\lib\supabase.ts` — `SCHEMA_SQL` (base tables, RLS, trigger, indexes)
- `SUPABASE_MIGRATION.sql` — subject/favorite/collection/reminder additions
- `SUPABASE_MIGRATION_2.sql` — preference columns and `collections`
- `supabase-attachments-migration.sql` — picture attachments: `journal_entries.attachments`, private `journal-media` bucket, owner-folder Storage policies (additive and idempotent; already applied to the live project on 2026-12-21)

The migrations are historical and not all idempotent (for example, policy creation can fail if rerun). For an existing live project, inspect the Supabase dashboard or take a database dump instead of blindly rerunning SQL. For a fresh disaster-recovery project, run the base schema first, then the migration files in order, and adjust duplicate `CREATE POLICY` statements if the base schema already created them.

### Website reminder edge function — incomplete

The site repository contains `supabase/functions/send-reminders/index.ts` and a pg_cron example. It queries profiles by UTC hour and then calls a `send-email` function. That `send-email` function is **not present in the repository**. The website's reliable reminder is the browser fallback in `useNotifications` (fires while the site is open near the chosen time). The app's reminders are local Android notifications and do not depend on this edge function.

Do not promise working reminder emails until the missing function, secrets, deployment, and cron are completed and tested.

---

## 5. Website

### Stack

- React 18 + TypeScript
- Vite 5
- Zustand with `persist` (localStorage)
- Supabase JS
- Tailwind utilities plus custom CSS variables; main visual system in `src/styles/glass.css`
- `vite-plugin-pwa` for installability/offline caching
- `fflate@0.8.2` for ZIP backup/restore
- Photo storage: Cloudflare R2 private bucket `remember-me-journal-media` via the media-gateway Worker (dual-read fallback to legacy private Supabase Storage bucket `journal-media`; signed URLs only)
- Framer Motion, lucide icons, `react-hot-toast`
- Optional AI module with local fallback; the local env has no Anthropic key, and active Claude AI must not be assumed unless Vercel is explicitly configured and tested

### Main screens

| Tab | Purpose |
|---|---|
| Write | Photo announcement note, letter banner, “On this day”, mood petals, title/body, tags, word goal, notebooks, time capsule, up to 4 photos (signed-in), save |
| Garden | Mood month calendar, year-in-pixels, word cloud, streak, stickers |
| Entries | Search, favorites, notebooks, date filters, entry modal (photo gallery + lightbox), edit/delete |
| You | Account/cloud sign-in, stats, weekly recap, stickers, notebooks, preferences, reminders, Data card (ZIP backup with photos, Markdown, PDF, ZIP/JSON import) |

### The personal letter

File: `C:\Users\umerq\Desktop\RM Active\remember-me-glass\src\components\LetterBanner.tsx`  
Styling: `src/styles/glass.css`  
Rendered at the top of the Write tab by `src/components/JournalEditor.tsx`.

Behavior:

- Rose-tinted liquid-glass card.
- Heading “For Ammu”, salutation, personal paragraphs, signature “Your Atlas, Umo, Moo.”
- Dismissible with `×`; hidden state is `localStorage['rm-letter-tucked-away'] = '1'`.
- When hidden, a small “A letter from Umo / Read again” chip brings it back.
- Includes a separate download panel with the MediaFire 2.4.0 link, opening in a new tab with `noopener noreferrer`.
- Light and dark themes, mobile width, close/reopen, and link target were tested.

**Do not change the letter copy, the signature, or the MediaFire URL without explicit permission.** The link was updated from 2.2.1 to the MediaFire copy of 2.4.0 on 2026-12-23 at the user's explicit request; it is separate from the GitHub updater and should be treated as fixed again unless explicitly asked.

### Photo announcement note

File: `src/components/PhotoAnnouncement.tsx`  
Styling: `src/styles/glass.css` (`.photo-note*`)  
Rendered at the top of the Write tab by `src/components/JournalEditor.tsx`, just above the personal letter.

- Permanent small glass note (for now, like the letter): “hey :) photos option is here. I couldnt delay it when you asked for it so, enjoy, and stay safe <3” (copy exactly, no added punctuation).
- Always rendered on the Write tab: not dismissible, no close button, and the old `rm-photos-note-tucked-away` localStorage flag is no longer read or written.
- Light/dark styling mirrors the rose-tinted glass of the letter.
- Made permanent on 2026-12-23 at the user's explicit request so it sits there; do not hide it or change its copy without explicit permission.

### Website cloud sync

Files:

- `src/hooks/useSupabaseSync.ts`
- `src/lib/supabase.ts`
- `src/store/useStore.ts`

Behavior:

- The site persists journal state locally and signs in through Supabase.
- On session start it fetches remote entries, pushes local-only entries, then merges.
- Remote rows win when their `updatedAt` is newer or equal. Timestamps are compared as instants (`Date.parse`), not raw strings, because PostgREST returns `updated_at` as `...625+00:00` while locally written entries use `...625Z`; raw string comparison treated the same instant as newer and made every full sync re-upload every locally-written entry.
- Entry writes are never sent with a revoked token: clicking Sign out calls `suspendSyncForSignOut()` first (registered in `src/lib/syncEvents.ts`), which stops the sync loop/timers, waits (up to 3 s) for any in-flight sync pass or direct push to settle, and then lets `supabase.auth.signOut()` revoke the session; if both network and local sign-out fail, `resumeSyncAfterFailedSignOut()` restarts sync.
- Failed direct pushes are remembered in a module-level `failedPushKeysRef` (cleared on success/sign-out/cleanup) and skipped by the push effect so a failing entry cannot retrigger the effect in a loop; full sync owns retries.
- Entries and collections are fetched in 500-row pages with stable ordering, dedupe, and a no-progress guard; any page failure aborts the fetch instead of inferring deletions from incomplete data.
- Realtime events are buffered during the first sync, then applied.
- A local deletion set (`rm-deleted-ids`) is retained for 90 days to avoid resurrecting deleted entries.
- Failed uploads are retried when the browser comes online.
- Signing out resets the local entry list in the UI; cloud rows remain, but unsynced local edits can be lost. Let the initial sync finish and export a backup before signing out if anything is pending.
- Collection syncing is simpler than entry syncing and has the `updated_at` limitation noted above.
- Photos are handled by the attachment subsystem described in section 4 (“Picture attachments” and “Cloudflare R2 photo storage”): metadata rides `journal_entries.attachments`, objects live in the private R2 bucket via the Worker gateway (Supabase Storage remains the dual-read fallback), the copy-first migration copies legacy Supabase photos to R2 without deleting originals, and pending media deletions are flushed only after the server confirms the updated entry version.

This website sync path is **not** the same implementation as the app's sync path. Do not assume invariants from the app's core sync code apply here. Do not test deletions or large merges on the real account.

### PWA and service worker

- `vite-plugin-pwa` registers a service worker with `autoUpdate`.
- The service worker precaches `index.html` and assets. A normal reload can show stale UI after a deploy.
- When verifying a live site change, use a hard reload, clear the service worker/site data, or drive the page with Playwright configured with `serviceWorkers: 'block'`.
- App Links take precedence over the service worker for verified `/auth/app` links, but always retest the full Google handoff after changing routing, hosting, assetlinks, or the service worker.

### Deployment

Known-good path:

```powershell
cd C:\Users\umerq\Desktop\RM Active\remember-me-glass
npm ci
npm run type-check
npm run build
vercel --prod --yes
```

Verify the live deployment rather than trusting the CLI output. The website is static; there is no server API of its own. Public files such as `/.well-known/assetlinks.json`, `/update.json`, `/site.webmanifest`, and the icons ship from `public/`. The website R2 provider configuration comes from Vercel environment variables `VITE_MEDIA_PROVIDER=r2` and `VITE_MEDIA_WORKER_URL` (already set); changing them requires a fresh build/deploy.

---

## 6. Android app

### Stack and runtime

- Expo SDK 58, React Native 0.88.2, React 19.3
- Expo Router file-based navigation
- `expo-sqlite` synchronous API with WAL and full synchronous durability
- `@supabase/supabase-js`
- `expo-notifications`, `expo-audio`, `expo-file-system`, `expo-intent-launcher`, `expo-sharing`, `expo-print`
- `expo-image-picker`, `expo-image-manipulator` (photo attachments), `fflate` (ZIP backups)
- Local fonts: Manrope and Fraunces
- No EAS build config is present; releases are built locally with Gradle

### Routes and features

| Route | Role |
|---|---|
| `src/app/(tabs)/index.tsx` | Write: mood, title, body, photos (signed-in), auto-tags, word goal, notebook, time capsule, draft autosave |
| `src/app/(tabs)/entries.tsx` | Entries: search, favorites, notebooks, date range, entry list |
| `src/app/(tabs)/garden.tsx` | Garden: month mood grid, year pixels, word cloud, stickers, streak |
| `src/app/(tabs)/you.tsx` | You: cloud account, stats, stickers, notebooks, preferences, notifications, exports, updates |
| `src/app/entry/[id].tsx` | Entry detail: read/edit, photo gallery/lightbox and edit tiles, favorite, delete, capsule state, Markdown-ish display |
| `src/app/auth/app.tsx` | App Link route; re-exports `../auth-callback` |
| `src/app/auth-callback.tsx` | Friendly “Finishing sign-in” screen |

### Hardware Back-button behavior and fix (live in 2.4.0)

- **Root cause of the 2.4.0 bug:** React Native 0.88's `ReactActivity` registers its predictive-back callback (`mBackPressedCallback`) only when `Build.VERSION.SDK_INT >= 36` and the app targets SDK 36. With `android:enableOnBackInvokedCallback="true"` (the Expo/Android default), pressing Back on Android 15 (API 35, the test emulator) finished the activity directly without dispatching `hardwareBackPress` to JS, so Back from an entry or an inner screen jumped to the launcher/home instead of returning to the previous screen.
- **Fix (must be preserved):**
  - `expo.android.predictiveBackGestureEnabled: false` in both `C:\Users\umerq\Desktop\RM Active\remember-me-app\app.json` and `C:\rm\app.json`; the Expo config plugin maps this to `android:enableOnBackInvokedCallback="false"` when prebuilding.
  - `android:enableOnBackInvokedCallback="false"` explicitly present on `<application>` in `C:\rm\android\app\src\main\AndroidManifest.xml` (the native build mirror; verify it remains `false` after any prebuild).
  - `<Tabs backBehavior="fullHistory">` in `src/app/(tabs)/_layout.tsx` so Android Back walks the complete tab history instead of jumping straight to the first tab/home.
  - In `src/app/entry/[id].tsx`, a `BackHandler` while `editing` cancels the edit first: returns to the entry view, restores subject/content/mood/attachments and clears pending edit photos (revoking previews), and stays on the entry (returns `true`; ignored as a no-op while `savingEdit`).
  - RN `Modal` sheets and the photo lightbox close via `onRequestClose`; the delete confirmation `Alert.alert` is non-cancelable by default, so hardware Back is ignored while it is open (KEEP dismisses and stays on the entry).
  - While editing, the body input has `autoFocus`, so the IME is logically shown; the first Android Back hides the keyboard (standard behavior), the next cancels edit/stays on the entry, and the next returns to the previous screen. If the IME is already hidden, Back cancels edit directly.
- **Verified on preview.2 and final 2.4.0 (Android 15 emulator, disposable accounts only):** entry detail → Back → Entries; Write → Garden → Entries → Back → Garden → Back → Write → Back exits to the launcher; You → Back → Write; Garden → Back → Write; You → Garden → Back → You → Back → Write → Back → exits; edit mode Back (after IME hidden) cancels edit and stays on the entry, next Back → Entries; header `Go back` → Entries; delete alert ignores Back, KEEP dismisses and next Back → Entries; Write time-capsule sheet, Entries date-range sheet and You daily-reminder sheet close on Back and stay on the tab; photo lightbox closes on Back and stays on entry detail, second Back → Entries.

### Local data model

- One SQLite database per journal scope, opened by `src/lib/db.ts` and created by `src/lib/session.tsx`: signed out uses the legacy device-only `rm_local.db`; each signed-in Supabase account uses its own `rm_user_<supabase-user-id>.db`. Entries, notebooks, settings, stickers, drafts, revisions, outbox and sync maps therefore stay in separate files.
- Core tables: `entries`, `collections`, `settings`, `stickers`, `drafts`, `revisions_local`, `outbox`, `sync_state`, `capsule_notifications`.
- Entries store epoch-millisecond timestamps locally and a local `entry_date` (`YYYY-MM-DD`) plus `tz_offset_min`.
- Drafts autosave to SQLite while typing.
- Edits preserve the previous text in `revisions_local`.
- Deletes are soft locally (`deleted_at`); the cloud row is hard-deleted when appropriate.
- Stickers are append-only.
- `allowBackup` is `false`, so Android cloud backup will not restore this database. Uninstalling loses local data unless a ZIP backup exists; an in-place APK update preserves it.

### Per-account isolation

`CloudAuthProvider` (`src/lib/account.tsx`) owns session restore, email/Google sign-in, sign-up and sign-out. `JournalProvider` waits for session restore, derives the scope key from the authenticated user id (`local` or `user_<uuid>`), and keys `JournalSession` by that scope. Changing account therefore remounts the whole journal tree: screens, drafts, timers, realtime channels and sync tasks from the previous scope are destroyed and their repository is closed.

`CloudSyncProvider` is mounted inside that keyed journal session. It captures the mounted account and repository, and checks `isActiveFor(userId, repo)` at async boundaries so a finishing request for account A cannot write into account B. Auth mutations are serialized and epoch-guarded. Cloud fetches/upserts are tied to the signed-in owner, and deletes are scoped by both `id` and `user_id` (`src/lib/cloudSync.ts`).

Upgrade behaviour is deliberately non-migrating: an existing mixed `rm_local.db` is preserved untouched as the device-only journal and is **not** copied or uploaded into any account. A signed-in account starts from its own empty per-user database and pulls that account's Supabase rows. Signing out returns to the device-only journal; entries written there are not automatically added to an account later.

### App cloud sync — active implementation

Files:

- `src/lib/account.tsx` — Supabase session ownership, OAuth/email auth and serialized auth mutations
- `src/lib/cloudSyncContext.tsx` — sync orchestration and realtime for one mounted account scope
- `src/lib/cloudSync.ts` — mapping between local types and website table rows; owner-scoped fetches/upserts/deletes and collection-conflict probe
- `src/lib/importIds.ts` — deterministic SHA-256 import ids for entries and notebooks
- `src/lib/attachmentModel.ts`, `src/lib/attachments.ts`, `src/hooks/useAttachmentUrls.ts` — private photo model, upload/download/signed URLs
- `src/lib/supabase.ts` — Supabase client with SQLite-backed auth storage
- `src/lib/session.tsx` — per-scope local repository and local settings

Current behavior:

- The local SQLite journal is always the on-device source of truth.
- Sync starts after sign-in or restored session, and after app foreground.
- Writes are pushed ~1.1 seconds after the UI settles.
- A full sync runs on foreground and every 60 seconds while active, as a safety net.
- Realtime subscriptions to `journal_entries`, `collections`, and `user_profiles` trigger updates.
- The app keeps sync maps (`cloud.entries`, `cloud.collections`) of last-synced timestamps.
- Newer remote entries replace older local entries; newer local entries are pushed.
- Within an account scope, rows missing remotely are pushed; rows deleted remotely are removed locally only if they were previously synced under that same account and not edited since. The device-only scope never syncs.
- Profile name, word goal, and stickers are merged within the signed-in account. Website theme/reminder preferences are not fully mirrored.
- Stickers are an append-only union per account: full sync re-evaluates stickers from the merged local history, profile pushes fetch the latest remote profile and merge stickers before writing, realtime profile rows merge stickers, and notebook creation/entry edits/imports evaluate stickers immediately.
- Entry/notebook fetches are paged (500 rows, stable ordering, dedupe + no-progress guard); any page error aborts sync rather than risking delete inference from partial data. This matters only above ~1,000 rows.
- Sync maps merge instead of replace (`writeMapMerged` combines disk + in-memory maps and drops only confirmed-deleted ids); the entry map is persisted immediately after the entry phase, before notebook pushes. Deleted local entries that are absent on the server queue their detached attachment paths only for the owner.
- Notebook ids are global primary keys, so `collections` rows from another account can never keep their original id on import. `src/lib/importIds.ts` derives deterministic ids for both entries and notebooks: `remember-me:import:<importer>:<sourceEntryId>` and `remember-me:import:notebook:<importer>:<sourceNotebookId>` (first 16 bytes of SHA-256 as UUID v4, `expo-crypto`); prefixes match the earlier backup implementation so ids stay stable. Collections export `userId` in backups.
- Notebook conflict self-heal: `upsertCloudCollection` treats `23505`/`42501`/duplicate-key/RLS failures as `CloudCollectionConflictError`. `resolveCollectionConflict` probes the cloud row by id + owner; if the signed-in user already owns a readable row it adopts it, otherwise it derives a scoped id and re-keys locally via `LocalRepository.rekeyCollection(oldId, newId)` (local-only: updates the collection id, re-points its entries, bumps `updated_at`/`rev`/`last_write_id`, merges into an existing target, and **never deletes cloud rows**). This runs in both `runFullSync` and `pushLocalChanges`; re-keyed entries are re-pushed (`notebooksRekeyed` → `notifyWrite`).
- Sign-out clears the Supabase session and switches to the separate device-only journal; it does not delete or upload the previous account's local database.

**Picture attachments (live in 2.3.0, 2026-12-22):** The app follows the same backend contract as the website (section 4): `attachments` metadata on `journal_entries`, private `journal-media` bucket, signed URLs only, `<userId>/<entryId>/<attachmentId>[.thumb].jpg` paths, 4-photo limit, ~1600 px JPEG + 480 px thumbnail with EXIF/GPS stripped by re-encode, sealed-capsule hiding, deferred cleanup only after confirmed row updates/deletes, ZIP backup/restore with cross-account deterministic re-keying, and legacy JSON imports dropping photo metadata with a notice.

- Local storage: SQLite `entries.attachments_json TEXT NOT NULL DEFAULT '[]'` (metadata only, never image bytes); additive idempotent migration in `LocalRepository.init()`; `SCHEMA_VERSION = 2`. Old installs read/write text entries untouched.
- Photo pipeline (`src/lib/attachments.ts`): `expo-image-picker` (images only, multi-select capped at remaining room, `cameraPermission`/`microphonePermission: false` in `app.json` so no CAMERA/RECORD_AUDIO is declared) → `expo-image-manipulator` resize + JPEG re-encode to cache temp files → Supabase Storage upload at save time with rollback of partial objects. Downloads fall back from `bucket.download()` Blob bytes to signed-URL + `File.downloadFileAsync` if needed.
- Sync cleanup (`src/lib/cloudSync.ts` + `cloudSyncContext.tsx`): detached paths wait in the per-account `cloud.pendingMediaDeletes` sync-state queue and are flushed only after the confirmed entry versions are persisted; `deleteEntryAttachmentFolder` runs only after a confirmed remote row delete (full sync, push, and realtime branches). The signed-URL cache is cleared on provider unmount/mount and on sign-out (which also bumps the upload epoch so an in-flight upload from the old scope aborts and rolls back instead of landing in the next scope).
- UI: Write composer pending-photo tiles, entry view gallery + lightbox, edit-mode existing/new photo tiles (existing tiles hidden while sealed), entry-card thumbnail strip (never for locked capsules). Photos require sign-in; guest mode stays text-only.
- Backup (`src/lib/backup.ts`): ZIP v2 export (`entries.json` + `media/<id>.jpg`, `fflate` level 0; includes sealed-capsule photos because ZIP is the restore path), Markdown thumbnails and PDF photos as embedded data URIs (sealed capsules excluded), atomic import matching the website (same-account ids kept, foreign entry ids SHA-256 re-keyed via `expo-crypto`, foreign notebook ids re-keyed deterministically too, photos re-uploaded under the importer, full rollback on failure/account change).
- Sealed capsules: the detail screen hides the “Edit entry” button while locked (`!editing && !locked`) in addition to hiding photos, so there is no dead-end edit path.
- Release: `2.3.0`/versionCode `19` (bumped from the `2.2.5`/`18` preview). Release APK SHA-256 `0da78303a9c9f5bfa7b7a424090c87daa304161dd15081d01cefb31c974b1127`, size `96,574,786` bytes. Future changes still follow preview → user testing → explicit approval → release; never touch `update.json` or MediaFire for a preview.

**Cloudflare R2 photo storage (live in 2.4.0, 2026-12-23):** The app mirrors the website R2 rollout: `src/lib/mediaGateway.ts` (Worker client, token/owner fence, upload/sign/delete/exists/list/verify plus 409 handling), `src/lib/mediaMigration.ts` (background copy-first migration invoked after full sync and after entry pushes, SHA-256/size verification, never deletes Supabase originals), `src/lib/attachments.ts` (R2 primary upload, dual-read signed URLs/download fallback to Supabase, combined R2+legacy folder cleanup), and `src/app/(tabs)/you.tsx` (“Photo storage: …” status line under Cloud sync). Release: `2.4.0`/versionCode `22` (previews `2.4.0-preview.1`/`20` and `2.4.0-preview.2`/`21`). Final APK SHA-256 `a4237979b60de73f303d0d210fea092a0305b28a9d010d142662c62e5c4cc5ba`, size `96,607,774` bytes. Preview.2 and final include the hardware Back-button fix above. See section 4 “Cloudflare R2 photo storage” for architecture, env, migration, rollback, and verification details.

**Legacy code warning:** `src/core/sync/engine.ts` and `src/core/sync/api.ts` are an older outbox/cursor sync design. They are not imported by the current app. Do not assume the “INV” comments in that engine describe the active sync behavior. The active behavior is in `cloudSyncContext.tsx` and `cloudSync.ts`. If you ever migrate back to the engine, test exhaustively first.

### App features to preserve

- Liquid-glass cards and inputs, warm floral palette, light/dark modes.
- Flower/app mark and splash/adaptive icon.
- Six moods and petal selector.
- Notebooks and favorites.
- Time capsules: hidden until unlock date; local notification; unlock banner; tap notification opens the entry.
- Daily local reminder with custom time and test notification.
- Kawaii SFX through `expo-audio`, respecting the sound setting.
- Weekly recap, streak, stickers, word cloud, word goal.
- Export ZIP backup (entries + photos), Markdown and PDF (photos embedded); import/merge ZIP or legacy JSON backups.
- Private entry photos (signed-in only): picker with on-device compression, thumbnails, gallery/lightbox, sealed-capsule hiding, deferred storage cleanup after confirmed sync.
- In-app updater with progress, SHA-256 verification, and installer settings fallback.
- Google and email sign-in against the shared Supabase account.

---

## 7. Google sign-in and Android App Links

### Why it is designed this way

The first version opened Chrome for Google sign-in, returned to the website, and left the app signed out. The fix is to use an HTTPS callback that Android App Links route directly back into the app.

### Contract

- App package: `com.umo.rememberme`
- Custom scheme: `rememberme` (not used for the Google callback)
- HTTPS host: `remember-me-journal.vercel.app`
- Exact callback path: `/auth/app`
- App route: `src/app/auth/app.tsx` (re-export of `auth-callback.tsx`)
- Signing certificate SHA-256: `FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C`
- Asset Links file: `public/.well-known/assetlinks.json`
- Supabase redirect: `https://remember-me-journal.vercel.app/auth/app`
- OAuth result is read from both query and hash; Supabase returns `access_token` and `refresh_token` in the fragment in the current implicit flow.
- The app calls `supabase.auth.setSession()` and then begins sync.

### App Link verification

On a connected device:

```powershell
adb shell pm get-app-links com.umo.rememberme
```

The domain should show as verified. If it does not:

1. Confirm `https://remember-me-journal.vercel.app/.well-known/assetlinks.json` is reachable, served as JSON, and contains the exact package and certificate fingerprint.
2. Confirm the installed APK is in fact signed by that certificate (`apksigner verify --print-certs`).
3. Confirm `app.json` has the `autoVerify` VIEW intent filter for host `remember-me-journal.vercel.app`, path `/auth/app`.
4. Reinstall the app after changing signing keys or intent filters; Android may cache verification results.
5. Do not change the package name, callback path, or certificate casually. Each one breaks the handoff.

### Common failure modes

| Symptom | Likely cause |
|---|---|
| Chrome opens the website and the app stays signed out | App Links not verified or certificate mismatch |
| Google returns an error about redirect URL | `/auth/app` missing from Supabase redirect allow-list |
| App opens but says Google returned no session | Callback changed from fragment to PKCE/query format, or token parsing broke |
| App Link works in one browser but not another | Verification/caching, or a browser opening a custom tab outside the App Link path |
| Website works but app Google sign-in doesn't | Different Supabase project/config, missing Google provider, or app using stale env |

The 2.2.1 release was tested end-to-end: Chrome chose a Google account, returned to the app through `/auth/app`, the app showed signed-in/synced state, and entries crossed between phone and website.

---

## 8. Notifications, reminders, and time capsules

### App

Files:

- `src/lib/notifications.ts`
- `src/app/(tabs)/you.tsx`
- `src/app/(tabs)/index.tsx`
- `src/app/entry/[id].tsx`

Details:

- Android channels: `daily-reminder-v2` and `capsule-alerts-v2`, both using `chime.wav`.
- Daily reminder uses a repeating daily trigger.
- Time capsule alerts use a one-off DATE trigger at the capsule time.
- Notification tap data includes `entryId`; the root layout routes to the entry.
- Exact alarms can be revoked by the system; the capsule still unlocks in-app even if the notification cannot be scheduled.
- Permissions declared in `app.json`: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM`, `REQUEST_INSTALL_PACKAGES`.
- The You screen exposes permission state, test notification, reminder time, and capsule alert toggle.

### Website

- `src/hooks/useNotifications.ts` can request browser permission, store a reminder time in `localStorage`, and fire a notification while the tab is open near that time.
- Optional VAPID/push support exists in the hook, but no push worker/backend is configured in the repository.
- The Supabase `send-reminders` edge function is incomplete (missing `send-email`). Do not describe email reminders as working.

### Capsule semantics

- Future `timeCapsuleDate` hides the entry in lists and the garden until the date.
- The app marks a capsule delivered when opened after its date and cancels its local alert.
- The server stores the date/delivered flag so both clients see the same capsule metadata.
- Do not change timezone semantics without testing across midnight. The app stores local entry date plus offset; the website stores ISO timestamps.

---

## 9. In-app updater and release manifest

### How the app checks

File: `src/lib/updateService.ts`

- Manifest: `https://remember-me-journal.vercel.app/update.json`
- Download URL: `https://github.com/umarduino/Remember_me_site/releases/latest/download/RememberMe.apk`
- Fetch is cache-busted with `?t=<timestamp>` plus `Cache-Control: no-cache`.
- The app compares `versionCode`; it only offers an update when the manifest code is **strictly greater** than the installed native build code.
- Version name is display metadata; versionCode is the update gate.
- The manifest parser accepts up to 8 notes, each truncated to 220 characters, and requires an HTTPS `apkUrl`.
- Download is streamed with progress. The app requires at least 1 MB, verifies SHA-256 when present, then launches the package installer via `expo-intent-launcher`.
- If installation from unknown sources is blocked, `UpdateSheet` offers a shortcut to the app's install-settings screen.

### Manifest shape

```json
{
  "version": "2.4.0",
  "versionCode": 22,
  "notes": [
    "Photos now use private Cloudflare R2 storage through a secure media gateway, with existing Supabase photos copied safely in the background (originals kept until you approve cleanup).",
    "Fixed Android Back button so it returns to the previous menu or tab instead of jumping to the home screen; while editing an entry, Back cancels the edit first.",
    "Photo viewing, uploads, edits, deletions, ZIP/Markdown/PDF exports and sealed time capsules keep working as before.",
    "Account isolation and photo privacy verified with test accounts; existing entries, notebooks and settings are preserved."
  ],
  "apkUrl": "https://github.com/umarduino/Remember_me_site/releases/latest/download/RememberMe.apk",
  "sha256": "a4237979b60de73f303d0d210fea092a0305b28a9d010d142662c62e5c4cc5ba",
  "sizeBytes": 96607774,
  "publishedAt": "2026-12-23T15:09:40Z"
}
```

The current live manifest is exactly this release. Keep `sha256` lowercase hex and exact. A mismatch intentionally blocks installation.

### Important updater rules

- Never publish a preview through `update.json`.
- Never reuse a versionCode after it has been published.
- The GitHub release must be a full, non-draft, non-prerelease release in **`umarduino/Remember_me_site`**, with an asset named exactly **`RememberMe.apk`**.
- The release must be the repository's “latest” release for the stable download URL to resolve.
- Once a release is live, do not replace its APK asset in place if clients may be downloading it. Ship a new higher version instead.
- The updater can only be tested fully after the manifest and asset are live. The 2.2.0 → 2.2.1, 2.2.3-preview.1 → 2.2.3 and 2.2.5-preview.1 → 2.2.5 paths were tested successfully; repeat that on a spare device/test account before announcing a future release. For `2.3.0` and `2.4.0`, the final app installed over the preview was verified against the live manifest and reports “You are on the latest version (2.3.0)” / “You are on the latest version (2.4.0)” respectively (the 2.4.0 check is evidenced by `emu-r2-preview2/final-toast-1.png`); a real download/install run was not possible from the already-final code (no higher live version exists), so the download/install path was last exercised on 2.2.5-preview.1 → 2.2.5.

---

## 10. Versioning and signing

### Version locations

| Location | What it controls | Must update? |
|---|---|---|
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\app.json` → `expo.version` | Expo/JS metadata and native prebuild version name | Yes |
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\app.json` → `expo.android.versionCode` | Expo/native prebuild version code | Yes |
| `C:\rm\android\app\build.gradle` → `versionName` / `versionCode` | **Actual APK identity used by the updater** | Yes, for every build |
| `C:\Users\umerq\Desktop\RM Active\remember-me-app\package.json` → `version` | JS package metadata | Recommended |
| `public/update.json` in the site repo | What installed apps see as available | Only after approval |
| GitHub release tag/asset | Download target | Only after approval |
| Letter download link | Fixed MediaFire 2.4.0 download for Ammu (updated 2026-12-23 by explicit request) | Do not change without permission |

The website's `package.json` says `1.0.0`; that is unrelated to the Android app version. Do not use it as the release version.

### Signing identity — critical

- The release build currently uses the debug signing config: `C:\rm\android\app\debug.keystore`.
- Certificate DN: `CN=Android Debug`
- SHA-256: `FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C`
- `public/.well-known/assetlinks.json` points at that exact certificate.
- This is not a production-grade Play Store key, but it is the **update identity** for every existing sideloaded install.

If this keystore is lost or regenerated:

- Existing users cannot install an update over the old app (signature mismatch).
- Android App Links verification breaks until the new fingerprint is published.
- The only recovery is uninstall/reinstall, which deletes the local SQLite journal unless it was exported, or a new package identity with a deliberate migration plan.

Before doing any native regeneration or `expo prebuild --clean`, back up the keystore and verify its fingerprint. Never commit the keystore or its passwords. If the project ever moves to a proper release key, plan a migration that preserves user data and updates assetlinks; do not rotate silently.

---

## 11. Android build environment (known-good)

Verified environment:

- Node `26.14.0`, npm `11.21.3` (newer is possible, but test)
- JDK 17 at `C:\Users\umerq\AppData\Local\android-tools\jdk\jdk-17.0.21.1+2`
- Android SDK at `C:\Users\umerq\AppData\Local\Android\Sdk`
- Build tools `36.0.0` and `37.0.0`
- Platform SDKs `android-36`, `android-37.0`
- Gradle wrapper `9.4.1`
- `JAVA_HOME` and `ANDROID_HOME` must be set in the build shell; Java is not on the global PATH by default.
- Universal release APK includes `armeabi-v7a`, `arm64-v8a`, `x86`, and `x86_64`; R8/minify is enabled.
- A forced release rebuild takes roughly 5 minutes for `createBundleReleaseJsAndAssets --rerun-tasks` plus about 12 minutes for `assembleRelease` (~18 minutes total); the 2.3.0 build used build-tools `37.0.0` for verification.

### Prepare the source mirror

Run from PowerShell. This copies app source and assets without touching the generated native project:

```powershell
$app    = 'C:\Users\umerq\Desktop\RM Active\remember-me-app'
$mirror = 'C:\rm'

robocopy "$app\src"    "$mirror\src"    /MIR /NFL /NDL /NJH /NJS /NP
robocopy "$app\assets" "$mirror\assets" /MIR /NFL /NDL /NJH /NJS /NP
Copy-Item "$app\app.json" "$mirror\app.json" -Force
Copy-Item "$app\package.json" "$app\package-lock.json" "$app\metro.config.js" $mirror -Force

# Only when package.json/package-lock.json changed:
Set-Location $mirror
npm ci
```

Robocopy exit code `1` means “files copied,” not failure. Check the files and the build, not the numeric exit code alone.

`C:\rm\.env` must contain the same `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` as the app repo's `.env`. These values are baked into the JS bundle; changing `.env` requires a rebuild, not just a restart.

### Set build environment

```powershell
$env:JAVA_HOME   = 'C:\Users\umerq\AppData\Local\android-tools\jdk\jdk-17.0.21.1+2'
$env:ANDROID_HOME = 'C:\Users\umerq\AppData\Local\Android\Sdk'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

Verify:

```powershell
java -version
adb version
```

### Build

```powershell
cd C:\rm\android

# Force the JS bundle to be rebuilt after source changes.
.\gradlew.bat :app:createBundleReleaseJsAndAssets --rerun-tasks --no-daemon

# Package the signed release APK.
.\gradlew.bat :app:assembleRelease --no-daemon
```

Output:

```text
C:\rm\android\app\build\outputs\apk\release\app-release.apk
```

Do not skip the forced bundle task after changing JS/TS. A stale APK can otherwise look successful while containing old code. If the native config changed, `assembleRelease` still packages the current native config, but re-check versionCode/versionName.

**Build wrapper (known-good):** launching Gradle in the foreground from PowerShell sometimes appears to stall after the bundle task even while the Java process is still working. The reliable pattern used for builds #228 and #230 is a small detached `cmd.exe` wrapper that sets `JAVA_HOME`/`ANDROID_HOME`, redirects output to a log, runs the forced bundle task, records `BUNDLE_EXIT`, then runs `assembleRelease` and records `GRADLE_EXIT` (for example `C:\rm\run-build-240.cmd` → `C:\rm\build-240.log`). Start it with `Start-Process cmd.exe '/c','C:\rm\run-build-...cmd' -WindowStyle Hidden` and wait for `GRADLE_EXIT=0` in the log before copying the APK.

### Verify the APK before delivering it

```powershell
$apk = 'C:\rm\android\app\build\outputs\apk\release\app-release.apk'
$out = 'C:\Users\umerq\Desktop\RM Active\apks version control\RememberMe-2.2.2-preview.1.apk' # example

Copy-Item $apk $out -Force
Get-Item $out | Select-Object FullName, Length, LastWriteTime
(Get-FileHash $out -Algorithm SHA256).Hash.ToLower()

$aapt = 'C:\Users\umerq\AppData\Local\Android\Sdk\build-tools\36.0.0\aapt.exe'
& $aapt dump badging $out | Select-String "package:|sdkVersion|targetSdkVersion"

$apksigner = 'C:\Users\umerq\AppData\Local\Android\Sdk\build-tools\36.0.0\apksigner.bat'
& $apksigner verify --print-certs $out
```

Confirm:

- package `com.umo.rememberme`
- expected `versionName` and `versionCode`
- certificate SHA-256 matches the release identity above
- file size is plausible (universal build is around 88–93 MB)
- SHA-256 recorded for the delivery message and, after approval, for `update.json`

### Native regeneration warning

If a new native dependency or config plugin requires regeneration, use Expo prebuild deliberately. Before doing so, back up `C:\rm\android\app\debug.keystore` and verify the fingerprint afterward. `expo prebuild --clean` can delete the existing `android/` folder and generate a new debug keystore, which would break upgrades and App Links.

The repository's generated `android/` folder must not be used as the release build without first proving its versionCode, versionName, manifest intent filter, and keystore are current.

---

## 12. Release runbook (only after explicit approval)

### A. Freeze the approved build

1. Confirm the user approved the exact preview artifact (version and SHA-256).
2. Ensure the working trees are clean or intentionally staged; do not mix unrelated user changes into the release.
3. Set the final version:
   - `app.json` → `expo.version` and `expo.android.versionCode`
   - `C:\rm\android\app\build.gradle` → `versionName` and `versionCode`
   - `package.json` version (recommended)
4. The final versionCode must be **greater than every preview versionCode** installed by the tester and greater than the current live code. Example: live `8` → previews `9`/`10` → final `11`.
5. Rebuild the final APK using the preview process above. Re-verify package, version, certificate, size, and hash.

### B. Create the GitHub release

The release must live in the website repository because the updater's stable URL points there.

```powershell
# Stage a file with the exact required asset name.
$stage = 'C:\Users\umerq\AppData\Local\Temp\RememberMe-release'
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item 'C:\Users\umerq\Desktop\RM Active\apks version control\RememberMe-2.2.2.apk' "$stage\RememberMe.apk" -Force

# Authenticate gh once if needed.
gh auth status

gh release create v2.2.2 `
  "$stage\RememberMe.apk" `
  --repo umarduino/Remember_me_site `
  --title "v2.2.2" `
  --notes "Release notes for the user"
```

Do not upload an asset named `RememberMe-2.2.2.apk` if the manifest uses `releases/latest/download/RememberMe.apk`. The basename must be `RememberMe.apk`. Alternatively, upload via the GitHub UI and rename the asset there.

If `gh` is not authenticated, create the release and upload the asset through the GitHub REST API with the token Git’s credential helper already stores (`POST /repos/umarduino/Remember_me_site/releases`, then `POST https://uploads.github.com/repos/umarduino/Remember_me_site/releases/<id>/assets?name=RememberMe.apk`). The 2.3.0 release was published this way. Never print the token. If the asset upload hits a transient `uploads.github.com` DNS error, retry the upload (do not recreate the release) and verify the release shows the asset with the expected size and `sha256:` digest.

Confirm the release is not a draft and not a pre-release, and that it is the repository's latest release.

### C. Update the manifest

Edit `C:\Users\umerq\Desktop\RM Active\remember-me-glass\public\update.json`:

- `version`: final semantic version
- `versionCode`: final APK code
- `notes`: concise user-facing notes, up to 8
- `apkUrl`: keep the stable latest-release URL
- `sha256`: exact lowercase hash of the uploaded final APK
- `sizeBytes`: exact byte count
- `publishedAt`: current UTC ISO timestamp

Double-check that the hash matches the exact uploaded asset, not an earlier build.

### D. Commit, push, deploy

```powershell
cd C:\Users\umerq\Desktop\RM Active\remember-me-app
git status
git add .
git commit -m "Release 2.2.2"
git push origin main

cd C:\Users\umerq\Desktop\RM Active\remember-me-glass
git status
git add .
git commit -m "Publish 2.2.2 update manifest"
git push origin main

npm ci
npm run type-check
npm run build
vercel --prod --yes
```

If Vercel also auto-deploys on push, that is fine, but the explicit deploy is the known-good path. Do not announce before verifying the live site.

### E. Verify the live release end to end

1. Fetch the live manifest with cache busting and confirm version/versionCode/hash/size.
2. Download the release asset through the stable `latest/download` URL and hash it; it must match the manifest.
3. On a physical device with the previous live version installed, open the app and let it auto-check (or tap “Check” in You → App updates).
4. Confirm download progress, SHA check success, Android installer opens, and the update installs over the old app.
5. Open the updated app. Confirm entries, notebooks, login/session, sync, theme, notifications, and capsules still work.
6. Confirm both repositories are clean and pushed.
7. Send the user a short release confirmation with the version, what changed, and that the live updater is verified.

If anything fails after the manifest is live, do not silently reuse the version. Publish a higher versionCode fix and update the manifest again.

---

## 13. Preview workflow in detail

### Scope

Required for any change that alters the Android app artifact:

- TypeScript/JavaScript in `src/`
- app assets, icons, sounds, fonts
- `app.json`, permissions, App Links, native config
- native dependencies or Gradle configuration
- anything that changes the JS bundle or APK

Docs-only changes and website-only content changes do not need an APK preview, but website changes that affect authentication, `assetlinks.json`, `update.json`, or the app download path must be tested with the app before being treated as live.

### Version planning

Use a preview suffix and monotonically increasing integer codes:

| Stage | versionName | versionCode |
|---|---|---|
| Preview used for 2.2.3 | `2.2.3-preview.1` | `12` |
| Final for 2.2.3 | `2.2.3` | `13` |
| Preview for 2.2.4 isolation fix | `2.2.4-preview.1` | `14` |
| Preview for 2.2.4 sticker-sync fix | `2.2.4-preview.2` | `15` |
| Final for 2.2.4 | `2.2.4` | `16` |
| Preview for 2.2.5 pagination fix | `2.2.5-preview.1` | `17` |
| Preview for 2.3.0 photos + sync fixes | `2.2.5` (syncfix preview; same name/code as live 2.2.5) | `18` |
| Final for 2.3.0 (photos + sync fixes) | `2.3.0` | `19` |
| Preview for 2.4.0 R2 rollout | `2.4.0-preview.1` | `20` |
| Preview for 2.4.0 Back-button fix | `2.4.0-preview.2` | `21` |
| Final for 2.4.0 (R2 + Back fix, after explicit approval) | `2.4.0` | `22` |
| Current live | `2.4.0` | `22` |

The final must be higher than the highest preview the tester installed, otherwise the in-app updater cannot offer it and Android may refuse a downgrade.

### Deliverable message template

Include:

- What changed and what the user should test
- Preview versionName and versionCode
- Exact APK path/file name
- Size and SHA-256
- Whether it installs over the current app and preserves data
- Explicit note: “This is a preview; nothing has been published. Please test and tell me if you approve.”
- Any known limitations

Do not upload previews to GitHub Releases, MediaFire, or the website's download button. Deliver the file directly (USB, Drive, etc.) or through a private transfer method.

### Approval gate

Wait for explicit approval. If the user asks for changes:

1. Make the changes.
2. Increment the preview number and versionCode.
3. Build and deliver a new APK.
4. Restart the test/approval cycle.

Do not “helpfully” publish while waiting.

---

## 14. Testing checklist

### Website

- `npm ci`, `npm run type-check`, `npm run build`.
- Load the site light and dark at desktop and phone widths.
- Verify the letter: “For Ammu”, salutation, signature, MediaFire 2.4.0 href, new-tab target, tuck-away and “Read again”; verify the photos note is always shown (no close button) and stays after reload.
- Write/save/edit/delete an entry using the test account.
- Verify mood, tags, word goal, notebooks, time capsule, favorites, filters, search.
- Verify garden, word cloud, stickers, weekly recap.
- Sign in/out with email and Google; confirm cloud entries merge rather than duplicate.
- Confirm the site and app see each other's changes.
- Verify live changes with the service worker blocked or after a hard reload.
- Never use Ammu's real account for destructive tests.
- Pictures (disposable accounts only): compose with 2+ photos while signed in, 4-photo limit, ~10 MB reject, blob previews revoked on save/cancel, guest mode stays text-only with sign-in hint, reload persistence, card thumbnails + lightbox, sealed-capsule photos never signed/displayed, realtime second tab, edit remove/add with deferred cleanup, delete folder cleanup, PDF/Markdown/ZIP exports, ZIP import as another account (re-keyed ids, photos re-uploaded under importer, re-import dedupe with no uploads), JSON import drops photo metadata with notice, guest import of a photo backup aborts, and zero sync/RLS console errors including at sign-out.
- R2 photo storage (disposable accounts only): upload/view/edit/delete uses R2 through the Worker; dual-read falls back to legacy Supabase paths; copy-first migration copies Supabase originals to R2 with SHA-256/size verification and never deletes Supabase originals; the “Photo storage: …” status in Settings → Data reflects progress; sealed-capsule hiding still holds; signed URLs expire and tampered/unsigned requests are denied; guest mode stays text-only and guest photo import aborts; A/B snapshot diffs and R2 listings confirm isolation and zero leftovers.
- Sync regressions: a manual full sync of an unchanged journal uploads zero entries, and no entry POST is issued between a logout request and the next sign-in.
- Real-backend E2E and mock suites live in `C:\Users\umerq\AppData\Local\Temp\opencode\` (`att-cloud-e2e.mjs`, `att-core.mjs`, `att-backup.mjs`, `att-errors.mjs`, `att-mock-backend.mjs`, `att-test-lib.mjs`, `att-cleanup-leftovers.mjs`, plus the R2 helpers `rm_r2_*.mjs`, `rm_snapshot.mjs`, `rm_diff_snap.py`). They are disposable local test tooling, not part of either repository; A/B test accounts must be left at baseline (A 6 rows / 5 collections, B 10 rows / 3 collections, zero Supabase objects and zero R2 keys) after every run.

### Android app

- `npm ci`, `npm run typecheck`, `npm run lint`.
- Install the preview over the previous version; verify local entries/session survive.
- Cold start, warm start, foreground/background.
- Write/edit/delete/favorite an entry; create a notebook; set a time capsule.
- Verify sync status in You, both directions with the website, and after airplane mode/reconnect.
- Google sign-in and email sign-in with the dedicated test account; cancel the Google flow once and confirm graceful return.
- Daily reminder permission, custom time, test notification.
- Capsule alert scheduling and notification tap.
- SFX toggle, themes, dark mode, word goal, export JSON/Markdown/PDF, import JSON.
- Update check against a safe test manifest if available; otherwise test the final updater only after release as described above.
- Verify the app does not show stale UI after a source change (the forced bundle task exists for this reason).
- Pictures (disposable accounts only): signed-in attach 1–4 photos, 4-photo limit, EXIF/GPS stripped by re-encode, SQLite stores metadata only (`attachments_json`), thumbnails/gallery/lightbox, remove photo on edit + add another (deferred cleanup only after sync confirms), sealed capsule hides photos and the Edit button, guest mode text-only and guest import of photo backups aborts, entry delete removes only its own storage folder after row delete, ZIP/Markdown/PDF exports and ZIP re-import/legacy JSON import, and cross-account sync/delete/import never touches the other account (snapshot-diff both accounts before/after).
- Hardware Back button (Android 15/API 35 and targetSdk 36): entry detail → Back → Entries; cross-tab history (Write → Garden → Entries → Back → Garden → Back → Write → Back exits); edit cancel; sheet/lightbox close; delete alert ignores Back; no jump to the launcher/home from inner screens.
- R2 on Android (disposable accounts only): signed-in upload goes to R2 and renders in gallery/lightbox; legacy Supabase photo renders via dual-read fallback; migration copies legacy originals to R2 and reports verified status; delete entry removes R2 primary + legacy Supabase copies only after confirmed row delete; ≤10 MB/4-photo limits and sealed-capsule hiding unchanged; zero sync errors.
- Sync/notebook self-heal regression: signing in an account that previously imported foreign notebooks clears conflicts to “Synced just now” with no error/paused label, keeps entry counts, and changes nothing in the other test account.
- Leave disposable accounts A/B at baseline after tests (A = 6 entries / 5 collections, B = 10 entries / 3 collections, zero Supabase objects and zero R2 keys); take fresh evidence snapshots before/after cleanup, never overwrite old ones.

### App Links

- `adb shell pm get-app-links com.umo.rememberme` shows verified.
- The full Google flow returns to the app, not a signed-out website.
- Assetlinks URL serves the exact package/fingerprint.
- Repeat after any signing, package, callback, hosting, or router change.

### Release integrity

- APK package/version/certificate verified with `aapt`/`apksigner`.
- APK hash matches manifest and downloadable release asset.
- Release is latest and not draft/pre-release.
- Both repos pushed; live site and manifest verified.

---

## 15. Known pitfalls and stale artifacts

1. **`SETUP.md` is stale.** It references `remember-me-v2`, an old isolated Supabase project, an old JDK path, and a different setup flow. Use this document and current code. Do not follow it literally.
2. **The app repo's `android/` folder is stale.** It is ignored by Git and currently corresponds to v2.0.0/versionCode 5. Build from `C:\rm\android`.
3. **`C:\rm` is not tracked.** A change that exists only there is not saved in Git. Mirror source into it, build, then commit the source in the app repo.
4. **`src/core/sync/engine.ts` is unused legacy code.** The active sync is `cloudSyncContext.tsx` + `cloudSync.ts`. Do not rely on the old outbox invariants or “fix” the inactive engine without a migration plan.
5. **Per-account databases are a safety boundary.** Do not collapse the `local` / `user_<uuid>` scopes back into one shared DB or reuse sync maps across scopes. The legacy `rm_local.db` is device-only after the isolation fix; account data belongs only in that account's `rm_user_<uuid>.db` plus its Supabase rows.
6. **The website and app have different sync implementations.** The website uses localStorage plus a simpler merge; the app uses timestamp maps and realtime. Test both directions after changing either.
7. **Collections lack `updated_at` on the server.** Renames are not robustly synced. Creating/deleting works; do not add schema casually.
8. **Website reminder email is incomplete.** `send-reminders` references a missing `send-email` function. Browser notifications only fire while the site is open. App local notifications are the reliable path.
9. **No Anthropic key is present in the local site env.** The website's AI module is designed to fall back to local mood-aware nudges/tags. Do not assume Claude/pgvector are active; verify Vercel env and code before making claims.
10. **Service-worker caching can make a deploy look stale.** Hard reload or block the service worker while verifying.
11. **Update manifest caching can hide a release.** The app adds a cache-busting query and no-cache headers, but Vercel/CDN behavior should still be checked with a fresh fetch.
12. **The release asset name is part of the contract.** It must be exactly `RememberMe.apk` in the latest release in `umarduino/Remember_me_site`.
13. **VersionCode is the update gate.** A pretty version name does nothing if the code is not higher. Preview builds must not bump the live manifest, and finals must exceed all previews.
14. **Signing-key changes are breaking changes.** Existing users cannot update over a differently signed APK, and App Links fail. Preserve the keystore.
15. **App Links are brittle.** Keep package, host, path, certificate, Supabase redirect, and assetlinks in sync; retest the real handoff.
16. **Do not alter the live database blindly.** The SQL files are historical and not fully idempotent. Use the dashboard/dump and test on a staging project or test account.
17. **`allowBackup=false`.** Android will not restore the local SQLite database after uninstall. Exports are the safety net.
18. **A live release should never be replaced in place.** Ship a new higher version if a fix is needed.
19. **Use Expo SDK 58's versioned docs.** `AGENTS.md` explicitly warns that API memory is unreliable. Use `npx expo install` for compatible packages.
20. **The letter is personal content, not a marketing surface.** Do not rewrite it or update its fixed MediaFire link as part of a routine app release. The link was updated to the MediaFire copy of 2.4.0 on 2026-12-23 only because the user explicitly asked; treat it as fixed again unless explicitly requested. Likewise, do not hide or remove the photos note without explicit permission (made permanent on 2026-12-23).
21. **Photos are private, never public.** Bucket `journal-media` must stay private; only short-lived signed URLs may reach the UI/PDF/Markdown. Never put image bytes or data URLs in localStorage or `entries.json`. Sealed time-capsule photos must never be signed or rendered.
22. **Foreign entry ids cannot be kept on import.** `journal_entries.id` is a global primary key with owner-only RLS. Cross-account imports must re-key entries deterministically (`SHA-256('remember-me:import:<importerKey>:<sourceEntryId>')`, first 16 bytes as UUID v4) before dedupe/upload; same-account imports keep their ids. Keep Android import in parity.
23. **PostgREST timestamps end in `+00:00`, local ISO strings end in `Z`.** Never compare them with raw string operators; parse to instants (`compareUpdatedAt` in `useSupabaseSync.ts`). Otherwise every full sync re-uploads locally-written entries.
24. **Authenticated Storage GETs/sign responses are CDN-cached per user session.** After deleting/replacing an object, the uploader’s own direct download may still be served from cache; verify deletion with `list`/`info`/`sign` and refusal for another account instead. Keep unique paths per attachment id and `cacheControl: '31536000'`.
25. **Storage cleanup is deferred, never eager.** Deleting an entry queues its known paths and removes the folder only after the remote row delete succeeds; detaching a photo in an edit queues `pendingMediaDeletes` and removes objects only after a full sync confirms the row change. Never delete objects before the row change succeeds.
26. **Guest mode is text-only on the website.** Photo buttons require sign-in; importing a photo-bearing backup while signed out must abort without writing anything. JSON-only imports drop photo metadata with a notice.
27. **Sign-out revokes the token before `SIGNED_OUT` fires.** Pause background sync (`suspendSyncForSignOut`) before calling `supabase.auth.signOut()`, and resume if sign-out fails, so no entry write goes out with a revoked token.
28. **`RM FULL PACKAGE UP TO 15-12-26\RememberMe-PROJECT.md` is an old archive snapshot.** Do not edit or trust it; the three live copies are listed at the top of this document.
29. **`collections.id` is a global primary key, like entries.** Importing another account’s notebook must re-key it deterministically; on a conflict, probe/adopt only the signed-in owner’s row or re-key locally, and never delete or overwrite the other account’s cloud row. `LocalRepository.rekeyCollection` is local-only by design.
30. **Never overwrite a sync map with only the in-memory slice.** Merge disk + memory (`writeMapMerged`), drop only confirmed-deleted ids, and persist the entry map before notebook pushes.
31. **Storage cleanup is owner-filtered.** Pending media deletes and folder cleanup must only consider paths whose owner prefix equals the signed-in user id; `deleteCloudEntry`/`deleteCloudCollection` always scope by both `id` and `user_id`.
32. **`gh` is not authenticated, but Git’s credential helper has a working token.** The GitHub REST API can create releases and upload `RememberMe.apk` using that stored credential; never print the token or commit the helper. `uploads.github.com` can transiently fail DNS; retry the asset upload and verify the release asset digest/size and latest status.
33. **Foreground Gradle from PowerShell can look hung.** Use the detached `cmd.exe` wrapper pattern (section 11) and wait for `GRADLE_EXIT=0`; then verify the APK’s bundle is fresh (versionCode and embedded strings) before delivering.
34. **Markdown/PDF exports must not leak sealed capsules, but ZIP backups deliberately include them** so a restore keeps the capsule intact. Do not “fix” ZIP export to drop sealed photos.
35. **The archived 2.3.0 photo preview kept version `2.2.5`/code `18`, not a `-preview.N` suffix.** Archive such builds with a descriptive filename and never upload them to GitHub Releases or `update.json`; future previews should use a distinctive `-preview.N` name and a code above live where practical.

36. **R2 photo storage is private and gateway-only.** Never make `remember-me-journal-media` public or expose direct bucket URLs; all access goes through the `remember-me-media` Worker, which verifies the Supabase token and enforces the `<userId>/` prefix. Keep `MEDIA_SIGNING_SECRET` and `SUPABASE_ANON_KEY` only as Worker secrets; never put a Cloudflare API token, Worker secret, or service-role key in either repo or client.
37. **R2 reads are dual-read and migrations are copy-first.** R2-first with Supabase fallback is what keeps legacy photos visible; do not remove the Supabase fallback or delete Supabase originals until the owner explicitly approves cleanup after a verified full migration. The migration must verify SHA-256 and byte size before counting a copy and must never delete originals.
38. **Provider flags are build/deploy-time.** Website `VITE_MEDIA_PROVIDER`/`VITE_MEDIA_WORKER_URL` live in Vercel env (redeploy after changes); Android `EXPO_PUBLIC_MEDIA_PROVIDER`/`EXPO_PUBLIC_MEDIA_WORKER_URL` are baked into the JS bundle (`C:\rm\.env`; rebuild after changes). Leaving them unset falls back to Supabase Storage for existing photos; R2-only photos still need the Worker/bucket reachable.
39. **The predictive-back fix is load-bearing on Android 15.** Keep `predictiveBackGestureEnabled: false` in both app.json files, `android:enableOnBackInvokedCallback="false"` in `C:\rm\android\app\src\main\AndroidManifest.xml`, `backBehavior="fullHistory"`, and the edit-mode `BackHandler`. Re-enabling predictive back or regenerating the manifest without the flag brings back the “Back jumps to home” bug on API 35. Retest hardware Back after any native/prebuild change.
40. **R2 verification checks must leave both accounts at baseline.** Use only disposable A/B; if listing/sign/delete isolation probes need an object when a prefix is empty, create a temporary object under the disposable account's own prefix and delete it in a `finally` block; confirm 0 Supabase objects and 0 R2 keys afterwards, and never touch Ammu's real account.
41. **Preview builds for 2.4.0:** `RememberMe-2.4.0-preview.1.apk` (version `2.4.0-preview.1`/code `20`, SHA-256 `8191bc03094d2fdc5b83ca591cdc112aaf49d8f39010b9ca8c6548bf45fe74e3`) and `RememberMe-2.4.0-preview.2.apk` (version `2.4.0-preview.2`/code `21`, SHA-256 `bc7088e01b35b06a21b03255125fca932d3a16b730c386e193e5ef649d810339`) are archived in `apks version control`; final is `RememberMe-2.4.0.apk` (version `2.4.0`/code `22`). Never reuse codes `20`/`21`/`22` or upload previews anywhere public.

---

## 16. File map

### App repository

| Path | Responsibility |
|---|---|
| `app.json` | Package, version, App Links, permissions, plugins |
| `package.json` | Expo SDK/RN versions and scripts |
| `AGENTS.md` | Expo development rules |
| `src/app/` | Expo Router screens and layouts |
| `src/app/(tabs)/index.tsx` | Write screen |
| `src/app/(tabs)/entries.tsx` | Entries list |
| `src/app/(tabs)/garden.tsx` | Garden |
| `src/app/(tabs)/you.tsx` | Settings, account, notifications, exports, updates |
| `src/app/entry/[id].tsx` | Entry detail/editor |
| `src/app/auth/app.tsx` | App Link route for `/auth/app` |
| `src/app/auth-callback.tsx` | Sign-in return screen |
| `src/lib/account.tsx` | Supabase session/auth ownership |
| `src/lib/session.tsx` | Per-scope local SQLite repository/settings context |
| `src/lib/db.ts` | `expo-sqlite` adapter |
| `src/lib/cloudSyncContext.tsx` | Active Supabase sync/realtime for one account scope; map merge; conflict self-heal wiring |
| `src/lib/cloudSync.ts` | Local ↔ cloud row mapping; owner-scoped CRUD; collection-conflict probe |
| `src/lib/importIds.ts` | Deterministic SHA-256 import ids for foreign entries and notebooks |
| `src/lib/supabase.ts` | Supabase client/auth storage |
| `src/lib/updateService.ts` | Manifest fetch/compare |
| `src/lib/updateContext.tsx` | Download/hash/install flow |
| `src/lib/notifications.ts` | Local reminder/capsule notifications |
| `src/lib/backup.ts` | ZIP/Markdown/PDF export (photos embedded) and atomic ZIP/JSON import |
| `src/lib/attachmentModel.ts` | `EntryAttachment` normalization, owner/path helpers, limits (mirror of website) |
| `src/lib/attachments.ts` | Picker compression, R2/Supabase upload, dual-read signed-URL cache, combined folder cleanup |
| `src/lib/mediaGateway.ts` | Cloudflare Worker media client (token/owner fence, upload/sign/delete/exists/list/verify) |
| `src/lib/mediaMigration.ts` | Copy-first background migration of legacy Supabase photos to R2 (SHA-256/size verification, never deletes originals) |
| `src/hooks/useAttachmentUrls.ts` | Signed-URL hook tied to the active account scope |
| `src/lib/theme.ts` | Palette/themes |
| `src/lib/constants.ts` | Moods, stickers, labels |
| `src/core/schema.ts` | Local SQLite schema |
| `src/core/repository.ts` | Transactional local data operations (incl. local-only `rekeyCollection` self-heal) |
| `src/core/sync/engine.ts` | Legacy unused sync engine |

### Website repository

| Path | Responsibility |
|---|---|
| `src/App.tsx` | Shell, tabs, header, install tip |
| `src/components/JournalEditor.tsx` | Write tab; renders photo announcement note and letter |
| `src/components/LetterBanner.tsx` | Personal letter and MediaFire CTA |
| `src/components/PhotoAnnouncement.tsx` | Permanent note announcing the photos option (non-dismissible) |
| `src/components/Settings.tsx` | Account, preferences, Data card (backup/Markdown/PDF/import), sign-out |
| `src/components/Attachments.tsx` | Photo picker/gallery/lightbox, edit photo tiles, pending previews |
| `src/hooks/useSupabaseSync.ts` | Website cloud sync/realtime, timestamp comparison, sign-out pause, media-delete flush |
| `src/hooks/useAttachmentUrls.ts` | Signed-URL hook tied to the active account scope |
| `src/lib/supabase.ts` | Supabase client, row mappers, base schema, `upsertEntry` pre-migration fallback |
| `src/lib/attachments.ts` | Image compression, R2/Supabase upload, dual-read signed-URL cache, combined object/folder deletion |
| `src/lib/mediaGateway.ts` | Cloudflare Worker media client (owner-prefix fence, upload/sign/delete/exists/list/verify) |
| `src/lib/mediaMigration.ts` | Copy-first background migration of legacy Supabase photos to R2 (SHA-256/size verification, never deletes originals) |
| `src/lib/attachmentModel.ts` | `EntryAttachment` normalization, owner checks, path helpers, limits |
| `src/lib/backup.ts` | ZIP v2 backup/import, legacy JSON import, cross-account re-keying, Markdown/PDF export |
| `src/lib/syncEvents.ts` | Sync trigger + sign-out suspend/resume bridge |
| `src/store/useStore.ts` | Zustand journal state/actions, `pendingMediaDeletes` queue, scope switching |
| `src/styles/glass.css` | Liquid-glass visual system, letter styles, attachment styles |
| `src/types/index.ts` | `JournalEntry`, `EntryAttachment` types |
| `public/update.json` | Live in-app update manifest |
| `public/.well-known/assetlinks.json` | Android App Links certificate |
| `public/site.webmanifest` | PWA manifest |
| `vite.config.ts` | Vite + PWA configuration |
| `supabase/functions/send-reminders/index.ts` | Incomplete reminder edge function |
| `SUPABASE_MIGRATION.sql` | Historical schema migration |
| `SUPABASE_MIGRATION_2.sql` | Historical schema migration |
| `supabase-attachments-migration.sql` | Additive picture-attachments migration (applied to live project) |
| `workers/media-gateway/` | Cloudflare Worker `remember-me-media` (token verification, owner-prefix enforcement, signed URLs, R2 binding; Vitest tests) |

### Build mirror

| Path | Responsibility |
|---|---|
| `C:\rm\android\app\build.gradle` | Actual native version and signing config |
| `C:\rm\android\app\debug.keystore` | Current update/App Links signing identity |
| `C:\rm\android\app\src\main\AndroidManifest.xml` | Generated App Link intent filter and permissions |
| `C:\rm\android\app\build\outputs\apk\release\app-release.apk` | Last built release APK |
| `C:\rm\.env` | Supabase URL/anon key plus R2 provider/Worker URL for the build |
| `C:\rm\run-build-228.cmd`, `C:\rm\run-build-230.cmd`, `C:\rm\run-build-240-preview2.cmd`, `C:\rm\run-build-240.cmd` | Detached build wrappers (forced bundle + assemble) with logs `build-228-preview-apk.log`, `build-230-release.log`, `build-240-preview2.log`, `build-240.log` |

---

## 17. Quick start for the next session

1. Read this document fully, then read `AGENTS.md` before touching Expo code.
2. Check `git status` in both repositories. Do not overwrite uncommitted user work.
3. Confirm current live state:
   - `update.json` version/versionCode/hash (currently `2.4.0` / `22` / `a4237979…`)
   - latest GitHub release `v2.4.0`
   - live letter and MediaFire link (currently the MediaFire copy of 2.4.0) and the permanent photos note
   - App Links verification if auth is involved
4. Use a dedicated test account and test data only.
5. If changing the app, follow the preview → test → explicit approval → release workflow.
6. Never publish a preview.
7. After any release, verify the live APK hash, the manifest, the updater path, and both repositories' clean/pushed state.
8. Picture attachments and the R2 photo-storage rollout are live on both website and Android (`2.4.0`), and the notebook self-heal and hardware Back-button fix are live. Real-account migration of Ammu's existing Supabase photos to R2 and any deletion of Supabase originals still need separate explicit owner approval. Future app changes still require preview → user testing → explicit approval before any version bump, GitHub release, `update.json`, or MediaFire change.

Remember why this exists. The software is careful because the journal matters, and the letter and the person it was written for matter more than the release process.
