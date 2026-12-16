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

Before release: confirm live ledger constraint/claim definitions in read-only mode,
back up, apply the new migration once, deploy the compatible publication Edge
function, then deploy Pages. Keep rollback order explicit: old claim code must not
be restored while rejected rows exist. No actual Telegram sends during acceptance.
Verify both devices, unchanged publication rights, historical receipts, no duplicate
or concurrent publish/reject, and no card deletion. The targeted PR workflow runs SQL acceptance on a fresh isolated PostgreSQL 17.12 database; compare production definitions before release. The GCC mirror of
fashion-select.js needs a separately coordinated sync before its next release.
