'use strict';

// Tests only. Loaded with node -r on Linux or macOS: the package then sees Windows (platform, path rules) and a small disk, the folder that
// ZN_TEST_DISK names, with one folder for each drive letter. ZN_TEST_WINDIR is the Windows folder, which the system also gives as
// \\?\GLOBALROOT\SystemRoot. A share is the folder unc/<host>/<share>. The package's own files are read as they are.
const fs = require('fs');
const os = require('os');
const Module = require('module');
const { win32 } = require('path');

const DISK = process.env.ZN_TEST_DISK;
const WINDIR = process.env.ZN_TEST_WINDIR;
const there = (p) => {
  if (typeof p !== 'string' || !/^(?:[\\/]{2}|[A-Za-z]:)/.test(p)) return p;
  // As Node.js does before it opens a path: the .. are taken out, and none climbs above a drive or a share.
  const s = win32.resolve(p).replace(/^\\\\[?.]\\GLOBALROOT\\SystemRoot(?=\\|$)/i, () => WINDIR).replace(/^\\\\[?.]\\(?=[a-z]:)/i, '').replace(/^\\\\[?.]\\UNC\\/i, '\\\\');
  if (/^\\\\[?.]\\/.test(s)) return DISK + '/none';
  return DISK + (s.startsWith('\\\\') ? '/unc' + s.slice(1) : '/' + s[0].toLowerCase() + s.slice(2)).replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
};
const back = (h) => {
  if (!h.startsWith(DISK + '/')) return h;
  const s = h.slice(DISK.length + 1).replace(/\//g, '\\');
  return s.startsWith('unc\\') ? '\\\\' + s.slice(4) : s[0].toUpperCase() + ':' + (s.slice(1) || '\\');
};
for (const name of ['accessSync', 'existsSync', 'lstatSync', 'openSync', 'readFileSync', 'readdirSync', 'statSync']) {
  const real = fs[name];
  fs[name] = function (p, ...rest) { return real.call(this, there(p), ...rest); };
}
const { readlinkSync, realpathSync } = fs;
fs.readlinkSync = (p, ...rest) => readlinkSync(there(p), ...rest); // a link holds the text a Windows link would
fs.realpathSync = (p, ...rest) => back(realpathSync(there(p), ...rest));
fs.realpathSync.native = (p, ...rest) => back(realpathSync.native(there(p), ...rest));

const say = (on, name, value) => Object.defineProperty(on, name, { value, configurable: true, writable: true });
say(process, 'execPath', 'C:\\node\\node.exe');
say(process, 'cwd', () => 'C:\\Users\\example\\app');
say(os, 'homedir', () => 'C:\\Users\\example');
say(os, 'tmpdir', () => 'C:\\Users\\example\\AppData\\Local\\Temp');
say(os, 'userInfo', () => ({ username: 'example', homedir: 'C:\\Users\\example', uid: -1, gid: -1, shell: null }));
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'path' || request === 'node:path' ? win32 : load.call(this, request, ...rest); };
say(process, 'platform', 'win32');
