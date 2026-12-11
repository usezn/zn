'use strict';

const os = require('os');

// Windows spellings of a drive path, mapped to the drive form before a policy classifies it.
// Git Bash (/c/...), Cygwin (/cygdrive/c/...), WSL (/mnt/c/...), a doubled slash (//c/...), the
// extended-length and device prefixes (\\?\C:\..., \\.\C:\...), the object-manager prefix (\??\C:\...), the UNC
// administrative share (\\localhost\c$\...)
// all name the same place as C:\... . Python's zn_gate/win_path.py applies the same mapping (keep them in step).
// The administrative share names the drive only when its host is this machine: localhost, any 127.x.y.z address, the
// machine's own name (os.hostname() or COMPUTERNAME, in any case) and ::1 in the form Windows uses for an IPv6 address
// in a UNC path (":" written as "-", an optional zone written as "s" and its name, then ".ipv6-literal.net"). A share on
// another machine is left as written.

// Maps one spelling to `X:` plus the rest. unresolved is true for a device or volume path that does not name a drive
// (\\?\Volume{...}\, \\.\PhysicalDrive0): what it names cannot be read from the text, so a caller must refuse it.
// A device path starts with two separators. One separator is read as a device before `?` (a shell that unquotes
// \\?\C:\x leaves \?\C:\x) and before `.` followed by a device name; `/./src` and `\.\x` are ordinary paths.
// The object-manager prefix \??\ is read like \\?\: \??\C:\x is C:\x and \??\UNC\... is a share.
// A single-separator dot prefix is a device only when a device name follows (\.\PhysicalDrive0, /./pipe/x); \.\x and /./src are not.
const DEVICE_NAMES = String.raw`(?:(?:PhysicalDrive|Harddisk|CdRom|Tape|COM|LPT)\d+|Volume\{|(?:GLOBALROOT|pipe|mailslot|CON|PRN|AUX|NUL)(?=[\\/]|$))`;
const DEVICE_RE = new RegExp(String.raw`^(?:[\\/]{1,2}\?\??|[\\/]{2}\.|[\\/]{1,2}\.(?=[\\/]` + DEVICE_NAMES + String.raw`))[\\/]`, 'i');
const DEVICE_DRIVE_RE = /^(?:[\\/]{1,2}\?\??|[\\/]{2}\.)[\\/](?:UNC[\\/]([^\\/]+)[\\/]([A-Za-z])\$|([A-Za-z]:))(?=[\\/]|$)/i;
const PLAIN_DEVICE_RE = /^(?:[\\/]{2}[?.]|[\\/]\?\?)[\\/](?:CON|PRN|AUX|NUL)$/i;
const ADMIN_SHARE_RE = /^[\\/]{1,2}([^\\/]+)[\\/]([A-Za-z])\$(?=[\\/]|$)/i;
const LOOPBACK_V4_RE = /^127(?:\.\d{1,3}){3}$/;
const IPV6_LITERAL_RE = /^([0-9a-f-]+)(?:s[0-9a-z]+)?\.ipv6-literal\.net$/i;

function loopbackV6(a) {
  try { return new URL('http://[' + a + ']/').hostname === '[::1]'; } catch (_) { return false; }
}

// Whether a share host is this machine. env holds COMPUTERNAME (process.env when not given).
function isThisMachine(host, env) {
  const h = String(host).toLowerCase();
  if (h === 'localhost' || LOOPBACK_V4_RE.test(h)) return true;
  const v6 = IPV6_LITERAL_RE.exec(h);
  if (v6) return loopbackV6(v6[1].replace(/-/g, ':'));
  let own = '';
  try { own = os.hostname(); } catch (_) { own = ''; }
  const names = [own, (env || process.env || {}).COMPUTERNAME];
  return names.some((n) => typeof n === 'string' && n !== '' && n.toLowerCase() === h);
}
const DOUBLE_LETTER_RE = /^[\\/]{2}([A-Za-z])(?=[\\/]|$)/;
const MOUNT_RE = /^[\\/](?:cygdrive|mnt)[\\/]([A-Za-z])(?=[\\/]|$)/i;
const MSYS_RE = /^[\\/]([A-Za-z])(?=[\\/]|$)/;

// A bare drive (/c, //c, \\localhost\c$) names the drive root, not the current folder of that drive: `X:` becomes `X:/`.
function withRoot(drive, rest) {
  return { text: drive + (rest === '' ? '/' : rest), unresolved: false };
}

function normalizeWin32Spelling(text, env) {
  if (typeof text !== 'string' || !text) return { text, unresolved: false };
  if (DEVICE_RE.test(text)) {
    const m = DEVICE_DRIVE_RE.exec(text);
    // A share on another machine names no local drive: unresolved, as any device path that names no drive.
    const local = m && (!m[1] || isThisMachine(m[1], env));
    // The console and null devices (\\.\NUL) hold no data and name no volume: not a path to refuse.
    if (!local) return { text, unresolved: !PLAIN_DEVICE_RE.test(text) };
    const letter = m[2] ? m[2] + ':' : m[3];
    return withRoot(letter, text.slice(m[0].length));
  }
  const share = ADMIN_SHARE_RE.exec(text);
  if (share && isThisMachine(share[1], env)) return withRoot(share[2] + ':', text.slice(share[0].length));
  for (const re of [DOUBLE_LETTER_RE, MOUNT_RE, MSYS_RE]) {
    const m = re.exec(text);
    if (m) return withRoot(m[1] + ':', text.slice(m[0].length));
  }
  return { text, unresolved: false };
}

// The segments after the drive lose their stream suffix (`dir::$INDEX_ALLOCATION`, `file:stream`) and the trailing
// dots and spaces Windows drops from a name. A name made only of dots is kept.
function dropStreamsAndDots(text) {
  const parts = String(text).split(/([\\/]+)/);
  return parts.map((seg, i) => {
    if (i % 2 === 1 || /^[A-Za-z]:$/.test(seg)) return seg;
    let s = seg;
    if (i === 0 && /^[A-Za-z]:/.test(s)) s = s.slice(0, 2) + s.slice(2).replace(/:.*$/, '');
    else if (!(i === 0 && /^\$(?:env:)?[A-Za-z_][A-Za-z0-9_]*[*?]*$/i.test(s))) s = s.replace(/:.*$/, ''); // $env:USERPROFILE is a variable, not a stream
    if (/^\.*$/.test(s)) return s;
    return s.replace(/[. ]+$/, '');
  }).join('');
}

module.exports = { normalizeWin32Spelling, dropStreamsAndDots, isThisMachine };
