# Private history drafts

Time Machine cards are delivered by the existing GCC Publisher into the
existing private bucket `myspace-moda-drafts`, under the new prefix
`history/<story>/`. The Moda prefix `drafts/` and its reader are not touched.
No new Supabase project, bucket, auth system or Publisher was created.

Object layout:

- `history/<story>/<sha256>.jpg` — the original archive JPEG, byte-for-byte;
- `history/<story>/manifest.json` — written last, after the image was read back.

The manifest is a My Space history item extended with a private marker:

`mode=private_history`, `publication_allowed=false`,
`publication_status=unpublished`, the displayed history fields (`title`, `year`, `period`,
`description`, `then`, `now`, `category`, `source_url`, `photos`,
`event_date`), and the original binding (`original_sha256`,
`original_object`, `original_width`, `original_height`, `original_bytes`,
`evidence_sha256`, `card_sha256`). GCC determines permitted use. Attribution,
licence, rights information, and verification status are optional for private display.
The reader preserves supplied metadata, requires source links, and verifies the stored JPEG.

`event_date.precision` supports `year`, `day`, `decade` and `approx`.
`decade` values use the canonical `1950s` form; `approx` values use
`early 1950s`, `mid 1950s`, `late 1950s` or `circa 1953`. The display keeps the
source precision in `period` (`1950-е`, `начало 1950-х`, `около 1953`) and never
replaces a decade or approximate range with an invented exact year. Existing
`year`/`day` cards remain valid without conversion.

## Access

- Owner: the existing Supabase Auth owner session reads `history/` directly.
  The UI requests private history only when `mayReadPrivate()` is true
  (`pwaSession` present, not readonly). A public or anonymous session never
  imports the module and never calls Storage.
- Publisher: the existing technical account is limited to `select` and
  `insert` on the `history/` prefix. No `update`, no `delete`, no public
  bucket. The Publisher client always sends `x-upsert: false` and compares
  bytes before reporting success. The policies mirror Moda: exact JWT `sub`
  `3f304e3a-fd13-4de8-aefa-5993ee654f18`, regex
  `^history/[a-z0-9][a-z0-9-]{2,95}/([a-f0-9]{64}[.]jpg|manifest[.]json)$`,
  `storage.allow_any_operation` for read and
  `storage.allow_only_operation('object.upload')` for insert.
- Owner: policy `time_machine_owner_read` binds JWT `sub`
  `9983fe8e-9a69-4ed5-b8ec-f8e056c2f280`, the history path and read-only
  Storage operations. There is no `public`/`anon` role and no `UPDATE`/`DELETE`
  policy.
- Public catalog: `miniapp/style-time-machine.json` stays the only public
  source and is not written. Private rows are merged only in the owner
  session and are deduplicated by `id`.

`supabase/history/private-history.sql` contains the additive policies and is
identical to GCC
`supabase/migrations/20261204120000_scope_time_machine_publisher_to_history.sql`.
It is not executed by this branch and is not applied by the application.

## Session teardown

`index.html` keeps a private-session epoch. Logout and a successful new login
increment it, close the reader (aborting pending requests), release every Blob
URL, clear `privateHistoryPhotos`, `msEditorialCache.history` and
`msEditorialLoading.history`, and remove private cards from
`#historyItems`. Every await in `msLoadPrivateHistory` and
`loadMySpaceEditorial` rechecks the epoch; a late result from the previous
session is dropped before the photo is acquired and before rendering.
`tests/private-history-dom.cjs` covers logout during an in-flight load.

## Display

`miniapp/private-history.mjs` validates the manifest and downloads the
original only on demand. The original bytes are hashed again and the byte
count must match the manifest before a Blob URL is shown. `index.html` merges
the owner rows with the static catalog, marks them as
«Приватный черновик», and shows the original caption, credit, license and
museum source. The owner can open «Опубликовать в Telegram» from a private card
to check eligibility and review the exact post.

## Manual publication to Stambo.i

The existing `myspace-publish` function authorizes the owner before reading the
private manifest. The request names the story and includes the SHA-256 of the
manifest currently shown in My Space. On each preview and publish request, the
server verifies the raw Storage manifest, the archive and source links, photo
attribution, public rights, and the original JPEG path, size and SHA-256. A
private-use declaration or unverified rights blocks the action with an
explanation in the dialog.

After review of public usage rights and source attribution, the owner can
approve a specific stored version with `MYSPACE_HISTORY_PUBLICATION_APPROVALS`.
This Edge Function secret is a JSON object mapping story ID to the SHA-256 of
the exact stored manifest bytes from the verified delivery. An empty map
allows zero private publications. The server requires verified CC0 1.0 or a
Public Domain Mark 1.0 on both the manifest and photo. The manifest's
`publication_allowed=false` remains the private-delivery marker.

My Space uses the same modal as public history. It shows the full text,
attribution, links and decoded original from the owner-only Storage reader.
The owner's explicit confirmation sends the server-built plan for that
revision. The shared editorial state stores the post link and checkpoints
accepted parts under the same story ID as the public catalog. On a confirmed
rejection, reopening the preview can resume the unsent parts. If the result
is uncertain, publication stays blocked until manual verification.
Deploy the updated Edge Function before rolling out the UI. Grant publication
approval only to individual manifest revisions that passed rights review.

## Idempotency and integrity

A repeated delivery reads the existing manifest and JPEG, compares exact
bytes and SHA-256, and returns `already_private` without a write. A byte or
manifest difference is never overwritten; GCC raises a conflict and requires
manual review. This is enforced by both the GCC Publisher and the My Space
reader, which re-hashes the downloaded original.

## Status separation

`storage_confirmed=true` / `readback=sha256_verified` mean only that Storage
contains the exact bytes. `myspace_display=unconfirmed` and
`myspace_ui_verified=false` stay separate: the GCC panel shows «Запись в
Storage подтверждена» and «Отображение в My Space: Не подтверждено». No
display confirmation is claimed without a separate receipt. The owner card
itself shows the license next to the source and credit.

## Verification

- `tests/private-history.test.mjs` — owner read, stranger denial, altered
  JPEG rejection, manifest contract, path/mode/rights substitution rejection,
  duplicate folder rows.
- `tests/private-history-dom.cjs` — logout during load: reader closed, Blob
  released, cache/DOM cleared, late result ignored.
- `tests/history-license-dom.cjs` — owner action, source, credit, license,
  full original preview, explicit confirmation, post link and rights refusal.
- `tests/editorial-publication.test.mjs` and
  `tests/private-history-publication-access.test.mjs` — publication using the
  stored PH9873 and Claire McCardell cards, owner access, revision binding,
  exact JPEG bytes, duplicate prevention and partial/uncertain recovery.
  Telegram transport is mocked.
- `tests/fixtures/history/` — committed small contract fixture shared with
  GCC (`history-manifest.json`, `history-original.jpg`).
- Real RLS on an isolated Supabase is **blocked**: no isolated project,
  `supabase` CLI, `psql` or Docker is available in this environment. The
  working Supabase was not changed. The read-only verification SQL is in the
  GCC branch.
- `reports/time-machine-private-delivery/` — real PH9873 stand evidence,
  delivery report, owner readback and desktop/mobile previews.

## Rollout and rollback

Rollout, only after owner approval on an isolated stand:

1. Apply `supabase/history/private-history.sql` (additive policies).
2. Set GCC `--allow-time-machine-delivery` only for the isolated run.
3. Deliver one ready card and verify the owner reader on the phone.

Rollback:

1. Stop new Time Machine runs and cancel queued jobs; deliver nothing new.
2. Drop the three `time_machine_*` policies (and the older
   `myspace_private_history_*` names if they were ever applied). Moda policies
   and the bucket remain.
3. Optionally delete the `history/` objects and the GCC code change. The
   public catalog was never modified, so no catalog rollback is required.
4. The existing `myspace-moda-drafts` bucket and the owner's Moda drafts stay
   intact throughout.
