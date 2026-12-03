# Automesh Nodes 0.4.25

Adds durable group recovery metadata and portable receipt reconciliation. The
app counterpart is Automesh 0.5.44; older clients keep existing delivery APIs.
Installed home nodes require an explicit package update.

The node keeps current signed rosters, encrypted epoch controls, signed public
recovery/leave intents, and account-private encrypted checkpoints. It never
receives group titles, application plaintext or private MLS keys in public
records. Only the addressed identity can list a record. A configured profile
can relay an unchanged addressed object; a guest can submit only its own
bounded intent against an already stored signed roster, charged to that
roster's custodian. Guest access does not grant node/profile administration.

Recovery metadata has a separate node budget (up to 8 MiB, at most one quarter
of configured storage), a 4 MiB custodian budget, and bounded object counts.
Current checkpoints have no automatic time expiry. Revoking a custodian removes
its recovery records. Old transition records are retired only after every
addressed account has a newer signed checkpoint. App message/file slots and
payload retention remain unchanged. Each independent node still has one copy;
this is not a distributed torrent or global shared disk.

Full saved-file proofs can be submitted by their original signer and queried
by original recipients. Card or read ACKs never count as a full file proof.
After all full receipts, payload removal and terminal metadata survive restart;
portable proofs can reconcile another node without author presence.

Local Windows checks, signed HTTP integration, cross-node receipt tests and
negative access/signature tests are recorded in the accompanying PR. Linux,
macOS and native home-node acceptance must be distinguished from local checks.
No external cryptographic audit or physical iPhone/iPad acceptance is claimed.
