#!/usr/bin/env bash
# The test vault of an end-to-end run, for the run_*.sh scripts next to it (sourced, not run).
#
# The hooks and `zn run` use the vault of the account that runs them: neither HOME nor ZN_HOME moves it, because a project
# can set both for the agent. So the test vault has to be the one of the account, in ~/.zn. An account that already has a
# ~/.zn folder is refused and nothing in it is touched: run the harness in an account made for it, or on a CI machine.
#
#   account_vault_open    makes ~/.zn of the account and exports ZN_HOME with it
#   account_vault_close   deletes that folder, only if this run made it

ACCOUNT_ZN_MADE=

account_vault_open() {
  local dir
  dir=$(node -p "require('path').join(require('os').userInfo().homedir, '.zn')") || return 1
  case $dir in
    /*/.zn) ;;
    *) echo "end-to-end run: no home folder for this account (got $dir)" >&2; return 1 ;;
  esac
  if ! mkdir -m 700 "$dir"; then
    echo "end-to-end run: $dir is already there or cannot be made. The run needs the vault of the account to itself, and deletes it when it ends." >&2
    echo "Run it in an account made for the test, or on a CI machine." >&2
    return 1
  fi
  ACCOUNT_ZN_MADE=$dir
  export ZN_HOME=$dir
}

account_vault_close() {
  [ -n "$ACCOUNT_ZN_MADE" ] || return 0
  rm -rf -- "$ACCOUNT_ZN_MADE"
  ACCOUNT_ZN_MADE=
}
