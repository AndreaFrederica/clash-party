# Managed proxy listeners

The **代理入口 (Listeners)** page manages additional local inbound proxy ports
without touching the subscription profile. Saved entries live in
`<userData>/listeners.json` and are merged into Mihomo's generated runtime
config as standard `listeners:` entries.

Each entry supports:

- `mixed` (HTTP + SOCKS), `http`, or `socks`
- listen address and distinct port
- a target **proxy group or node**, selected from the live `mihomoProxies()` list
- per-listener username/password authentication
- UDP for mixed/SOCKS

The target is emitted as the inbound `proxy:` field (Mihomo SpecialProxy): all
connections from that port use the chosen group or node directly. Selecting a
`select` group lets you switch the actual node on the normal Proxies page; the
listener follows that group selection. Use a dedicated fixed node/group for
account-bound exits that require a stable IP.

The UI displays ready-to-copy `http://...` and `socks5h://...` URLs for sub2api.
The port should be bound to `127.0.0.1` when sub2api is on the same host, or to
a private container-network address as an unpublished sidecar. Never expose an
unauthenticated listener publicly.

Verified with two managed listeners on ports 11080 (HTTP, pinned group A) and
11081 (mixed, pinned group B): missing HTTP auth returned 407, authenticated
HTTP and SOCKS5h both returned 204, Mihomo logs showed each port using its own
pinned group, and saving from the UI reloaded the core successfully.
