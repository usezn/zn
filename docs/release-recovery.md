# Recovering from a release that stopped halfway

What a maintainer does when a zn-gate release fails in the middle: one registry published and the other did not, the tag is wrong, a job failed after it had created something public. Each section lists the symptoms, what state is left, the safe steps, and what not to do. The normal flow is in [GOVERNANCE.md](../GOVERNANCE.md#releases); this page starts where that flow breaks.

Nothing here is run by a contributor or an automated coding session. The commands need the publishing identity (npm with two-factor authentication, PyPI, and GitHub with the maintainer account) and an approval from the project owner when public state changes.

## Rules that apply to every case

1. Read the live state first. These commands change nothing:

   ```sh
   npm view zn-gate versions --json
   npm dist-tag ls zn-gate
   curl -fsS https://pypi.org/pypi/zn-gate/json
   gh release list --repo usezn/zn --limit 5
   gh api repos/usezn/zn/releases/latest --jq .tag_name
   git ls-remote --tags origin "refs/tags/v*" "refs/tags/go/v*" "refs/tags/plugin-v*"
   ```

2. Use only "Re-run failed jobs" on the failed run, from the GitHub web page. It reuses the signed files of the first run. Never use "Re-run all jobs": it builds and signs new files that can differ byte by byte from what a registry already holds, and the attestations, `SHA256SUMS` and the GitHub Release stop matching.
3. The signed files of a run expire after 30 days. After that a re-run is not possible and the way forward is a new version.
4. A published version is never reused. PyPI refuses a file name that was ever uploaded, even if it was deleted. npm allows an unpublish only in the first 72 hours, and it breaks everyone who pinned the version. When in doubt, the recovery is a new patch version.
5. A release tag (`vX.Y.Z`, `go/vX.Y.Z`, `plugin-vX.Y.Z`) is protected by a repository ruleset, and no workflow can move or delete it. Only a repository administrator can, by hand, and only in the cases below. How the ruleset treats an administrator push is not covered here: check the ruleset settings before relying on it.
6. Withdrawing a version that is already public (deprecate on npm, yank on PyPI, mark it in the MCP Registry) is a different job, covered by the withdrawal runbook. Decide first whether the version is public in at least one place. If it is, the fix ships as a new version.

## 1. npm published and PyPI failed (or the reverse)

**Symptoms.** In the `Release` run, `publish-npm` is green and `publish-pypi` is red, or the reverse. `github-release` does not start, because it needs both. `npm install zn-gate` and `pip install zn-gate` give different versions.

**State left.** The version is public in one registry. The signed files are still in the run for 30 days. There is no GitHub Release yet and no MCP Registry entry.

**Safe steps.**

1. Open the failed run and read the log of the failed job. Decide which case you are in:
   - Nothing was uploaded to PyPI (trusted publishing was refused, the network failed, the upload never started): go to step 2.
   - Some files were uploaded and others were not: go to the partial upload case below.
   - The npm job failed: go to step 3.
2. PyPI failed with nothing uploaded. Use "Re-run failed jobs". Only `publish-pypi` runs again, with the same files. When it is green, `github-release` starts and asks for its approval. Check `https://pypi.org/pypi/zn-gate/<version>/json` lists the sdist and the wheel.
3. npm failed. If the stage was created and the wait for the approval ran out, approve the stage on npmjs.com (Staged Packages) or with `npm stage approve <stage-id>` (`npm stage list zn-gate` shows the id), then use "Re-run failed jobs". A version that is already public is not staged again, and the job only checks that what is live is the verified tarball and that the dist-tags are as planned. If you do not want the stage, reject it with `npm stage reject <stage-id>` and ship a new version.
4. While one registry is behind, do not announce the version, do not deploy the website pill for it, do not run the MCP Registry workflow, and do not pin the plugin to it. The release is not done until both registries have it.
5. If the signed files have expired, or the fix needs a code change, do not try to complete this version. Ship `X.Y.(Z+1)` through the normal flow and say in its release notes that the earlier version was only published to one registry.

**Partial PyPI upload (the source file is up, the wheel is not).**

- PyPI now has a version that cannot be completed by uploading under a new file name, and cannot be removed and reused. The files already there are the correct ones, from the signed run.
- The workflow does not set `skip-existing`, so a re-run fails at the first file that is already there. Do not upload the missing file by hand from a laptop: its attestation would not come from the release run.
- The safe default is a new version: ship `X.Y.(Z+1)`. Leave the partial version in place and yank it on PyPI if it should not be installed (see the withdrawal runbook).
- When the missing file is only a wheel, users who install without a wheel still get the source file, so the damage is a slower install, not a broken one. That is the reason a new patch version is enough and no emergency step is needed.

**Do not.** Re-run all jobs. Delete the npm version to start again after the 72 hours. Re-tag the version. Upload files to PyPI by hand. Announce the version while one registry is missing.

## 2. The tag is pushed and the release workflow failed before publishing

**Symptoms.** `tag-release.yml` finished and `vX.Y.Z` exists, but `Release` failed in `verify` or `build` (a version mismatch, a tag signature check, a build error), or nobody approved it. Nothing is on npm or PyPI.

**State left.** A public, protected, signed tag with no release behind it. The tag check says a tag cannot be deleted by the workflow, because a mismatch found only after tagging would otherwise burn the version.

**Safe steps.**

1. Confirm that nothing was published: `npm view zn-gate@X.Y.Z version` and `https://pypi.org/pypi/zn-gate/X.Y.Z/json` must both say the version does not exist, and `gh release view vX.Y.Z --repo usezn/zn` must say there is no release.
2. If the failure is in the workflow or a CI step and the commit itself is fine, fix it on `main` or on the release branch as the cause requires, and run the failed run again with "Re-run failed jobs" when the fix does not touch the tagged commit. The workflow files are read from the tag, so a workflow fix that lives only on `main` does not reach a run of the old tag.
3. If the tagged commit has to change, the tag has to move, and that is an administrator task with the project owner's approval:
   - Check once more that no registry, no GitHub Release and no other tag (`go/`, `plugin-`) uses the version, and that nobody was told it is released.
   - Delete the unused tag (`git push origin :refs/tags/vX.Y.Z`, from an administrator account) and write down that it was done and why.
   - Put the fix on the release branch, let the required checks pass on the new head, and run `tag-release.yml` again with the same version and the new commit.
   - This is what was done for 1.18.0: the first tag was never used, the fix for a signature check was merged, the tag was deleted, and it was created again at the fixed commit before anything was published.
4. If anything was published, even in one place, or the version was announced, do not move the tag. Ship the next patch version.

**Do not.** Move or delete a tag that any registry, release or other tag already uses. Force-push a tag. Edit the version files on the tagged commit after tagging.

## 3. The Go module tag is wrong or failed

The Go module lives in the `go` directory and is released with a tag named `go/vX.Y.Z` on the same commit as `vX.Y.Z`.

**Symptoms.** The `go/vX.Y.Z` tag points to another commit, or to the commit of a release that failed, or it was never pushed. `go list -m github.com/usezn/zn/go@vX.Y.Z` shows other content than expected.

**State left.** The Go module proxy keeps the content of a version for good the first time anybody asks for it. A tag moved or deleted afterwards does not change what the proxy serves, and users get a checksum mismatch if they use the moved tag directly.

**Safe steps.**

1. Check what the tag points to and whether the proxy has it: `git ls-remote origin "refs/tags/go/vX.Y.Z*"` and `curl -fsS https://proxy.golang.org/github.com/usezn/zn/go/@v/list`.
2. If the tag was never pushed, create it on the release commit and push it. Nothing else is needed.
3. If the tag exists on the wrong commit, or on a failed release, treat the version as used. Do not move it. Ship the next patch version with a correct `go/vX.Y.(Z+1)` tag.
4. To tell users not to use the bad version, add a `retract` line to `go/go.mod` in the next release, for example `retract vX.Y.Z // published from the wrong commit`, and tag that release. A retract only takes effect from a newer version of the module.

**Do not.** Move or delete a `go/v` tag that has been fetched once. Create a `go/v` tag for a version whose main release failed.

## 4. The plugin pin, the plugin tag or the plugin repository pull request

The order is fixed: the release is public on npm, then the plugin is pinned to it, the pin reaches `main`, then `plugin-vX.Y.Z` is tagged on the pin commit, then the plugin repository pull request is opened by `plugin-repo.yml`. `main` only accepts a plugin that is pinned to a published release.

**Symptoms and safe steps.**

- The pin script fails to download the package. The version is not on npm yet (or the registry is slow). Wait until `npm view zn-gate@X.Y.Z dist.integrity` answers, then run `node plugins/tools/pin-release.js X.Y.Z` again and review the lock diff.
- The pin was merged before the version was public. Do not tag. Make the version public first. If the release will not be completed, revert the pin in a pull request.
- The `plugin-vX.Y.Z` tag was created on a commit whose pin is wrong (an older version, or a lock that does not match the published files). The install commands add the plugin at that tag, so users get the wrong plugin. A tag is protected and cannot be moved. If nobody has installed from it yet and the project owner approves, an administrator can delete it and create it again on the right pin commit, as in the tag section above. Otherwise ship the next patch version of zn-gate, pin it, and tag that.
- The tag is missing. Create `plugin-vX.Y.Z` on the commit on `main` that pins `X.Y.Z`, after checking that `plugins/zn-gate/scripts/zn-gate.lock.json` there names that version.
- `plugin-repo.yml` ends with a warning and opens no pull request. The copy of the checks in the plugin repository is out of date. Update it with a pull request in that repository (it copies `plugins/claude-dir/verify.yml`), then start the workflow again by hand. A red job means a check of the published package failed: read it before anything else.

**Do not.** Pin the plugin before the version is public. Tag on a commit you did not check. Merge the plugin repository pull request while its checks are red or missing.

## 5. The GitHub Release job fails after it created the draft

**Symptoms.** `github-release` is red, and `gh release view vX.Y.Z` shows a draft. Re-running the job fails with a message that the release already exists.

**State left.** npm and PyPI are public. The release is a draft (for final versions) and possibly with only some of the files attached. `releases/latest` still shows the previous version, so the project looks one release behind.

**Safe steps.**

1. List what the draft has: `gh release view vX.Y.Z --repo usezn/zn --json isDraft,assets --jq '{isDraft, assets: [.assets[].name]}'`.
2. If files are missing, download the signed files from the `Release` run (the artifact of the run, available for 30 days) and check them: `sha256sum --strict -c SHA256SUMS`. Then upload the missing ones: `gh release upload vX.Y.Z <file> --repo usezn/zn`. Never upload files from another build.
3. If the notes are wrong or empty, edit them: `gh release edit vX.Y.Z --repo usezn/zn --notes-file <file>`. The notes come from the matching section of `CHANGELOG.md`.
4. When the files are the full set (the packages, `SHA256SUMS` and the signature bundles) and the notes are right, publish it: `gh release edit vX.Y.Z --repo usezn/zn --draft=false --latest`.
5. Verify: `gh api repos/usezn/zn/releases/latest --jq .tag_name` must print `vX.Y.Z`, and the steps of [Verifying a zn-gate release](verify-release.md) must pass on the published files.
6. If the draft is unusable, delete the draft only (`gh release delete vX.Y.Z --repo usezn/zn`, without `--cleanup-tag`), then create it again by hand with the same files and notes. A draft has no public users. The tag stays.

**Do not.** Delete the tag with the draft. Re-run all jobs. Publish a draft whose file list you did not compare with the run. Leave the draft unpublished: the project looks behind, and the public check reports it.

## 6. The MCP Registry fails or lists a version whose release failed elsewhere

The `MCP Registry` workflow runs from `main`, after an approval in its own environment. Before it publishes, it checks that the tag is signed and on `main` or a release branch, that `server.json` matches the tag, and that the npm version exists and has a provenance attestation.

**Symptoms and safe steps.**

- The workflow fails in a check (tag, `server.json`, npm provenance). Read the message. If the npm version does not exist yet, do not retry: publish it first. The workflow reads `server.json` from the tagged commit, so a wrong `server.json` in a tag that is already public means the next patch version, not a fix on `main`.
- The workflow fails at login or at publish. Start it again with `workflow_dispatch` and the same tag. The registry does not take the same version twice, so before the retry check the live listing: `curl -fsS "https://registry.modelcontextprotocol.io/v0/servers/io.github.usezn%2Fzn-gate/versions"`. If the version is already there, the retry is not needed.
- The guard only looks at npm, not at PyPI. A version that is on npm and failed on PyPI can be listed. That is why the registry is the last step, after both registries and the GitHub Release are done, and why section 1 says not to run it early.
- A listing exists for a version whose release failed elsewhere. A listing cannot be edited in place. Change its status as the withdrawal runbook describes (mark it deprecated), and publish the corrected version as a new version so that the registry points at a good one.

The token of the maintainer machine cannot start this workflow. Start it from the GitHub web page with the maintainer account, and approve the environment.

**Do not.** Run the workflow before npm and PyPI both have the version. Publish a listing by hand with another tool.

## After any recovery

- Say in the release notes of the next version what happened, in plain words, when users could have seen the broken state.
- Check that the website, the READMEs and the registry descriptions all name the version that is really public in every place.
- Merge the release branch into `main` with a merge commit, and `main` back into `next`, as the normal flow says.
