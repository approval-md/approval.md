# Security policy

## Reporting a vulnerability

Please report a suspected vulnerability privately. Do not open a public
issue, pull request or discussion for it.

Use GitHub's private vulnerability reporting for this repository: the
**Security** tab, then **Report a vulnerability**. The report is visible only
to you and the maintainer (see [GOVERNANCE.md](GOVERNANCE.md)).

A useful report says:

- the version (`approval --version`) and how it is installed;
- which surface is involved (the CLI, a harness hook, `approval serve`, the
  MCP server, an adapter);
- the steps or the smallest input that shows the problem, and what you
  expected instead.

You will get an acknowledgement, and we will agree with you on when the fix
and the details are published. Please give us a reasonable chance to ship a
fix before you disclose anything publicly.

## Supported versions

Fixes land on the latest release. Upgrade to it before reporting, where you
can.

## Scope

What the runtime does and does not defend against is set out in
[SPEC.md](SPEC.md) and in the security and evidence limits section of
[docs/README-extended.md](docs/README-extended.md#security-and-evidence-limits).
A report that the runtime does not do something those documents say it does
not attempt is still welcome; it is read as a design question rather than a
vulnerability.
