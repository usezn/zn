#!/usr/bin/env node
// Checks that the public facts in .github/public-facts.json say the same thing in every file of this
// repository that states them: the release version (package manifests, plugin manifests, MCP Registry
// files, and every pinned zn-gate@X.Y.Z / vX.Y.Z reference in the docs), the agents with hooks, the
// license and the install command. Prints one line per difference and exits 1 if there is any.
//
//   node .github/scripts/check-public-facts.mjs [repo root]
//
// A release changes the version in public-facts.json in the same pull request as the manifests.
//
// It also checks the `zn-gate status` samples in the Markdown files. A line such as
// `Rules Version   : 2026-10-28.1 (scrub 2026-10-24.1, audit 2026-10-23.8)` must show the rule versions
// (RULES_VERSION, SCRUB_RULES_VERSION and AUDIT_RULES_VERSION in packages/zn-gate/lib) of the release the sample
// names in its `Package Version` line: the constants at the tag vX.Y.Z when that tag exists, and the constants in
// the code otherwise (a release being prepared, or a sample without a Package Version line).
//
// While version.value is a pre-release (1.14.0-rc.1): the Python files ("python": true) carry the PyPI
// form (1.14.0rc1), and the pins in the docs and the {minor} of the text facts follow docsVersion, the
// last final release, because the docs keep telling people to install that one. The examples pin what
// is already published (examplesVersion): they move only after a release is on npm and PyPI.
import { readFileSync, realpathSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pinned references to a release in the docs and plugin manifests.
export const PIN_PATTERNS = [
  /zn-gate@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g,
  /usezn\/zn@v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g,
  /usezn\/zn#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g,
  /--ref v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g,
  /\/(?:blob|tree)\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?=[/"'\s)#]|$)/g,
  // The version in prose: "installs zn-gate 1.6.0", "zn-gate **1.6.0**", "exactly version 1.6.0", "the `v1.6.0` tag".
  /zn-gate \*{0,2}(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/g,
  /exactly version (\d+\.\d+\.\d+)/g,
  /`v(\d+\.\d+\.\d+)` tag/g,
];

/** Semver order for X.Y.Z[-pre]: a prerelease sorts before its release. Returns null when either is malformed. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v));
    return m && { n: [+m[1], +m[2], +m[3]], pre: m[4] === undefined ? null : m[4].split('.') };
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (!x.pre || !y.pre) return x.pre === y.pre ? 0 : x.pre ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** A version in the form PyPI uses: 1.14.0-rc.1 -> 1.14.0rc1 (alpha -> a, beta -> b). Finals are unchanged. */
export function pyVersion(v) {
  const m = /^(\d+\.\d+\.\d+)-(alpha|beta|rc)\.(\d+)$/.exec(String(v));
  return m ? m[1] + { alpha: 'a', beta: 'b', rc: 'rc' }[m[2]] + m[3] : v;
}

/** True for a pre-release such as 1.14.0-rc.1. */
export function isPrerelease(v) {
  return /^\d+\.\d+\.\d+-/.test(String(v));
}

/**
 * The release listed just before `version` in CHANGELOG.md (its predecessor), or null when there is none
 * or CHANGELOG.md cannot be read.
 */
export function previousRelease(read, version) {
  let text;
  try { text = read('CHANGELOG.md'); } catch { return null; }
  if (typeof text !== 'string') return null;
  const heads = [...text.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
  const i = heads.indexOf(version);
  return i >= 0 && i + 1 < heads.length ? heads[i + 1] : null;
}

/** Value at a dotted path ("packages.0.version") of a parsed JSON document. */
export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[/^\d+$/.test(k) ? Number(k) : k]), obj);
}

/** Files whose pinned references are checked: tracked Markdown and JSON, minus the excluded prefixes. */

export function pinnedFiles(all, exclude) {
  return all.filter((f) => /\.(md|json)$/.test(f) && !exclude.some((p) => f === p || f.startsWith(p)));
}

// A pin of the Action by commit sha with its release in a comment: `uses: usezn/zn@<40-hex> # vX.Y.Z`. The Action
// workflow files (YAML) carry these, so they are read too. The version comment is checked like the other pins.
// GitHub resolves a commit id in either case, so the hex is matched case-insensitively and compared in lower case.
export const SHA_PIN = /usezn\/zn@([0-9a-fA-F]{40})[ \t]+#[ \t]*v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?![0-9A-Za-z.-])/g;

/** Files whose Action sha pins are checked: tracked Markdown, JSON and YAML, minus the excluded prefixes. */
export function shaPinnedFiles(all, exclude) {
  return all.filter((f) => /\.(md|json|ya?ml)$/.test(f) && !exclude.some((p) => f === p || f.startsWith(p)));
}

/** Public surfaces where a plugin marketplace is added: every `marketplace add usezn/zn` there must name the plugin tag plugin-v<pluginVersion>. */
export function marketplaceFiles(all) {
  return all.filter((f) => /\.md$/.test(f) && (f === 'README.md' || /^packages\/[^/]+\/README\.md$/.test(f) || /^plugins\/.*README\.md$/.test(f) || f.startsWith('docs/')));
}
// The short form and the URL form (with or without .git); `usezn/zn-other` is another repository.
const MARKETPLACE_ADD = /marketplace add (?:https:\/\/github\.com\/)?usezn\/zn(?:\.git)?(?![\w/.-])(#\S*|\s+--ref\s+\S*)?/g;

/**
 * All differences between the facts and the files, as readable lines (empty = consistent).
 * read(file) returns the text of a file of the repository, or throws when it does not exist.
 * With options.pluginWarnings (an array), differences in the plugin pin (pluginVersion) that only
 * show the plugin one step behind the release being prepared go there instead of into the result:
 * a release pull request is opened before the plugin can be pinned. The plugin files must still
 * agree with each other (a half-done pin fails), and any other plugin value still fails.
 */
export function check(facts, files, read, options = {}) {
  const errors = [];
  const pluginErrors = Array.isArray(options.pluginWarnings) ? options.pluginWarnings : errors;
  const text = (f) => {
    try {
      return read(f);
    } catch {
      errors.push(`${f}: file not found (listed in public-facts.json)`);
      return null;
    }
  };
  const json = (f) => {
    const s = text(f);
    if (s === null) return undefined;
    try {
      return JSON.parse(s);
    } catch {
      errors.push(`${f}: not valid JSON`);
      return undefined;
    }
  };

  // The version a file entry states (null when its file is missing, already reported).
  const stated = (v) => {
    if (v.json) return getPath(json(v.file), v.json);
    const s = text(v.file);
    if (s === null) return null;
    const m = s.match(new RegExp(v.regex, 'm'));
    return m ? m[1] : undefined;
  };

  const version = facts.version.value;
  for (const v of facts.version.files) {
    const got = stated(v);
    if (got === null) continue;
    const want = v.python ? pyVersion(version) : version;
    if (got !== want) errors.push(`${v.file}${v.json ? ` (${v.json})` : ''}: version ${got ?? 'not found'}, public-facts.json says ${want}`);
  }

  // The examples pin a published release, checked against examplesVersion (requirements in the PyPI form).
  const examples = facts.examplesVersion;
  if (examples) {
    for (const v of examples.files || []) {
      const got = stated(v);
      if (got === null) continue;
      const want = v.python ? pyVersion(examples.value) : examples.value;
      if (got !== want) errors.push(`${v.file}${v.json ? ` (${v.json})` : ''}: version ${got ?? 'not found'}, public-facts.json examplesVersion says ${want}`);
    }
  }

  // The docs follow the release, or the last final one while the release is a pre-release.
  let docs = version;
  let docsLabel = '';
  if (isPrerelease(version)) {
    if (facts.docsVersion && facts.docsVersion.value) {
      docs = facts.docsVersion.value;
      docsLabel = ' docsVersion';
    } else {
      errors.push(`public-facts.json: version ${version} is a pre-release, so docsVersion (the last final release, which the docs pin) is required`);
    }
  }

  // Versions the docs state outside a pin (the rev of the pre-commit example) follow the docs version too.
  for (const v of (facts.docsVersion && facts.docsVersion.files) || []) {
    const got = stated(v);
    if (got === null) continue;
    if (got !== docs) errors.push(`${v.file}: version ${got ?? 'not found'}, public-facts.json${docsLabel || ' version'} says ${docs}`);
  }

  // examplesVersion is the zn-gate version the examples pin, checked when version is a final X.Y.Z (on a
  // pre-release nothing is checked):
  // - an older X.Y (minor line) is an error: a final X.Y.0 needs examples on X.Y.0-rc.N or X.Y.0, which are moved
  //   once the release candidate is on npm and PyPI;
  // - the same X.Y with a lower patch is a warning (an out-of-cycle patch has no release candidate to pin);
  // - a final examplesVersion ahead of version is an error. A pre-release examplesVersion is never "ahead": the
  //   development branch keeps version on the last final while its examples may pin the published candidate.
  const exampleVersion = facts.examplesVersion && facts.examplesVersion.value;
  if (exampleVersion && /^\d+\.\d+\.\d+$/.test(version)) {
    const base = (v) => String(v).replace(/-.*$/, '');
    const minor = (v) => base(v).split('.').slice(0, 2).join('.') + '.0';
    const cmp = compareVersions(base(exampleVersion), base(version));
    const cmpMinor = cmp === null ? null : compareVersions(minor(exampleVersion), minor(version));
    // lastPublished (optional) is the release on npm and PyPI now: examples may stay on it while the next release is cut.
    const lastPublished = facts.examplesVersion.lastPublished;
    // It only counts when it is the release published just before version. options.publishedVersions is the list npm
    // serves (`npm view zn-gate versions --json`, immutable, so a pull request cannot move it): lastPublished must be
    // the highest final release strictly lower than version, or version itself once it is published (the examples
    // have not moved yet). null (registry unreachable) fails closed when options.requirePublished is set (CI).
    // Without the list (undefined, or null outside CI) the release listed just before version in CHANGELOG.md is the
    // offline fallback.
    const candidate = Boolean(lastPublished) && !isPrerelease(exampleVersion)
      && compareVersions(base(exampleVersion), base(lastPublished)) === 0;
    let onLastPublished = false;
    if (candidate) {
      const versions = options.publishedVersions;
      if (Array.isArray(versions)) {
        const lower = versions.filter((v) => !isPrerelease(v) && compareVersions(v, version) === -1).sort(compareVersions);
        const previous = lower.length ? lower[lower.length - 1] : null;
        onLastPublished = lastPublished === previous || (lastPublished === version && versions.includes(version));
        if (!onLastPublished && cmpMinor < 0) errors.push(`public-facts.json: examplesVersion.lastPublished ${lastPublished} is not the release published on npm just before ${version} (${previous ?? 'none'})`);
      } else if (versions === null && options.requirePublished) {
        if (cmpMinor < 0) errors.push(`public-facts.json: examplesVersion.lastPublished ${lastPublished} could not be checked against npm (registry unreachable)`);
      } else {
        onLastPublished = previousRelease(read, version) === lastPublished;
      }
    }
    if (cmp === null) errors.push(`public-facts.json: examplesVersion ${exampleVersion} is not a version (X.Y.Z)`);
    else if (cmpMinor < 0 && !onLastPublished) errors.push(`public-facts.json: examplesVersion ${exampleVersion} is on an older release line than version ${version}: pin the examples to ${version} (or its published release candidate)`);
    else if (cmp > 0 && !isPrerelease(exampleVersion)) errors.push(`public-facts.json: examplesVersion ${exampleVersion} is ahead of version ${version}`);
    else if (cmp < 0 && cmpMinor === 0 && Array.isArray(options.warnings)) options.warnings.push(`examplesVersion ${exampleVersion} is behind the final release ${version}: pin the examples to ${version} once it is published on npm and PyPI`);
  }

  const allowed = new Set((facts.version.allowPins || []).map((a) => `${a.file}\0${a.pin}`));
  for (const f of pinnedFiles(files, facts.version.pinsExclude || [])) {
    const s = text(f);
    if (s === null) continue;
    for (const re of PIN_PATTERNS) {
      for (const m of s.matchAll(re)) {
        if (m[1] === docs || allowed.has(`${f}\0${m[0]}`)) continue;
        const line = s.slice(0, m.index).split('\n').length;
        errors.push(`${f}:${line}: pins ${m[0]}, public-facts.json${docsLabel} says ${docs}`);
      }
    }
  }

  // Action pins by commit sha: the version comment must be the docs version, and each version must be pinned to one
  // commit everywhere (a second sha for the same version means one of the pins was not moved).
  const shaByVersion = new Map(); // version -> Map(sha -> [file:line, ...])
  for (const f of shaPinnedFiles(files, facts.version.pinsExclude || [])) {
    const s = text(f);
    if (s === null) continue;
    for (const m of s.matchAll(SHA_PIN)) {
      const [, rawSha, ver] = m;
      const sha = rawSha.toLowerCase();
      const line = s.slice(0, m.index).split('\n').length;
      const where = `${f}:${line}`;
      if (!shaByVersion.has(ver)) shaByVersion.set(ver, new Map());
      const bySha = shaByVersion.get(ver);
      if (!bySha.has(sha)) bySha.set(sha, []);
      bySha.get(sha).push(where);
      if (ver !== docs && !allowed.has(`${f}\0${m[0]}`)) errors.push(`${where}: pins ${m[0]}, public-facts.json${docsLabel} says ${docs}`);
    }
  }
  for (const [ver, bySha] of shaByVersion) {
    if (bySha.size > 1) {
      const parts = [...bySha].map(([sha, wheres]) => `${sha} (${wheres.join(', ')})`);
      errors.push(`usezn/zn is pinned to v${ver} by ${bySha.size} different commits: ${parts.join('; ')}`);
    }
  }

  // Every command that adds the plugin marketplace names the plugin tag plugin-v<pluginVersion>: Claude Code takes it
  // with `#` (usezn/zn#plugin-vX.Y.Z) and Codex with `--ref` (usezn/zn --ref plugin-vX.Y.Z). The pin is committed after
  // npm publishes a release, so the release tag vX.Y.Z holds the pin of the previous release, and an untagged add or a
  // moving ref follows a branch that can change after the docs are read. The plugin tag is created on the pin commit once
  // it is merged into main and never moves. Refused: the untagged form, a release tag, a moving ref, another version, a
  // placeholder, and the other agent's form.
  const pluginTag = 'plugin-v' + (facts.pluginVersion ? facts.pluginVersion.value : docs);
  for (const f of marketplaceFiles(files)) {
    const s = text(f);
    if (s === null) continue;
    for (const m of s.matchAll(MARKETPLACE_ADD)) {
      const line = s.slice(0, m.index).split('\n').length;
      const codex = /\bcodex\s+plugins?\s+$/.test(s.slice(s.lastIndexOf('\n', m.index) + 1, m.index));
      const fix = codex ? `use usezn/zn --ref ${pluginTag} (Codex)` : `use usezn/zn#${pluginTag} (Claude Code)`;
      if (!m[1]) {
        errors.push(`${f}:${line}: "${m[0].trim()}" names no plugin tag: ${fix}`);
        continue;
      }
      const viaRef = !m[1].startsWith('#');
      const ref = m[1].replace(/^#|^\s+--ref\s+/, '').replace(/[`'")\],;].*$/s, '').replace(/[.*]+$/, '');
      if (ref !== pluginTag) errors.push(`${f}:${line}: "${m[0].trim()}" names the ref "${ref}", which is not the plugin tag ${pluginTag}: ${fix}`);
      else if (viaRef !== codex) errors.push(`${f}:${line}: "${m[0].trim()}" passes the tag with ${viaRef ? '--ref' : '#'}, but ${codex ? 'Codex takes --ref' : 'Claude Code takes #'}: ${fix}`);
    }
  }

  // The agent plugin follows the release one step later (pinned after npm publishes it): its files and
  // the pins under its folders are checked against pluginVersion instead of the release version.
  const plugin = facts.pluginVersion;
  if (plugin) {
    const pending = pluginErrors !== errors;
    // Only the plugin lagging the release: one of the two values is the release version.
    const lag = (got) => (pending && (got === version || plugin.value === version) ? pluginErrors : errors);
    const seen = new Set();
    for (const v of plugin.files || []) {
      let got;
      if (v.json) got = getPath(json(v.file), v.json);
      else {
        const s = text(v.file);
        if (s === null) continue;
        const m = s.match(new RegExp(v.regex, 'm'));
        got = m ? m[1] : undefined;
      }
      seen.add(String(got));
      if (got !== plugin.value) lag(got).push(`${v.file}${v.json ? ` (${v.json})` : ''}: version ${got ?? 'not found'}, public-facts.json pluginVersion says ${plugin.value}`);
    }
    if (pending && seen.size > 1) errors.push(`plugin manifests disagree on the version (${[...seen].sort().join(', ')}): pin the plugin in one commit with plugins/tools/pin-release.js`);
    const prefixes = plugin.pins || [];
    for (const f of files.filter((x) => /\.(md|json)$/.test(x) && prefixes.some((p) => x.startsWith(p)) && !/package-lock\.json$/.test(x))) {
      const s = text(f);
      if (s === null) continue;
      for (const re of PIN_PATTERNS) {
        for (const m of s.matchAll(re)) {
          if (m[1] === plugin.value || allowed.has(`${f}\0${m[0]}`)) continue;
          const line = s.slice(0, m.index).split('\n').length;
          lag(m[1]).push(`${f}:${line}: pins ${m[0]}, public-facts.json pluginVersion says ${plugin.value}`);
        }
      }
    }
  }

  // {minor} in a text fact is the release line of the docs version (1.10.0 -> 1.10), so SECURITY.md follows each
  // final release and keeps the current line during a pre-release.
  const minor = docs.split('.').slice(0, 2).join('.');
  const expand = (p) => p.replaceAll('{minor}', minor);
  // Runs of spaces and tabs compare as one space, so re-padding a Markdown table does not break a fact.
  const ws = (x) => x.replace(/[ \t]+/g, ' ');
  for (const fact of facts.text || []) {
    for (const f of fact.files) {
      const s = text(f);
      if (s === null) continue;
      for (const p of (fact.must || []).map(expand)) if (!ws(s).includes(ws(p))) errors.push(`${f}: does not say "${p}" (${fact.id})`);
      for (const p of (fact.forbid || []).map(expand)) if (ws(s).includes(ws(p))) errors.push(`${f}: says "${p}" (${fact.id})`);
    }
  }

  for (const fact of facts.fields || []) {
    if (fact.maxLength && fact.value.length > fact.maxLength) errors.push(`${fact.id}: ${fact.value.length} characters, over the ${fact.maxLength} the registry shows`);
    for (const { file, json: path, regex } of fact.files) {
      let got;
      if (path) got = getPath(json(file), path);
      else {
        const s = text(file);
        if (s === null) continue;
        const m = s.match(new RegExp(regex, 'm'));
        got = m ? m[1] : undefined;
      }
      if (got !== fact.value) errors.push(`${file}${path ? ` (${path})` : ''}: ${fact.id} is ${got ?? 'not found'}, public-facts.json says ${fact.value}`);
    }
  }
  return errors;
}

// The three rule versions that `zn-gate status` prints, and where the code keeps each one.
export const RULE_VERSION_SOURCES = [
  { name: 'rules', file: 'packages/zn-gate/lib/rules.js', constant: 'RULES_VERSION' },
  { name: 'scrub', file: 'packages/zn-gate/lib/scrub/patterns.js', constant: 'SCRUB_RULES_VERSION' },
  { name: 'audit', file: 'packages/zn-gate/lib/audit/rules.js', constant: 'AUDIT_RULES_VERSION' },
];
const STATUS_SAMPLE = /Rules Version\s*:\s*(\S+) \(scrub (\S+), audit (\S+)\)/;

/** The rule versions in the code: { rules, scrub, audit }. A missing constant is reported in errors. */
export function codeRuleVersions(read, errors) {
  const out = {};
  for (const s of RULE_VERSION_SOURCES) {
    let text = null;
    try { text = read(s.file); } catch { /* reported below */ }
    const m = text && text.match(new RegExp(`\\b${s.constant}\\s*=\\s*['"]([^'"]+)['"]`));
    if (m) out[s.name] = m[1];
    else errors.push(`${s.file}: ${s.constant} not found (the status samples in the docs are compared with it)`);
  }
  return out;
}

const PACKAGE_VERSION = /Package Version\s*:\s*(\S+)/;
const fmt = (v) => `${v.rules} (scrub ${v.scrub}, audit ${v.audit})`;

/**
 * Errors for every `zn-gate status` sample line in a Markdown file whose rule versions differ from the release the
 * sample names. readAt(version) returns a read function for the files at the tag v<version>, or null when there is
 * no such tag (a version not released yet); it throws when the clone has no tags at all, which is reported. Without
 * readAt every sample is compared with the code.
 */
export function checkStatusSamples(files, read, readAt = () => null) {
  const errors = [];
  const code = codeRuleVersions(read, errors);
  if (errors.length) return errors;
  const atRelease = new Map();
  const expected = (version) => {
    if (!version) return { want: code, source: 'the code' };
    if (!atRelease.has(version)) {
      let readTag = null;
      try { readTag = readAt(version); } catch (e) { errors.push(e.message); atRelease.set(version, 'error'); }
      if (!atRelease.has(version)) {
        if (!readTag) atRelease.set(version, null);
        else {
          const tagErrors = [];
          const v = codeRuleVersions(readTag, tagErrors);
          for (const e of tagErrors) errors.push(`v${version}: ${e}`);
          atRelease.set(version, tagErrors.length ? 'error' : v);
        }
      }
    }
    const v = atRelease.get(version);
    if (v === 'error') return null;
    return v ? { want: v, source: `zn-gate ${version}` } : { want: code, source: 'the code' };
  };
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    let text;
    try { text = read(f); } catch { continue; }
    if (!text.includes('Rules Version')) continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = line.match(STATUS_SAMPLE);
      if (!m) return;
      // The Package Version line of the same sample, a few lines above.
      let version = null;
      for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
        const p = lines[j].match(PACKAGE_VERSION);
        if (p) { version = p[1]; break; }
      }
      const got = `${m[1]} (scrub ${m[2]}, audit ${m[3]})`;
      const exp = expected(version);
      if (!exp) return; // already reported
      const { want, source } = exp;
      if (got !== fmt(want)) errors.push(`${f}:${i + 1}: the zn-gate status sample shows rules ${got}; ${source} has ${fmt(want)}`);
    });
  }
  return errors;
}

