# Bundled Unbound runtime (Windows x64)

Clash Party looks for `unbound.exe` in this directory (development) or in the
packaged `resources/unbound` directory. The executable is the fork at
`../unbound` (branch `feat/native-doh-upstream`) with native
`forward-https-upstream` support.

Build it in MSYS2 UCRT64 (see the Unbound fork's `WINDOWS-DOH-UPSTREAM.md`),
then copy these files here:

- `unbound.exe`
- `libcrypto-3-x64.dll`
- `libssl-3-x64.dll`
- `libnghttp2-14.dll`
- `ca-bundle.crt` (MSYS2 UCRT64 `etc/ssl/certs/ca-bundle.crt`)

The DLLs and executable are intentionally ignored by git; CI/release packaging
must build or download them before `electron-builder` runs.
