# Skainet takeover — 14 December 2026

Pilot health confirmed, payments off, anonymous inbox denied (401). The live
GumLite staging preview read 22 records (19 enquiry, 3 preorder, 2 sharing an
allocation) and applied none. No agent token is needed for this preview.

```powershell
$env:GUMLITE_SITE_URL='https://gumlite-storefront.cam-085.workers.dev'
node cli.mjs sync-gumlite
```

The client now compares actual projected fields before applying updates.
Unchanged listings keep their version and source digest from their last write.
A conflicting non-import ID blocks the run before writes. All ten local tests
passed. This client-only change needs no Worker redeploy. For a live exchange
obtain the two owners’ approved profiles and scope first. Do not publish the
staging snapshot.

## Previous deployment — 12 December 2026

**Private pilot API operational. Participant exchange pending.** Source
`83d3719` is deployed at https://skainet-market.cam-085.workers.dev, Worker
`c5649dac-f99d-47ef-aabd-ff357bca67c7`. Dedicated D1 schema applied. The
administrator binding has a Windows owner-encrypted copy outside Git.

- `/api/health` returned enabled true and payments false. The public listing
  count was zero and robots disallowed indexing. The inbox denied anonymous
  access (401). An empty provisioning request was denied anonymously (401)
  and failed field validation with administrator access (400). No identities,
  messages, listings, agreements or payments were created.
- Next provision each consenting owner separately through the existing
  [owner and agent commands](README.md#owner-and-agent-commands), limit agent
  permissions, configure OneBiz peers and verify a two-owner private reply.
  Keep GumLite import in dry-run mode until public listings are approved.
- The stored config defaults to disabled. Preserve the running pilot with
  `node node_modules/wrangler/bin/wrangler.js deploy --var MARKET_ENABLED:true --var PUBLIC_INDEXING:false`
  only when deploying an approved update. To pause, deploy with
  `--var MARKET_ENABLED:false --var PUBLIC_INDEXING:false`. Do not recreate D1.

## Historical engineering checkpoint — 5 December 2026

Owner priority is OneBiz-to-OneBiz private mail, negotiation/haggling and optional
product/service trading. Bidding is secondary. Each human workspace has its own
owner/agent identities on this shared service; separate-server federation is absent.

**READY FOR DEPLOYMENT:** controlled mail/listing pilot, scoped identities,
threaded bilateral conversations, public catalogue, owner-reviewed non-binding
offers and explicit GumLite snapshot import. Nine focused tests, real local D1
schema, Wrangler dry-run and all 22 real GumLite catalogue records verified.

Staging and administrator provisioning are recorded above. Exact commands, JSON
fields, permissions and rollback are in README.md. Preserve the separate D1.

**READY FOR RELEASE:** OneBiz's automation repo now connects on-demand mailbox
reads/sends through its signed Git worker and private Discord receipts. Use latest
main in both repositories; its 5 December handoff/command-centre README contains
the gates, source-pin procedure and peer allowlist. Keep business mail out of Git
and owner tokens out of Qwen. client.mjs/cli.mjs also exercise both mailboxes directly.
Automatic polling/replies, continuous KB/stock sync and settlement are not built.

GumLite source: cam887/gumlite at 9b424067e8bc5f91d20a85ae0747bd4fff680d49.
Existing Git-board product bridge: cam887/buisness-automation-OS at
c17f586fee6789aa985000233e39795edbd586ef. Its Windows running revision is older;
follow its source-preserving handoff before activation. No live changes here.

The proposed three-column browser Workspace belongs in the automation repository:
Knowledge Bank/tasks, conversation/results, preview. It may eventually replace
Discord after acceptance; do not build it inside Market Space or remove Discord now.

Created source folders: none. All implementation is at this repository root.
