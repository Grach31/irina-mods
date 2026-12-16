# Private Moda pilot

### Catalog prices in the final preview (2026-12-16)

[GCC #133](https://github.com/Grach31/grach-control-center/pull/133) supplies an optional `price_source` on each private Moda item. The server checks the manifest revision and requires exactly `kind: "catalog"`, a lowercase 64-digit hexadecimal `sha256`, a positive integer `generated` in Unix seconds no later than server time, and `live: false`. One digest must have one generation time. The server checks the metadata supplied by GCC without downloading the catalog. There is no age cutoff.

The server groups item numbers by UTC minute and inserts the dates and “Текущие цены и наличие не проверялись.” once, between the editable advice and the products. The paragraph counts toward the Telegram limit and is part of the exact HTML the owner confirms. A missing paragraph is rebuilt from the items. Conflicting dates or malformed sources block preview and publication. A stale editor can submit the original paragraph without duplicating it. Cards without catalog data keep their existing layout.

For rollback, suspend publication of catalog cards before reverting this handler. Preserve all drafts and publication records. The previous handler can lose the warning after an edit.

### GCC product feed compatibility (2026-12-16)

Tested against [GCC #131 at bb0ed2a](https://github.com/Grach31/grach-control-center/tree/bb0ed2a462c43ba2b15c8ddae1e9867f9bff6d9a). Private v1 adds two category labels, `watches` (Часы) and `eyewear` (Очки). The original five categories still work. Earlier previews without both category and title remain view-only. A missing currency denotes RUB. An explicit currency must be RUB or USD and agree with the product URL. GCC currently assigns USD only to glasseslit.com and www.glasseslit.com. Price is a positive JSON number with at most two fractional digits, up to 10,000,000.

The detail view displays the GCC caption. The server independently rebuilds each linked product line and totals from the three manifest items. It sums integer minor units by currency, prints RUB before USD and omits empty currencies. A mixed card can read **Итого 14 990 ₽ + 70,05 USD**. No exchange rate is involved. A mismatch prevents publication. Multiple paragraphs precede the fixed product block. Editing preserves the product facts, requires a new preview and keeps the existing revision, explicit confirmation and JPEG verification checks.

Use Node and Playwright with isolated fixtures. Run `node --test tests/private-moda.test.mjs tests/private-moda-publish.test.mjs`, `node tests/moda-categories-browser.cjs`, `node tests/moda-publish-browser.cjs` and the latter again with `--desktop`. Add `--webkit` to exercise WebKit. Optional `MODA_QA_DIR` captures synthetic screens. Optional `MODA_QA_MEDIA` supplies synthetic JPEGs named watches-0.jpg through watches-3.jpg and corresponding usd and mixed sets. Index 0 is the cover. The USD-only case checks the reader's currency contract independently of GCC's store diversity requirement.

No database migration, access change, publication switch or public catalog export is required. After separate approval, keep new GCC deliveries paused until both the reader and myspace-publish support this format. Roll back by stopping new deliveries and reverting both components to their previously approved versions. Preserve private objects and publication records. An older reader may reject a list containing new categories. Keep a compatible reader for already delivered cards and suspend their publication until both components match. Never retry an uncertain Telegram delivery without checking its status.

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
- **Photos.** By the owner's decision of 2026-11-29 there is no photo-rights gate. The cover and the three item photos are sent as an album with the text as the caption of the first photo (limit 1024 characters). The owner may choose «Опубликовать без фото» instead, which sends the text without link previews (limit 4096). Photo bytes are re-hashed before sending. Publishing merchant photos in a public channel is the owner's responsibility.
- **No repeat publication.** `ms_publication_decide` claims the draft (`publishing`). A published, in-progress or unconfirmed draft cannot be sent again. A definite Telegram refusal (`failed`) may be retried after a fix. An ambiguous result (`uncertain`) blocks retries until the channel is checked manually. «Отклонить» records `rejected`, and the draft moves to history.
- **Status.** Card actions and the dialog show «Опубликовано в Telegram», «Отклонено», «Отправка выполняется», «Отправка требует проверки» or «Последняя отправка не удалась · можно повторить». Telegram errors are shown with their sanitized description.
- **Switch.** Publication stays off until the function secret `MYSPACE_PRIVATE_MODA_PUBLICATION=enabled` is set. Preview and rejection work without it.
- **Scope.** Early previews without a category stay view-only.
- **Performance.** `private-moda-publish.mjs` is imported on the first click, so startup and the Moda list load are unchanged (`tests/myspace-performance.cjs`).

Release steps, only after approval:
1. Deploy `myspace-publish`.
2. Set the secret.

Tests run against a test transport only:
- `tests/private-moda-publish.test.mjs`: the server, with in-memory Storage, database and Telegram;
- `tests/moda-publish-browser.cjs`: the real UI in mobile Chromium against the real handler and the test transport, covering the photo album, the text-only choice, edit, reject, Telegram refusal, queue and history.
