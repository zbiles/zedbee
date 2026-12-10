# Zedbee Python companion

Install the optional companion alongside Zedbee: `npm install --save-dev zedbee-python@<matching-beta-version>`. npm selects one native package for the current platform; do not omit optional dependencies. Zedbee verifies the bundled parser and the Ruff executable against pinned SHA-256 digests before use. No download occurs during a scan and no Python interpreter is required.

Ruff 0.17.6 is distributed from its [official release](https://github.com/astral-sh/ruff/releases/tag/0.17.6) under MIT. The companion includes the MIT-licensed Lezer Python parser 1.1.21, Lezer common 1.5.7, Lezer LR 1.4.13, and Lezer highlight 1.2.5; license texts are included. Supported platforms: macOS x64 and arm64, Linux GNU libc x64 and arm64, and Windows x64 and arm64. Linux musl is not supported.

## Prepare local release artifacts

Obtain the six official Ruff 0.17.6 archives named in `scripts/pack-python-companion.mjs` from the release above. Run `node scripts/pack-python-companion.mjs <archive-directory> <output-directory>`. The script verifies pinned upstream archive and extracted executable hashes, then creates six platform tarballs and one companion tarball without publishing. Publish all six platform packages before the companion. The packer derives the companion and platform package versions from the core package metadata; use a matching beta version or the appropriate npm distribution tag when installing. The packer builds the parser from pinned development inputs and verifies its digest against the shared integrity manifest. Run the packer on macOS or Linux with `tar` and `unzip` available; its output supports Windows runtime installs.

For offline local testing, install the companion tarball together with the matching platform tarball in one npm command, for example: `npm install --offline --save-dev /path/zedbee-python-0.1.0-beta.24.tgz /path/zedbee-python-darwin-arm64-0.1.0-beta.24.tgz`. Include the packed Zedbee tarball in the same command when testing the CLI. These are local release artifacts; no registry publication is performed by the packer.
