# Unbound integration

The Unbound page (`/unbound`, reachable from the DNS settings header) manages a
bundled Windows `unbound.exe` sidecar and generates its configuration from the
current Mihomo DNS settings and subscription `hosts`.

## Required Mihomo core

Use the patched Mihomo core from
`AndreaFrederica/mihomo` branch `fix/windows-loopback-dns`. Upstream v1.19.35
incorrectly lets the hosts table override numeric IP literals in
`component/resolver.LookupIP*WithResolver`. When the generated Mihomo config
uses `udp://127.0.0.1:<port>` as its DNS server, `127.0.0.1` was rewritten to a
public address, so Mihomo never reached Unbound. The patch checks
`netip.ParseAddr` before consulting hosts.

Place the patched `mihomo.exe` in `extra/sidecar/mihomo.exe` for development
(the directory is ignored by git), then run `electron-vite build` and start the
Electron app from `out/`.

## Unbound runtime

`resources/unbound/unbound.exe`, `libcrypto-3-x64.dll`, `libssl-3-x64.dll`,
`libnghttp2-14.dll` and `ca-bundle.crt` are local build outputs copied from the
Unbound fork. They are ignored by git and included by `electron-builder.yml`
under `resources/unbound`.

## Verified end-to-end on Windows

- Electron fork: PID running
- Mihomo: patched v1.19.35-dohfix, listening on 127.0.0.1:7890
- Unbound: 127.0.0.1:15353, native DoH HTTP/2 to AliDNS
- `https://www.gstatic.com/generate_204`: four HTTP 204 responses (0.19-0.49s)
- `https://example.com/`: HTTP 200 (~0.21s)
- Original subscription used without the earlier YAML hosts override.
