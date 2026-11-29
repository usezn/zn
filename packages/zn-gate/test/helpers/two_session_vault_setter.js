'use strict';
/* Helper for two_session_vault.test.js, not a test: one terminal session writing secrets through its own client.
 * argv: TAG COUNT. Writes COUNT distinct names TAG_K<i> and, each round, the shared name SHARED_K, all fake values.
 * Prints one JSON line with the names the vault acknowledged. Needs the ZN_HOME of an unlocked vault in the environment. */
const clientMod = require('../../lib/vault/client');

const [tag, countS] = process.argv.slice(2);
(async () => {
  const c = clientMod.createClient({});
  const acked = [];
  const failed = [];
  for (let i = 0; i < Number(countS); i++) {
    const name = tag + '_K' + i;
    try { await c.setSecret(name, 'FAKE-' + tag + '-' + i + '-value', { mode: 'env' }); acked.push(name); } catch (e) { failed.push(name + ':' + ((e && e.code) || e)); }
    try { await c.setSecret('SHARED_K', 'FAKE-' + tag + '-' + i + '-shared', { mode: 'env' }); } catch (e) { failed.push('SHARED_K:' + ((e && e.code) || e)); }
  }
  c.close();
  process.stdout.write(JSON.stringify({ acked, failed }) + '\n');
})().catch((e) => { process.stderr.write(String((e && e.stack) || e) + '\n'); process.exit(1); });
