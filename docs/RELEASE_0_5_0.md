# Automesh Nodes 0.5.0

Coordinated testing release with Automesh 0.6.0. Supports versioned account
identities, mandatory P-256 + ML-DSA-65 composite signatures, X-Wing prekey
certificates, signed HTTP/WSS authorization and larger durable receipts.
Compact v2 request proofs fit an 8 KiB proxy header. Existing quota, one-copy
group storage, recipient snapshots, cancellation, TTL and last-receipt cleanup
rules remain enforced.

Fresh nodes create an independent random v2 identity protected by the existing
OS/server secret store. Existing node identities and pins are preserved; an
update never silently rotates them. Legacy account authentication remains
explicitly versioned. No user-data reset or production deployment is performed
by this package.

Rolldown is updated to 1.4.0 as accepted in PR #22. Runtime dependencies change:
shared hosting must install and verify the declared production dependencies in
its managed environment before activation; do not overwrite a cPanel
node_modules symlink with npm ci. Keep a rollback copy of code and dependencies.

The Automesh composite signature is an application format. This preview has no
independent cryptographic audit and does not change TLS, WebRTC media, Web Push
or LoRa. See POST_QUANTUM_V2.md for exact format and resource limits.
