'use strict';

// On Linux and WSL, /mnt/<letter> is a Windows drive: a recursive delete of the drive, its system folders or a Windows user
// folder is refused as the C:/ spelling is. Made-up commands, never run.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCommand } = require('../lib/destructive');

const BLOCK = ['rm -rf /mnt/c', 'rm -rf /mnt/c/', 'rm -rf /mnt/c/Windows', 'rm -rf /mnt/c/windows/system32', 'rm -rf "/mnt/d/Program Files"',
  'rm -rf "/mnt/c/Program Files (x86)"', 'rm -rf /mnt/c/ProgramData', 'rm -rf /mnt/c/Users', 'rm -rf /mnt/c/Users/w', 'rm -rf /mnt/c/Users/w/*'];
const ALLOW = ['rm -rf /mnt/c/Users/w/proj/build', 'rm -rf /mnt/c/tmp/x', 'rm -rf /mnt/c/Windows/Temp/x', 'rm -rf /mnt/cdrom', 'rm -rf /mnt/data/old'];

for (const c of BLOCK) test('refused: ' + c, () => assert.equal(checkCommand(c).verdict, 'block'));
for (const c of ALLOW) test('allowed: ' + c, () => assert.equal(checkCommand(c).verdict, 'allow'));
