'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { symbolsEnabled, windowsConsoleDrawsSymbols } = require('../lib/term');

const tty = { isTTY: true };
const win = (codePage) => ({ platform: 'win32', codePage });

test('windows: legacy code pages keep the ASCII fallback', () => {
  assert.strictEqual(symbolsEnabled({}, tty, win(437)), false);
  assert.strictEqual(symbolsEnabled({}, tty, win(850)), false);
  assert.strictEqual(symbolsEnabled({}, tty, win(() => null)), false);
});

test('windows: Windows Terminal, VS Code terminal and code page 65001 get symbols', () => {
  assert.strictEqual(symbolsEnabled({ WT_SESSION: 'abc' }, tty, win(437)), true);
  assert.strictEqual(symbolsEnabled({ TERM_PROGRAM: 'vscode' }, tty, win(437)), true);
  assert.strictEqual(symbolsEnabled({}, tty, win(65001)), true);
});

test('windows: the code page is not read when the environment already answers', () => {
  const boom = () => { throw new Error('must not be called'); };
  assert.strictEqual(windowsConsoleDrawsSymbols({ WT_SESSION: '1' }, boom), true);
});

test('windows: NO_COLOR, CI and pipes still turn symbols off', () => {
  assert.strictEqual(symbolsEnabled({ WT_SESSION: '1', NO_COLOR: '1' }, tty, win(65001)), false);
  assert.strictEqual(symbolsEnabled({ WT_SESSION: '1', CI: 'true' }, tty, win(65001)), false);
  assert.strictEqual(symbolsEnabled({ WT_SESSION: '1' }, { isTTY: false }, win(65001)), false);
});

test('other platforms: unchanged, no code page needed', () => {
  const boom = () => { throw new Error('must not be called'); };
  assert.strictEqual(symbolsEnabled({}, tty, { platform: 'linux', codePage: boom }), true);
  assert.strictEqual(symbolsEnabled({}, tty, { platform: 'darwin', codePage: boom }), true);
});
