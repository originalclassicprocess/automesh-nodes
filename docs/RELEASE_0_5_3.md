# Automesh Nodes 0.5.3

Restore startup after large V2 group receipts and harden node admission.

- Match group queue read/write limits at 512 KiB. Preserve and verify both
  receipt types instead of rejecting valid V2 records after restart.
- Report the safe group queue startup error code without private contents.
- Use bounded stateless authentication challenges and independent pending
  WebSocket admission limits; reserve registered capacity for proven peers.
- Require explicit peer permission for presence and connection forwarding.
  Unknown peer availability is not disclosed through introduction results.
- Deliver offline courier objects through private presence without starvation
  and stop after verified signed receipts.

Deploy together with Automesh 0.6.4. Older clients do not grant private presence;
update clients and nodes together. Existing identities, queues and pairings are
preserved. Windows installers remain unsigned by Authenticode.

Validation: local node suite, real hybrid-signature restart and tampering tests,
plus Windows, Linux and macOS CI are required before publication.
