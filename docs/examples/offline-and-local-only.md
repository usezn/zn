# Example: running offline and with the cloud check off

A short walk-through of how to use zn-gate with no network and with the optional cloud check off. For the full behaviour, read the [command line reference](../cli.md), [Turn on the optional cloud check](../connect.md) and the [egress check](../egress-check.md).

## The default: nothing leaves your machine

zn-gate works fully on your computer, needs no account and sends nothing. The cloud check is optional and is off unless you turn it on with `ZN_CLOUD=1` or `zn-gate connect`. Hooks, file and secret protection, the shield and every other command stay local and never use it. Only `analyze` and `analyze_prompt` can use it.

The self-test never uses the network:

```sh
zn-gate test
```

It exits `0` when all built-in examples pass and `1` when at least one fails.

## Keep the cloud check off, even if it is set

`ZN_LOCAL_ONLY=true` or `--local-only` means the cloud is never used, even when `ZN_CLOUD=1` is set:

```sh
ZN_CLOUD=1 ZN_API_KEY=example-fake-key ZN_LOCAL_ONLY=true zn-gate analyze "some text"
```

The same setting turns the cloud check off when you are already connected with `zn-gate connect`. The `--local-only` option has the same effect as the variable.

`ZN_LOCAL_ONLY` covers every call to zn cloud, not only `analyze`:

- `zn-gate stats` does not upload the shared daily counts, even when sharing is on (it prints one line saying so, and keeps the days pending).
- `zn-gate connect` refuses to run. `zn-gate disconnect` only runs with `--no-revoke` (it removes the local key and makes no request); plain `disconnect` and `--revoke` refuse, because they could revoke the key on usezn.com.
- `zn-gate team join`, `sync`, `leave` and `status-report` refuse to run and exit with a non-zero code, and the background team upload and policy download send nothing. The switch is read by each process from its own environment, and an unlocked vault keeps the setting it started with. If you set `ZN_LOCAL_ONLY` while the vault is already unlocked, lock it and unlock it again with the switch set; until then its background team sync can still run.

One network call is not blocked: `zn-gate scan --package <name>` reads the package from the public npm registry (not from zn cloud) because you run that command yourself. Do not run it if you need a machine with no network at all. Behind a proxy, it and the other HTTPS calls follow `HTTPS_PROXY` and `NO_PROXY` ([details](zn-connect-behind-a-proxy.md)).

## Check and change the state

```sh
zn-gate status
```

shows whether a key is connected and where it comes from, never the key. To remove the key from this computer and turn the cloud check off:

```sh
zn-gate disconnect --no-revoke
```

`--no-revoke` never revokes the key and makes no network call. Plain `zn-gate disconnect` may ask whether to also revoke the key on usezn.com; only an explicit yes sends anything. Both `connect` and `disconnect` run only in your own terminal.

## What about the egress check?

The [egress check](../egress-check.md) reads the commands an agent writes before they run. Requests to your own machine, such as `http://localhost:8080/items`, are never checked. For its settings and limits, read the full page.

## Further reading

- [Command line reference](../cli.md), section Settings
- [Turn on the optional cloud check](../connect.md)
- [Network requests that carry personal data](../egress-check.md)
