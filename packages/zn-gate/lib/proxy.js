'use strict';

/**
 * HTTPS_PROXY / NO_PROXY for the outbound HTTPS calls of this package (cloud client, connect, stats share,
 * team, package registry lookups and `scan --package`). Same rules as the Python package, which gets them from urllib:
 *
 *   - An https URL goes through the proxy named by https_proxy, else HTTPS_PROXY (the lower-case name wins).
 *     HTTP_PROXY is not used for https URLs, as in Python.
 *   - no_proxy / NO_PROXY is a comma list: `*` means every host; `example.com` matches that host and its
 *     subdomains (a leading dot is ignored); `example.com:443` matches only a URL that names that port.
 *   - Nothing is read from the environment unless a request is about to be made, so ZN_LOCAL_ONLY, which stops
 *     every call before it gets here, never reaches this code.
 *
 * The proxy is only asked to open a CONNECT tunnel to host:port. TLS runs through the tunnel to the real host and
 * its certificate is checked as for a direct call, so the proxy sees the host name but not the request, the API
 * key or the answer. The only credentials sent to the proxy are those inside the proxy URL (user:pass@host).
 * Only http:// proxies are supported (the usual kind); anything else is refused with a plain message.
 * No dependency: this is node:net, node:tls and node:https.
 */

const net = require('net');
const tls = require('tls');
const https = require('https');
const { Readable } = require('stream');
const { deadlineLookup } = require('./dns-deadline');

const CONNECT_TIMEOUT_MS = 8000;
const MAX_HEAD = 8192;

function firstSet(env, lower, upper) {
  if (env[lower]) return env[lower];
  return env[upper] || '';
}

/** The proxy URL of the environment as a URL object, null when none is set. Throws a plain Error when it is not usable. */
function parseProxy(raw) {
  let text = String(raw).trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'http://' + text;
  let u;
  try { u = new URL(text); } catch (_) { throw new Error('the proxy setting (HTTPS_PROXY) is not a valid URL; use http://host:port'); }
  if (u.protocol !== 'http:') throw new Error('the proxy setting (HTTPS_PROXY) must be an http:// URL (got ' + u.protocol.replace(':', '') + '://)');
  if (!u.hostname) throw new Error('the proxy setting (HTTPS_PROXY) has no host; use http://host:port');
  return u;
}

/** True when no_proxy / NO_PROXY says `target` must be reached directly (the urllib rules). */
function bypassed(target, env) {
  const list = firstSet(env, 'no_proxy', 'NO_PROXY');
  if (!list) return false;
  const hostOnly = target.hostname.toLowerCase();
  const hostPort = target.port ? hostOnly + ':' + target.port : hostOnly;
  for (let name of list.split(',')) {
    name = name.trim();
    if (!name) continue;
    if (name === '*') return true;
    name = name.replace(/^\.+/, '');
    if (!name) continue;
    const re = new RegExp('^(.+\\.)?' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
    if (re.test(hostOnly) || re.test(hostPort)) return true;
  }
  return false;
}

/** The proxy URL object to use for `target` (a URL or string), or null for a direct call. */
function proxyFor(target, env = process.env) {
  const u = target instanceof URL ? target : new URL(String(target));
  if (u.protocol !== 'https:') return null;
  const raw = firstSet(env, 'https_proxy', 'HTTPS_PROXY');
  if (!raw || !raw.trim()) return null;
  if (bypassed(u, env)) return null;
  return parseProxy(raw);
}

class ConnectAgent extends https.Agent {
  constructor(proxy, opts) {
    super({ keepAlive: false, ...(opts || {}) });
    this.proxy = proxy;
  }

  createConnection(options, callback) {
    const targetHost = options.hostname || options.host;
    const targetPort = options.port || 443;
    const proxy = this.proxy;
    const budget = Number(options.timeout) > 0 ? Number(options.timeout) : CONNECT_TIMEOUT_MS;
    const sock = net.connect({ host: proxy.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.port) || 80, lookup: deadlineLookup(budget) });
    let settled = false;
    let buf = Buffer.alloc(0);
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      const err = new Error(msg);
      callback(err);
    };
    const timer = setTimeout(() => fail('the proxy did not open a tunnel in time'), budget);
    sock.once('error', (e) => fail('could not reach the proxy (' + (e && e.code ? e.code : 'error') + ')'));
    sock.once('connect', () => {
      const target = (targetHost.includes(':') ? '[' + targetHost + ']' : targetHost) + ':' + targetPort;
      let head = 'CONNECT ' + target + ' HTTP/1.1\r\nHost: ' + target + '\r\n';
      if (proxy.username || proxy.password) {
        const cred = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password);
        head += 'Proxy-Authorization: Basic ' + Buffer.from(cred).toString('base64') + '\r\n';
      }
      sock.write(head + '\r\n');
    });
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buf.length > MAX_HEAD) fail('the proxy sent an answer that is too long');
        return;
      }
      sock.removeListener('data', onData);
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(buf.slice(0, end).toString('latin1'));
      if (!status || status[1][0] !== '2') {
        fail('the proxy refused the tunnel' + (status ? ' (HTTP ' + status[1] + ')' : ''));
        return;
      }
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const secure = tls.connect({
        socket: sock,
        servername: options.servername || (net.isIP(targetHost) ? undefined : targetHost),
        rejectUnauthorized: options.rejectUnauthorized !== false,
        ALPNProtocols: ['http/1.1'],
      });
      callback(null, secure);
    };
    sock.on('data', onData);
  }
}

/** An https.Agent for `target` that tunnels through the proxy of the environment, or undefined for a direct call. Throws when the proxy setting is unusable. */
function agentFor(target, env = process.env) {
  const proxy = proxyFor(target, env);
  return proxy ? new ConnectAgent(proxy) : undefined;
}

/**
 * fetch() that honours the proxy settings. Without a proxy it is the global fetch. With one, the request is made
 * with https.request through the tunnel and answered as a Response. Supports method, headers, body, signal and
 * redirect ('manual' returns a 3xx as it is, 'error' rejects on one).
 */
function proxiedFetch(url, init = {}) {
  let agent;
  try {
    agent = agentFor(url);
  } catch (e) {
    return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: e }));
  }
  if (!agent) return globalThis.fetch(url, init);
  return new Promise((resolve, reject) => {
    const u = new URL(String(url));
    if (init.signal && init.signal.aborted) { reject(init.signal.reason || new Error('aborted')); return; }
    const req = https.request(u, {
      method: init.method || 'GET', headers: init.headers || {}, agent, rejectUnauthorized: true,
    }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && init.redirect === 'error') {
        res.resume();
        reject(new TypeError('fetch failed: unexpected redirect'));
        return;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
      const bodyless = status < 200 || status === 204 || status === 205 || status === 304;
      if (bodyless) res.resume();
      resolve(new Response(bodyless ? null : Readable.toWeb(res), { status: status < 200 ? 200 : status, statusText: res.statusMessage, headers }));
    });
    const onAbort = () => req.destroy(init.signal.reason || new Error('aborted'));
    if (init.signal) init.signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (e) => reject(Object.assign(new TypeError('fetch failed'), { cause: e })));
    req.end(init.body);
  });
}

module.exports = { proxyFor, agentFor, proxiedFetch, parseProxy, bypassed, ConnectAgent };
