'use strict';

/**
 * The text of a file attached to a message, read the way OpenCode 2.x reads it right after its prompt hook (session/prompt.ts, 2.6.1): a
 * file: address is read from the disk, a data: address holds the bytes, a folder is sent as the list of the names in it, and nothing over
 * 20 MB is taken. What zn cannot read as text is refused, except an image: it is sent as it is.
 */
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { leadsFar, farPlace } = require('../broker/files');

const MAX_BYTES = 20 * 1024 * 1024;

/** The bytes as text, or null when they are not UTF-8 text. */
function textOf(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch (_) { return null; }
}

/** PNG, JPEG, GIF, WebP, BMP, HEIC and AVIF, by their first bytes: the name and the declared type can say anything. */
function isImage(b) {
  const at = (i, s) => b.toString('latin1', i, i + s.length) === s;
  return at(0, '\x89PNG\r\n\x1a\n') || at(0, '\xff\xd8\xff') || at(0, 'GIF87a') || at(0, 'GIF89a') || (at(0, 'RIFF') && at(8, 'WEBP')) ||
    // "BM" alone could start any file: a BMP also has four zero bytes and the size of its second header.
    (at(0, 'BM') && b.length > 18 && b.readUInt32LE(6) === 0 && [12, 40, 52, 56, 64, 108, 124].includes(b.readUInt32LE(14))) ||
    (at(4, 'ftyp') && /^(?:hei[cxms]|he[iv]c|mif1|msf1|avi[fs])$/.test(b.toString('latin1', 8, 12)));
}

function dataBytes(uri) {
  const comma = uri.indexOf(',');
  if (comma === -1) return null;
  const payload = uri.slice(comma + 1);
  if (!uri.slice(5, comma).split(';').some((x) => x.toLowerCase() === 'base64')) {
    try { return Buffer.from(decodeURIComponent(payload)); } catch (_) { return null; }
  }
  const bytes = Buffer.from(payload, 'base64');
  return bytes.toString('base64') === payload ? bytes : null; // OpenCode refuses any other spelling too
}

/** What OpenCode sends for a folder: the names in it, one per line, folders first and with a slash at the end. The names of links are read too. */
function namesIn(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, folder: e.isDirectory() }));
  entries.sort((a, b) => (a.folder === b.folder ? a.name.localeCompare(b.name) : a.folder ? -1 : 1));
  return entries.map((e) => e.name + (e.folder ? path.sep : '')).join('\n');
}

/**
 * {denied} with the message of the rule that refuses the file, {problem} with the reason zn cannot check it, or {text} (empty for an image;
 * for a folder, the names in it, and then `folder` is set). `denialOf(path)` is the check of a file the agent reads.
 */
function openAttachment(uri, denialOf) {
  if (typeof uri !== 'string' || !uri) return { problem: 'it has no address' };
  let bytes;
  if (uri.startsWith('data:')) {
    bytes = dataBytes(uri);
    if (!bytes) return { problem: 'its data address cannot be read' };
  } else {
    let file;
    try {
      const url = new URL(uri);
      if (url.protocol !== 'file:') return { problem: 'zn cannot read an address that starts with ' + url.protocol };
      url.search = '';
      url.hash = '';
      file = fileURLToPath(url);
    } catch (_) { return { problem: 'its address cannot be read' }; }
    const denied = denialOf(file);
    if (denied) return { denied };
    // Looking it up could open a connection, or wait for a computer that does not answer. A share the session works in is read.
    const far = leadsFar(file);
    if (far !== null) return { problem: 'it is on ' + farPlace(far) + ', where zn does not look files up' };
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return { text: namesIn(file), folder: true };
      if (!st.isFile()) return { problem: 'it is not a regular file' };
      if (st.size > MAX_BYTES) return { problem: 'it is larger than 20 MB' };
      bytes = fs.readFileSync(file);
    } catch (_) { return { problem: 'the file or folder cannot be read' }; }
  }
  if (bytes.length > MAX_BYTES) return { problem: 'it is larger than 20 MB' };
  const text = textOf(bytes);
  if (text !== null) return { text };
  return isImage(bytes) ? { text: '' } : { problem: 'it is neither text nor an image (a PDF, an archive or another binary file)' };
}

module.exports = { openAttachment, MAX_BYTES };
