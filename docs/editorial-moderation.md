# Editorial action panels / PR 66

The shared visual controls keep the existing authorizations. Moda retains its own
publication adapter. Fashion Select uses the same labelled copy fields while keeping
its existing title/body revision checks and the text-only, independently approved
publication path. Fashion Daily and Time Machine show Reject and Publish; their new
UI no longer exposes the news text override. The old server contract remains for
compatibility.

Rejection is a terminal entry in the existing publication ledger. It is not a
deletion or a publication. Owner-only service operations resolve the existing
authorized item/card. Published, in-flight, failed and ambiguous attempts cannot be
overwritten. Existing Select unique claims and the editorial claim lock prevent
a rejected item from being sent later. No new RLS grants to client roles.

## Private Time Machine

The owner session, explicit confirmation and exact SHA-256 of the current raw
manifest are required for rejection. The same manifest loader checks the ID,
private markers, original binding, dimensions and editorial fields for all actions.
Rejection records that verified manifest SHA and the private flag. Only preview
and send fetch the original and check its format, length and SHA-256. A missing
or unreadable JPEG leaves the authorized card visible with no substitute image.
The public and private versions still share one claim key.

## Select transaction boundary

The V9 RPC retains its own copy lock, revision check and caller RLS. A trigger
on copy_revision runs after the caller passes INSERT policies. It takes the
same per-card transaction lock as ms_ep_reject and checks for any existing
Select ledger entry. The lookup runs separately after the wait under READ
COMMITTED. Other isolation levels fail closed. A PT409 exception rolls back
the whole edit, including direct column inserts. The narrowly scoped trigger
uses an empty search path and has no client EXECUTE grants. Clients only
reconcile status through the existing owner-authorized select_status route.
A regular competing edit preserves the unsaved input.

The Select claim takes that lock before the unique insert. If an edit commits
first, rejection preserves that revision. If a claim wins, edits and rejection
cannot replace its outcome. Publication still checks the exact approved text
again after reservation. No database lock spans a Telegram request. Keep
single-use claims, withheld, account, binding window and photo restrictions.

## Verification and release gates

1. Run both PR workflows. The SQL job uses disposable PostgreSQL 17.12 with
   the V9 migrations, synthetic Auth claims and historical receipts. Its race
   test waits for blocked backends before committing the first transaction.
   The browser job exercises stale edit and confirmation in separate contexts
   on Chromium and WebKit. Use mocks for Storage failures and Telegram.
2. Obtain independent Jarvis and CTO acceptance and explicit owner approval.
   Recheck the approved tree, base, current GCC version, live definitions,
   effective privileges, RLS, triggers, migration history and transaction
   isolation read-only. Stop on drift. Drain in-flight operations and suspend
   new moderation and Select intake for the release window. Verify an isolated
   restore of fresh database, Storage, functions, Pages and GCC backups.
3. Apply only the reviewed 20261217000100 migration once, in one transaction
   under the trusted migration owner. Never replay bootstrap SQL or V9 files.
   If a different version was applied, prepare a forward migration separately.
   Verify ledger contents and access again. Deploy myspace-publish with its
   imports before the main merge that triggers Pages automatically. The PWA
   Edge endpoint and worker protocol are unchanged. Verify the Pages SHA,
   refresh old tabs, test both sessions and check historical receipts without
   sending. Resume only after approval.
4. After the parallel GCC catalog fix is accepted, start a separate sync from
   its current development tip. Three-way compare the common V9 base, the new
   GCC mirror and the accepted My Space files. Preserve catalog changes, local
   adapters and all rights. Resolve any divergence with the owners before
   copying. Verify identical Git blobs for fashion-select.js and .css in
   miniapp and src/grach_control_center/dashboard/panel_web. Update the GCC
   test double for select_status and select_reject. Run fashion_select_ui.py,
   fashion_select_acceptance.py, fashion_select_members.py --shared and GCC
   Local CI before a separately approved release. Do not mix catalog changes
   into this PR.

## Rollback

Suspend new operations first. Capture current rows and subsequent transactions.
Roll back Pages first, then the Edge bundle only to versions that honor rejected.
Keep writes closed if no compatible client or server is available. Preserve the
status constraint, both guards, current claim functions, copy revisions, cards,
history, receipts, attempts and checkpoints. Never reapply the old publications.sql
or restore a stale database over live data. Repair forward with a reviewed
migration when necessary. Reconcile publishing, partial and uncertain results
against the channel before reopening. Never replay an ambiguous POST.
