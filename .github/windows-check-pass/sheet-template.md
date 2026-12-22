# Windows check pass: results sheet

The table is filled in by the "Windows check pass" workflow (`.github/workflows/windows-check-pass.yml`). The
sections below it are for the person reading the run.

- Run: {{run.run}} on commit {{run.sha}}
- Date (UTC): {{run.date}}
- Machine: {{run.os}}, Node.js {{run.node}}
- Fake values only: no real accounts, hosts or credentials were used.

## Result per area

| Row | Area | Status | Tests | Skipped | Seconds |
| --- | --- | --- | --- | --- | --- |
| LAUNCHER | Static launcher | {{LAUNCHER.status}} | {{LAUNCHER.tests}} | {{LAUNCHER.skipped}} | {{LAUNCHER.seconds}} |
| HOOK-EXIT | Hook exit codes and deny output | {{HOOK-EXIT.status}} | {{HOOK-EXIT.tests}} | {{HOOK-EXIT.skipped}} | {{HOOK-EXIT.seconds}} |
| VAULT-ACL | Vault and launcher file access lists | {{VAULT-ACL.status}} | {{VAULT-ACL.tests}} | {{VAULT-ACL.skipped}} | {{VAULT-ACL.seconds}} |
| LEDGER-ACL | Evidence ledger and audit log files | {{LEDGER-ACL.status}} | {{LEDGER-ACL.tests}} | {{LEDGER-ACL.skipped}} | {{LEDGER-ACL.seconds}} |
| JUNCTION | Directory junctions in project and home paths | {{JUNCTION.status}} | {{JUNCTION.tests}} | {{JUNCTION.skipped}} | {{JUNCTION.seconds}} |
| PS-WRAPPER | PowerShell wrapper paths | {{PS-WRAPPER.status}} | {{PS-WRAPPER.tests}} | {{PS-WRAPPER.skipped}} | {{PS-WRAPPER.seconds}} |
| SCAN-CAP | Shell scan cap | {{SCAN-CAP.status}} | {{SCAN-CAP.tests}} | {{SCAN-CAP.skipped}} | {{SCAN-CAP.seconds}} |

Status values: PASS (all tests passed, none skipped), PARTIAL (passed, but skipped tests checked nothing on this
machine), FAIL (a test failed or was cancelled, no test passed, the counts do not add up, a file is missing, the run timed out, or no summary was printed). The full output
of each row is in `<ROW>.log` of the run artifact.

## Issues found

One entry per FAIL or PARTIAL row. Copy the failing test name from the log. Leave a row out when it passed.

| Row | Test or step | What happened | Expected | Severity | Follow-up |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

## Not checked by this pass

These cannot be checked on a hosted Windows runner. Mark each as checked elsewhere or still open.

| Area | Why a hosted runner cannot check it | Status |
| --- | --- | --- |
| Windows Credential Manager with a real signed-in profile | The runner session has no interactive user profile | open |
| Non-English Windows (other code pages, localized account names) | The runner image is English only | open |
| Home folders on a network share, roaming profiles, OneDrive-redirected folders | The runner has none of these | open |
| Domain accounts and group policy | The runner is not domain-joined | open |
| Antivirus or endpoint protection that blocks launcher scripts | The runner has Defender defaults only | open |
| Windows 10 and Windows Server 2019 or older builds | Only the current runner image is available | open |
| Developer Mode off and symbolic links without privilege | The runner user can create links | open |
| Agents started from their own desktop apps (the hook launch path inside each app) | Needs the apps and an interactive desktop | open |

## Conclusion

- Verdict (all rows PASS, or the list of open items):
- Reviewed by:
- Date:
