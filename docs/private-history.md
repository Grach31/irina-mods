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
`publication_status=unpublished`, `rights_verified=true` for the checked CC0
1.0 archive license, the displayed history fields (`title`, `year`, `period`,
`description`, `then`, `now`, `category`, `source_url`, `photos`,
`event_date`), and the original binding (`original_sha256`,
`original_object`, `original_width`, `original_height`, `original_bytes`,
`license`, `credit`, `evidence_sha256`, `card_sha256`).

## Access

- Owner: the existing Supabase Auth owner session reads `history/` directly.
  The UI requests private history only when `mayReadPrivate()` is true
  (`pwaSession` present, not readonly). A public or anonymous session never
  imports the module and never calls Storage.
- Publisher: the existing technical account is limited to `select` and
  `insert` on the `history/` prefix. No `update`, no `delete`, no public
  bucket. The Publisher client always sends `x-upsert: false` and compares
  bytes before reporting success.
- Public catalog: `miniapp/style-time-machine.json` stays the only public
  source and is not written. Private rows are merged only in the owner
  session and are deduplicated by `id`.

`supabase/history/private-history.sql` contains the additive policies. It is
not executed by this branch and is not applied by the application.

## Display

`miniapp/private-history.mjs` validates the manifest and downloads the
original only on demand. The original bytes are hashed again and the byte
count must match the manifest before a Blob URL is shown. `index.html` merges
the owner rows with the static catalog, marks them as
«Приватный черновик», disables Telegram editorial actions for them and shows
the original caption, credit, license and museum source. The public catalog
rendering is unchanged for everyone else.

## Idempotency and integrity

A repeated delivery reads the existing manifest and JPEG, compares exact
bytes and SHA-256, and returns `already_private` without a write. A byte or
manifest difference is never overwritten; GCC raises a conflict and requires
manual review. This is enforced by both the GCC Publisher and the My Space
reader, which re-hashes the downloaded original.

## Verification

- `tests/private-history.test.mjs` — owner read, stranger denial, altered
  JPEG rejection, manifest contract, path/mode/rights substitution rejection,
  duplicate folder rows.
- `tests/fixtures/history/` — committed small contract fixture shared with
  GCC (`history-manifest.json`, `history-original.jpg`).
- `reports/time-machine-private-delivery/` — real PH9873 stand evidence,
  delivery report, owner readback and desktop/mobile previews.

## Rollout and rollback

Rollout, only after owner approval on an isolated stand:

1. Apply `supabase/history/private-history.sql` (additive policies).
2. Set GCC `--allow-time-machine-delivery` only for the isolated run.
3. Deliver one ready card and verify the owner reader on the phone.

Rollback:

1. Stop new Time Machine runs and cancel queued jobs; deliver nothing new.
2. Drop the three `myspace_private_history_*` policies. Moda policies and the
   bucket remain.
3. Optionally delete the `history/` objects and the GCC code change. The
   public catalog was never modified, so no catalog rollback is required.
4. The existing `myspace-moda-drafts` bucket and the owner's Moda drafts stay
   intact throughout.
