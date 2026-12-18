// The vendored dialect release (release/): the one place that names its version and files.
import manifest from '../release/mavlink-m-0.0.0-manifest.json' with { type: 'json' };
import wire from '../release/mavlink-m-0.0.0-wire.json' with { type: 'json' };

export { manifest, wire };
/** The release version; the file names above carry it, and scripts/check-scenarios.mjs checks they agree. */
export const RELEASE_VERSION = manifest.version;
export const MANIFEST_FILE = `mavlink-m-${RELEASE_VERSION}-manifest.json`;
/** SHA-256 of the pinned release's definition manifest; scripts/check-scenarios.mjs checks it against release/SHA256SUMS. */
export const MANIFEST_SHA256 = '7ba195ef2d92d26d5f095de342a1911dcc02099f77bf90485ac5ff8bf8f49d30';
