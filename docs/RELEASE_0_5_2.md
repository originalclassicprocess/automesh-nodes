# Automesh Nodes 0.5.2

Windows home-node startup and setup reliability update.

- Accept bounded V2 node-info responses, including the hybrid public key and
  dual-signed key transition. The previous 4 KiB diagnostic limit could keep a
  healthy node on the startup step. Truncated and stalled responses now settle
  within a fixed deadline instead of leaving the check pending.
- Keep **Open node** available once the local node is verified. Background
  readiness/network observations no longer disable dashboard navigation.
- Defer saving wizard completion until network configuration updates finish;
  merge that preference into the latest configuration rather than stale data.
- Refresh a probe that began before the service became ready immediately.
  A late authenticated startup response recovers the displayed timeout without
  canceling an explicit stop or restart.
- PC-only readiness checks use the local HTTPS endpoint. They do not wait for
  phone/LAN signaling, adapter inventory or firewall inspection. Phone setup
  retains those checks; unperformed checks are not reported as successful.
- Explicitly load the native Windows certificate provider in hidden workers,
  including launches inheriting a different PowerShell module search path.
- Show an animated activity indicator, current preparation/check stage and
  elapsed startup time. Use clearer buttons and the approved Automesh D mark in
  the node window, tray, shortcuts and installed-app entry.

Install the Windows package over the existing installation under the same
Windows user. Existing queues, keys and pairings are preserved. No automatic
update or queue reset is introduced. This remains a preview installer without
an Authenticode publisher signature.
