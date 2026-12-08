# Automesh Nodes 0.5.1 — existing node key upgrade

Existing classical node identities upgrade to independent random V2 keys with
mandatory P-256 + ML-DSA-65 signatures. A bounded public continuity certificate
is signed by both old and new identities and binds the installation ID and
both full keys. Existing clients must update to Automesh 0.6.1 to adopt it.
This establishes continuity from a classical pin; it cannot retroactively make
that historical pin post-quantum secure.

Upgrade waits until accepted courier jobs and staged attachments have finished
or reached their existing TTL. While draining, new uploads remain at clients;
existing uploads, downloads and receipts continue. There is no automatic queue
deletion. After drain, the node switches key and reconnects automatically.
Server administrators may explicitly archive test queues while stopped; that
is an administrative operation, not a default of this release.

The legacy key backup and new recovery key retain the platform secret protector.
The public certificate is separate from the compact encrypted active key.
Atomic recovery and a durable V2 anchor prevent silent restoration of an older
active key. Preserve the whole private data backup; code rollback is not an
identity rollback. Node ID, owners, profiles, grants and group state stay intact.
Historical owner-signed device policies remain verifiable; fresh checkpoints
use the new key and a continuity certificate. Pre-upgrade recipient grants
remain recipient/owner/node scoped and bounded by their original expiry.

The Windows dashboard and server panel show the signing-key version and a
pending upgrade. LoRa and native WebRTC media are unchanged. Independent
cryptographic review and physical client acceptance remain separate work.
