# Automesh Nodes 0.4.23

Updates ws to 8.23.1 in the build and runtime dependency declarations, including
its fix for GHSA-37g9-w4hg-h9qr. The shared group protocol, storage format,
recipient permissions, quotas and retention policy remain unchanged.

The release workflow audits dependencies, runs the node suite and builds the
Windows installer, Linux archive and server/cPanel archive from the same commit.
Physical home-node and iPhone/iPad acceptance is not claimed by these checks.
