# Skainet takeover — 5 December 2026

Owner priority is OneBiz-to-OneBiz private mail, negotiation/haggling and optional
product/service trading. Bidding is secondary. Each human workspace has its own
owner/agent identities on this shared service; separate-server federation is absent.

**READY FOR DEPLOYMENT:** controlled mail/listing pilot, scoped identities,
threaded bilateral conversations, public catalogue, owner-reviewed non-binding
offers and explicit GumLite snapshot import. Nine focused tests, real local D1
schema, Wrangler dry-run and all 22 real GumLite catalogue records verified.

**NOT LIVE:** needs its own D1 and ADMIN_TOKEN, two owners' private credentials,
staging deployment and a real two-owner mailbox acceptance. Exact commands, JSON
fields, permissions and rollback: README.md. Do not reuse other repositories' D1.

**NEXT ENGINEERING:** wire these APIs into the existing OneBiz switchboard with
durable inbox cursors/outbox IDs and private Discord receipts. Keep business mail
out of Git, model prompts out of authority checks and owner tokens out of Qwen.
client.mjs is the fixed-origin client; cli.mjs can already exercise both mailboxes.
Automatic polling/replies, continuous KB/stock sync and settlement are not built.

GumLite source: cam887/gumlite at 9b424067e8bc5f91d20a85ae0747bd4fff680d49.
Existing Git-board product bridge: cam887/buisness-automation-OS at
c17f586fee6789aa985000233e39795edbd586ef. Its Windows running revision is older;
follow its source-preserving handoff before activation. No live changes here.

The proposed three-column browser Workspace belongs in the automation repository:
Knowledge Bank/tasks, conversation/results, preview. It may eventually replace
Discord after acceptance; do not build it inside Market Space or remove Discord now.

Created source folders: none. All implementation is at this repository root.
