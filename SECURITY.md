# Security Policy

## Scope and trust boundaries

Scout is designed to keep untrusted web content and downloaded files isolated from your system:

- **Sandboxed UI and browser views.** The main renderer runs with `sandbox: true`, `contextIsolation: true`, and `nodeIntegration: false`. Both the in-app Browser and hidden file-host resolver windows run in a dedicated, sandboxed `persist:hosts` session with all browser permissions denied (camera, microphone, notifications, custom protocol handlers, etc.) and non-HTTP(S) navigation blocked.
- **No automatic execution.** Scout downloads and extracts archives, but it never automatically opens or executes downloaded files. Games in your Library only launch when you click **Play**.
- **Safe archive extraction.** Before extracting an archive, Scout inspects its entries and rejects path traversal (`..`), absolute paths, drive-letter paths, alternate data streams, symlinks, and special files.
- **Encrypted DNS for host resolution.** Scout enables Chromium's secure DNS-over-HTTPS resolver and disables QUIC at startup so supported mirrors can negotiate Encrypted Client Hello (ECH).
- **Optional Goldberg emulator (`gbe_fork`).** Disabled by default. When explicitly enabled and installed by the user, Scout verifies that the release comes from `Detanup01/gbe_fork`, was uploaded by `github-actions[bot]`, and matches the SHA-256 digest published by the GitHub API. Original Steam DLLs are backed up before replacement so they can be restored at any time.

### What Scout does not verify

Scout reads forum posts and resolves links; it does **not** scan, audit, or vouch for the contents of third-party uploads. A "Latest" Steam build badge or a "Trusted uploader" label reflects forum metadata and Steam version matching, never a guarantee that a file is safe, complete, or malware-free.

### Antivirus false positives (`gbe_fork`)

If you opt in to the Goldberg emulator feature, Windows Defender or other antivirus tools may flag the `gbe_fork` archive or DLLs (for example as `Trojan:Win32/Suschil!rfn`). This is a well-known heuristic false positive common to Steam API emulators. Scout never modifies your antivirus configuration; if a file is quarantined, Scout reports it clearly and rolls back any partial DLL replacement.

## Reporting a vulnerability

If you discover a security issue in Scout itself (for example, an IPC escape, path traversal in archive extraction, command injection in torrent/game launching, or XSS in rendered Steam/BBCode HTML):

1. Please use **GitHub Security Advisories** (**Security → Advisories → Report a vulnerability**) if available on the repository.
2. Otherwise, open a minimal issue noting that you have a security report without posting exploit details publicly, and a maintainer will follow up.

Please include the Scout version, steps to reproduce, and the affected component if known.
