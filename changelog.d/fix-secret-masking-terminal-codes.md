### Security
- [GHSA-fw5j-x7pj-8c5q](https://github.com/usezn/zn/security/advisories/GHSA-fw5j-x7pj-8c5q): Secret masking now reads text with terminal color codes as the terminal shows it. Before, a secret in colored output could stay readable in tool output, evidence previews, audit logs, cloud samples and `scan` output. The Node.js package, the Python package and the gateway all take the fix.