/**
 * A read function for the files at the tag v<version>, or null when that tag does not exist (a version not
 * released yet). A clone without any tag cannot tell the two apart, so it throws: check out with fetch-depth: 0.
 */
function tagReader(root) {
  let anyTag = null;
  return (version) => {
    if (anyTag === null) {
      anyTag = execFileSync('git', ['tag', '--list', 'v*'], { cwd: root, encoding: 'utf8' }).trim() !== '';
    }
    if (!anyTag) throw new Error(`this clone has no release tags, so the zn-gate status samples that name Package Version ${version} cannot be checked against that release; fetch the tags (actions/checkout with fetch-depth: 0)`);
    const tag = `v${version}`;
    try { execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], { cwd: root, stdio: 'ignore' }); } catch { return null; }
    return (f) => execFileSync('git', ['show', `${tag}:${f}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  };
}

/**
 * Every zn-gate version npm has published (`npm view zn-gate versions --json`), or null when it cannot be read.
 * run(cmd, args, opts) and the base environment are injectable for tests.
 */
export function publishedVersions(run = (cmd, args, opts) => execFileSync(cmd, args, opts), baseEnv = process.env) {
  try {
    // The public registry is named explicitly and npm runs outside the repository with every inherited npm setting
    // removed, so a project .npmrc or an environment variable (a registry, a certificate authority, strict-ssl=false)
    // cannot make the check accept a registry that serves made-up versions. TLS verification is required explicitly.
    const env = { ...baseEnv };
    for (const k of Object.keys(env)) if (/^npm_config_/i.test(k) || /^(NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_OPTIONS)$/i.test(k)) delete env[k];
    env.npm_config_strict_ssl = 'true';
    // Two distinct empty files: npm refuses to load the same path as both the user and the global config
    // ("double-loading config"), which made every lookup fail and the check report the registry as unreachable.
    const blank = mkdtempSync(join(tmpdir(), 'zn-npmrc-'));
    env.npm_config_userconfig = join(blank, 'user-npmrc');
    env.npm_config_globalconfig = join(blank, 'global-npmrc');
    writeFileSync(env.npm_config_userconfig, '');
    writeFileSync(env.npm_config_globalconfig, '');
    const out = run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['view', 'zn-gate', 'versions', '--json', '--registry=https://registry.npmjs.org/', '--strict-ssl=true'], { encoding: 'utf8', timeout: 30000, cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' });
    let list = JSON.parse(String(out));
    if (typeof list === 'string') list = [list];
    if (!Array.isArray(list) || list.length === 0) return null;
    return list.every((v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v)) ? list : null;
  } catch { return null; }
}

function main() {
  const root = resolve(process.argv[2] || '.');
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const facts = JSON.parse(read('.github/public-facts.json'));
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  // Set by the workflow on release pull requests only (see .github/workflows/public-facts.yml).
  const pluginWarnings = process.env.PLUGIN_PIN_PENDING === 'true' ? [] : undefined;
  const warnings = [];
  const errors = check(facts, files, read, { pluginWarnings, warnings, publishedVersions: publishedVersions(), requirePublished: Boolean(process.env.CI || process.env.GITHUB_ACTIONS) });
  errors.push(...checkStatusSamples(files, read, tagReader(root)));
  for (const w of warnings) console.log(process.env.GITHUB_ACTIONS ? `::warning::${w.replace(/[\r\n%]/g, ' ')}` : `warning: ${w}`);
  for (const w of pluginWarnings || []) console.log(process.env.GITHUB_ACTIONS ? `::warning::${w.replace(/[\r\n%]/g, ' ')}` : `warning: ${w}`);
  if (pluginWarnings && pluginWarnings.length) console.log(`\n${pluginWarnings.length} plugin pin difference(s), allowed on a release pull request: pin the plugin after npm publishes the release.`);
  if (errors.length) {
    for (const e of errors) console.log(process.env.GITHUB_ACTIONS ? `::error::${e.replace(/[\r\n%]/g, ' ')}` : e);
    console.log(`\n${errors.length} difference(s) with .github/public-facts.json. Update the file or the fact, in the same pull request.`);
    process.exit(1);
  }
  const extra = [
    facts.pluginVersion ? `plugin ${facts.pluginVersion.value}` : '',
    facts.examplesVersion ? `examples ${facts.examplesVersion.value}` : '',
    isPrerelease(facts.version.value) && facts.docsVersion ? `docs ${facts.docsVersion.value}` : '',
  ].filter(Boolean).map((x) => `, ${x}`).join('');
  console.log(`public facts OK: version ${facts.version.value}${extra}, ${(facts.text || []).length + (facts.fields || []).length} other facts`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
