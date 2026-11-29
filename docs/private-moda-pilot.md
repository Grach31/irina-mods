# Private Moda pilot

Uses the existing My Space Supabase Auth owner account and the new private bucket `myspace-moda-drafts`. No new project, no new authentication, no public photo upload, no Telegram action. Additive test branch only, no production deploy. Storage object names: drafts/<date-gcc-id>/<sha256>.jpg and manifest.json (manifest written last). JPEG bytes verified on upload and read. Import uses existing owner session; no service-role key in browser. Existing public drafts unchanged; private preview rows are explicitly non-publishable, isolated from moderation actions. The private import package is not stored in Git. This is for controlled personal review and does not establish reuse/publication rights. Tests use mock storage; live owner-authenticated import and iPhone validation remain required before merging. Existing single-writer rule for production publishing remains in force.

### Duplicate display correction — 27 November 2026
Owner reported two new cards shown twice. Live read-only Storage metadata confirmed exactly four unique private draft folders, one manifest and four JPEG objects per folder (20 objects total); no duplicate remote writes. The private listing previously accepted repeated folder names, and the merged catalog only checked public-vs-private IDs. Deduplicate folder IDs before loading and limiting, and defensively deduplicate both catalog inputs by ID while preserving public moderation and active blob URLs. No files deleted or uploaded, no policies changed. Regression reproduces repeated folder records; actual browser cause not yet observed, owner refresh required to verify the fix.

### Private list recovery
All four private folders (20 objects) remained in Storage after duplicate fix deployment. Version the dynamic module import to avoid mixing cached module and HTML; merge by ID without relying on the new module helper. Preserve prior authenticated private rows if a refresh fails and show a visible retry message. Incomplete upload folders without manifest are excluded; failures loading a committed card do not silently replace the last confirmed list. Browser cache mismatch is a plausible cause, not confirmed from the phone. Added regressions for old module, duplicate rows, incomplete and failed refresh. No Storage mutation.

### Category filters on the optimized reader (2026-11-29)

The five category filters (Одежда, Сумки, Обувь, Украшения, Аксессуары) are ported from `test/moda-final-categories` onto `main`, which carries the startup and private-loading optimization. Only the read side is ported: category manifests extend v1 with `category` and `title`. The reader validates both fields, the card and detail view show the category label and the manifest title, and the title is not repeated as the first line of the text. Earlier v1 previews without these fields stay visible under «Все категории». Filtering works on the loaded list: switching categories does not read Storage again, and the request and byte counts in `tests/myspace-performance.cjs` are unchanged. Private moderation and publication of category drafts are not included; they need a separately approved Edge Function release. `tests/moda-categories-browser.cjs` checks the filters in mobile Chromium, with synthetic fixtures or a directory of manifests and JPEGs read back from private Storage. All 14 manifests in the private bucket on 2026-11-29 pass the new validation.

### Manual Telegram publication of private Moda drafts (2026-11-29)

Category drafts in the private bucket get three owner-only actions in the detail view: «Редактировать», «Отклонить» and «Опубликовать в Telegram». Nothing is published automatically. Drafts keep arriving only in My Space, and only the owner's explicit confirmation sends one to the Stambo.i channel.

- **Server.** `supabase/functions/myspace-publish/private-moda.ts` adds `private_moda_preview`, `private_moda_publish` and `private_moda_reject`. The function reads the manifest from the private bucket with the service key and binds every action to the SHA-256 of those bytes (`revision`). It rebuilds the post in the approved layout: bold title, advice, the three product lines (link, name, shop, price) and the bold total. Product lines come from the manifest item data, and the stored lines must match them exactly, otherwise the draft is refused.
- **Editing.** The owner may change the title (2–75 characters) and the advice (20–1500 characters, up to 8 paragraphs). The edit is plain text, so HTML is escaped. Prices, shops and links cannot be edited. An unsent edit is kept in `sessionStorage` for that draft revision.
- **Preview and confirmation.** Publication needs a fresh server preview, a ticked «Я проверил текст, цены и ссылки» and the confirm button. The request carries a hash of the exact text, mode and revision. Any change requires a new preview.
- **Photo rights.** Photos (the cover and the three item photos) are sent only when every item has an `allowed` record in `public.myspace_moda_photo_rights` (`supabase/editorial/moda-photo-rights.sql`). The record must name that photo's SHA-256 and that exact product URL, have a review date not in the future, give a reason, and include evidence on the merchant's host. Otherwise the preview names the unverified items and only the text version can be sent, without link previews. The owner may also choose the text version when photos are allowed. On 2026-11-29 no record exists, so every current draft publishes as text. Photo bytes are re-hashed before sending.
- **No repeat publication.** `ms_publication_decide` claims the draft (`publishing`). A published, in-progress or unconfirmed draft cannot be sent again. A definite Telegram refusal (`failed`) may be retried after a fix. An ambiguous result (`uncertain`) blocks retries until the channel is checked manually. «Отклонить» records `rejected`, and the draft moves to history.
- **Status.** Card actions and the dialog show «Опубликовано в Telegram», «Отклонено», «Отправка выполняется», «Отправка требует проверки» or «Последняя отправка не удалась · можно повторить». Telegram errors are shown with their sanitized description.
- **Switch.** Publication stays off until the function secret `MYSPACE_PRIVATE_MODA_PUBLICATION=enabled` is set. Preview and rejection work without it.
- **Scope.** Early previews without a category stay view-only.
- **Performance.** `private-moda-publish.mjs` is imported on the first click, so startup and the Moda list load are unchanged (`tests/myspace-performance.cjs`).

Release steps, only after approval:
1. Apply `moda-photo-rights.sql`.
2. Deploy `myspace-publish`.
3. Set the secret.

Tests run against a test transport only:
- `tests/private-moda-publish.test.mjs`: the server, with in-memory Storage, database and Telegram;
- `tests/moda-publish-browser.cjs`: the real UI in mobile Chromium against the real handler and the test transport, covering album, text-only, edit, reject, Telegram refusal, queue and history.
