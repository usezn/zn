'use strict';
// Test preload: makes process.cwd() fail the way it does after the folder was deleted (ENOENT, syscall uv_cwd, no path).
const err = Object.assign(new Error('ENOENT: no such file or directory, uv_cwd'), { code: 'ENOENT', errno: -2, syscall: 'uv_cwd' });
process.cwd = () => { throw err; };
