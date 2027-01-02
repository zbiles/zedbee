# Python runtime release assets

Run `node scripts/pack-python-companion.mjs <archive-directory> <output-directory>` on macOS or Linux with tar and unzip available. Supply all six official Ruff 0.17.6 archives listed in `src/features/python/data/pins.json`. The script verifies the upstream archive and executable hashes, builds and verifies the pinned parser, and produces the parser, six platform executables, five license texts, and a redistribution notice. Upload every output file to the corresponding `v<version>` GitHub release. No npm companion packages are needed. Do not modify the output bytes after verification.

The runtime contains Ruff and the Lezer parser; the accompanying license texts must be distributed with the assets. Users enable the runtime with `zedbee python install` in each Git checkout. The builder does not publish or upload anything.
