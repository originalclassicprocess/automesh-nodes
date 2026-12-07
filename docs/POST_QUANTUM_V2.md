# Node 0.5.0: versioned cryptographic transport

This is a coordinated testing preview with Automesh 0.6.0. It is not an
independent security audit or an assertion about all platform transports.

## Authentication and key formats

- Account v2 uses a domain-separated SHA-256 fingerprint and a 64-character
  Bech32m address. The `mesh1` separator does not encode the account version.
- Public bundle: `MAI,2,1` + P-256 uncompressed public point + ML-DSA-65 public
  key (2022 bytes). Signature: `MAS,2,1` + 64-byte P-256 + 3309-byte ML-DSA-65
  signatures (3378 bytes). Both are required over the context, complete public
  bundle and message. This is an Automesh composite format, not a standardized
  composite-signature suite.
- KEM certificates use a separate `MAK,2,1` prefix for X-Wing public keys.
  The node stores only public certificates; client receive secrets stay local.
  Client v2 rejects a classical prekey rather than falling back after an error.
- HTTP `X-Automesh-Proof` can be `v2.` followed by canonical Base64URL of
  public bundle, signature, 32-byte challenge and 64 ASCII account characters.
  The header is exactly 7331 characters. Framing does not authorize anything:
  NodeAuth still verifies request bytes, path, method, one-use challenge,
  account binding and both signatures. Legacy JSON proofs remain readable.

## Storage, recovery and quotas

Messages and files retain the shared-object protocol: one ciphertext per node,
the original recipient snapshot and per-recipient authenticated receipts.
Node receipt limits account for composite signatures. File deletion still
requires actual durable-file receipts, not merely reading its chat card.
Retries, cancellation, terminal records, TTL and recovery remain unchanged.
Quotas count actual serialized record bytes, including new public metadata.

Group state is bounded to 3 MiB per object/request, the original global/profile
budgets, and 4 returned objects with a 3 MiB page target (one large object can
occupy a page). Device requests have a separate 512 KiB limit. Ordinary request
limits are unchanged. Proxy templates reflect these route-specific bounds.

## Existing installations

Existing node keys and pinned device authorities are retained. Upgrading code
does not rotate a pinned node identity, erase queues or reissue user accounts.
A fresh private data directory creates a v2 node identity. To replace a test
installation, finish/drain or explicitly discard its old test queues, initialize
the new directory with the platform's credential protector, and pair clients
again. Never copy an unprotected seed into configuration or regenerate a pin
behind a client's back. User v1 accounts/old data remain explicitly versioned;
they do not become post-quantum merely by installing a newer binary.

TLS, WebRTC's native DTLS/media security, browser Web Push and OS credential
protection are platform mechanisms. This change protects Automesh message/file
envelopes and public authorization. It does not replace those platform protocols
or claim quantum-resistant metadata confidentiality or native voice-call media.

## Verification

The standalone tests cover a fixed browser/node identity vector, both required
signatures, compact HTTP proof roundtrip, replay rejection, invalid PQ signature
rejection and unchanged legacy authorization boundaries. The application adds
real HTTP/WSS delivery/restart/file tests using v2 identities, MLS membership,
one-copy group storage, recovery, devices and notification tests. Chromium and
WebKit execute the selected crypto paths; physical Apple devices are a separate
manual check. Linux/macOS system adapters must pass their native CI jobs.
