# Shared group delivery, protocol v1

A group author signs the original MLS ciphertext hash, group and message IDs,
epoch, monotonically increasing sender sequence, complete member snapshot,
absolute expiry, LAN scope and encrypted attachment descriptor. The signature
uses the existing identity key and domain-separated courier signing format.
Relays cannot add recipients, substitute content or change the expiry/scope.

The first authorized node profile uploads one ciphertext and, when present, one
set of encrypted attachment parts. All recipients except the author use that
same stored object. Per-recipient delivery signatures and receipts are metadata;
they do not duplicate the message or file. A repeated upload of the same signed
object by another member returns the existing custodian without another charge.

The node sees identity IDs, the member snapshot, byte lengths, expiry and delivery
progress. It does not receive the MLS plaintext, filename, file key or nonce.
The random file key and nonce are inside the identity-authenticated MLS post.
File AEAD binds the original author, group, epoch, member snapshot, original
message ID, attachment ID, size and part number. Existing MLS key retention and
membership/epoch checks still apply; this is temporary delivery storage, not a
replacement for encrypted local history or an unlimited history recovery key.

HTTP list, part and ACK requests require an authenticated recipient identity.
The snapshot is checked again for each file request. Group-only guest access
does not enroll a node member or grant access to private inboxes. Signaling
delivery uses the existing signed node hop, recipient job and attachment request.
Recipients verify author and uploader signatures, decrypt and hash-check data,
save it durably, then sign their own receipt. A card or partial download is not a
file receipt. A relaying custodian also signs its own receipt after file commit.

One object uses one message slot in the first custodian's existing combined
private/group quota. A file additionally uses one file slot and its encrypted
bytes once. Own and relayed group usage are reported separately. Independent
nodes have independent storage; deduplication is local to each node.

After all original recipients confirm durable receipt, the node atomically
replaces the record with no-payload receipt metadata and removes file parts.
Crashes resume cleanup without resurrecting acknowledged delivery. Reading is
not required. The original seven-day send deadline bounds inactive recipients;
relays do not extend it. Uncommitted uploads expire after one hour without new
parts and can restart before the original deadline. No-payload receipt metadata
is bounded by queue capacity and retained for at most seven additional days.

Old private delivery endpoints remain compatible. Older clients and already
queued per-recipient envelopes keep their existing format and are not migrated.
