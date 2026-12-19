'use strict';

/**
 * The one rule for the version of a plugin release, shared by the builder and
 * the verifier. The plugin repository is only ever built from a final release
 * of zn-gate: plugin-repo.yml refuses a pin that is not X.Y.Z, and
 * check-plugins.js requires the lock file to name an exact release. So a
 * pre-release such as 1.2.3-rc.1 is refused by both steps, with the same message.
 */

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

function isReleaseVersion(version) {
  return typeof version === 'string' && RELEASE_VERSION.test(version);
}

module.exports = { RELEASE_VERSION, isReleaseVersion };
