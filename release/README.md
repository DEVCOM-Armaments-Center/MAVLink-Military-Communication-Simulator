# Vendored MAVLink-M release files

**A rehearsal build, not an official release.** No MAVLink-M release has been published.
These files come from the dialect repository's own release scripts, unmodified, run
locally on 2026-12-17 against mavlink-military commit
`6375c3447c08ee41efc4803d4533af6d64478c8c` with a local-only `v0.0.0` tag. The version
`0.0.0` is made up. Replace these files with a published release when one exists.

| File | Used for |
| --- | --- |
| `mavlink-m-0.0.0-wire.json` | Message IDs, `CRC_EXTRA` and lengths the library is checked against |
| `mavlink-m-0.0.0-manifest.json` | Release version, commit and the mavlink and pymavlink pins |
| `mavlink-m-0.0.0-definitions.tar.gz` | The dialect definitions |
| `SHA256SUMS` | The package's checksums; CI checks the files above against it |
| `payloads.schema.json` | The catalogue schema a Catalogue Payload Manager's catalogue is validated against. Not in the release package, so not in `SHA256SUMS`: copied unmodified from `component_metadata/` at the same dialect commit |

`SHA256SUMS` lists the whole package; files not needed here are left out, so check with
`sha256sum --check --ignore-missing SHA256SUMS`.
