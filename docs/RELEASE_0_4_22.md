# Automesh Nodes 0.4.22

Group messages and files use one encrypted copy per node for the original
author-signed member snapshot. Every recipient authenticates and signs their own
durable-save receipt. The author signature freezes the audience, ciphertext hash,
file descriptor, deadline, network scope and sender sequence against relay changes.
The node does not receive plaintext, filenames or file keys. Guest group access
does not grant node membership or access to private inboxes.

One shared object uses one message slot and, when applicable, one file slot.
The first custodian pays the quota; repeated uploads by other member profiles
reuse the object. Own and relayed group usage are reported separately. Distinct
nodes have independent storage and quotas.

After the last original recipient confirms saving the full contents, encrypted
payload and parts are deleted without waiting for reading. Inactive recipients
are bounded by the author's original seven-day send deadline. Incomplete uploads
expire after one idle hour. Bounded no-payload receipt metadata is kept for up to
seven more days to reconcile statuses. Existing per-recipient jobs are compatible
and are not migrated. Existing MLS epoch/key retention still applies.

Tests cover nine recipients sharing one disk copy and quota slot, restart and
last-receipt deletion, forged audience/ciphertext/signatures, cross-recipient
access/ACK denial, immutable expiry/scope, quota limits and retention cleanup,
ordered replay after page acknowledgements, authenticated HTTP guest delivery
and runtime route dispatch. The app's real-MLS/HTTP integration additionally
exercises offline authors, relayed files, partial upload/download restarts,
corrupt parts and receipt recovery. Physical iPhone/iPad and installed Windows
home-node acceptance remains unverified.

Protocol and storage details: [Shared group delivery](SHARED_GROUP_DELIVERY.md).
