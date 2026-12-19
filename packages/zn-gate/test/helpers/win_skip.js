'use strict';
/*
 * Reasons for the tests that cannot run on Windows. A test that is skipped on Windows gives one of these as its
 * skip reason, so the test report says why it did not run:
 *
 *   test('...', { skip: process.platform === 'win32' && WIN_SKIP.LINKS }, () => { ... });
 *
 * On Linux and macOS the expression is false and the test runs. The Windows job counts the skipped tests
 * (.github/windows-skip-baseline.txt); give every skip a reason: pick the cause that fits, or add one here.
 */

const WIN_SKIP = Object.freeze({
  LINKS: 'symbolic links need admin rights or developer mode on Windows',
  MODES: 'POSIX file modes and owners (0600, 0700, chmod); Windows uses ACLs',
  FIFO: 'no FIFOs (mkfifo) on Windows',
  SH: 'needs /bin/sh and POSIX shell scripts; the Windows hooks run through PowerShell, covered by the Windows tests',
  FILES: 'POSIX file modes and links that Windows does not have',
  POSIX_PATHS: 'relies on POSIX paths and PATH lookup (/bin, /tmp, a ":" separator) that work differently on Windows',
  ERRNO: 'POSIX error codes (ENOTDIR, EISDIR) that Windows reports differently',
  OPEN_FILES: 'Windows cannot rename or delete a file that is open',
  FILENAMES: 'Windows file names cannot hold a newline',
  SIGNALS: 'POSIX signals (SIGTERM) are not delivered to a process on Windows',
  SOCKETS: 'the test server listens on a Unix domain socket; the Windows vault uses a named pipe',
  LINUX_ONLY: 'needs Linux (reads /proc)',
  ENV_EXTRA: 'on Windows Node.js adds SYSTEMROOT to the environment of a child process',
  OFF_WINDOWS: 'covers the code path used off Windows; Windows takes a different branch, covered by the Windows tests',
});

module.exports = { WIN_SKIP };
