# Security policy

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/Ximeeek/bugbounty-forum-mcp/security/advisories/new) for issues that could expose credentials, escape the fixed API origin, execute untrusted content, or otherwise affect users of this MCP server.

Include the affected version or commit, a minimal reproduction, expected versus observed behavior, and relevant sanitized logs. Ordinary parser bugs and feature requests can use public issues. Do not publish credentials or private forum data.

## Scope of this project

This policy covers the MCP implementation, not the security of bugbounty.forum or any program discussed there. Report third-party issues to the relevant operator.

The server is a read-only integration with fixed public API routes. It does not expose arbitrary HTTP requests, browser sessions, posting, voting, or code execution. Forum text and code are untrusted evidence.

The upstream frontend API is undocumented and may change. A successful fetch or community statement does not independently verify a vulnerability, impact, or authorization to test a target.
