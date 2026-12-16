# Deixic

Your Deixic workspace in Claude, Cursor, ChatGPT and Codex. The plugin adds
one remote MCP server, `https://app.deixic.com/mcp/workspace`, and the skills
and commands that use it.

## What you get

- The six tools Dex uses: `search`, `read`, `call`, `run`, `act` and
  `ask_dex`. Each call runs with your own Deixic permissions, so a result
  shows what the matching Deixic page shows you.
- Skills: `security-compliance` (sends any question about the company's security
  or compliance to Deixic and Dex instead of answering from general knowledge),
  `security-questionnaire`, `change-check`, `use-deixic-tools`,
  `triage-failing-tests`, `fix-failing-test` and `answer-evidence-request`.
- Commands: `/deixic:failing`, `/deixic:fix <test>` and `/deixic:status`.

## Before changing code review

Ask “If AI alone can approve pull requests, which buyer questionnaire answers
should we revisit?” The change-check skill traces the affected facts to saved
answers and individual choices in your workspace. It reports possible conflicts
privately and leaves answers and repository settings unchanged. It cannot rule
out commitments in uncited text or establish what a buyer received.

## Before reducing log retention

Ask “Would this Terraform plan shorten CloudWatch retention below a customer
commitment?” Give the test and a trusted plan for the proposed revision.
The change-check skill compares in-place updates with linked, confirmed
contract minimums. It keeps citations and the suggested setting in your
signed-in session. For a private GitHub PR you can also request a neutral
[retention advisory](skills/change-check/SKILL.md#terraform-log-retention).
GitHub gets a short outcome without the plan, buyer, threshold or citations.

## After a production change

Ask “Which customer commitments depend on this test, and did our systems
observe this deployed commit?” Give the test and full source SHA. Name the
GitHub repository to compare the workload to Code Reviews and the connected
pull request, including the commit reviewed before a squash merge. Name a
questionnaire or audit to include its evidence. The skill follows the test's
links to specific clauses and Trust Center items. For a commit signing change,
it also identifies answers that cite the mapped signing requirement. It flags
missing test receipts and reports source records, observation times and gaps
separately. A matching commit alone cannot prove
who approved a change or establish that an audit covered every release.

## Install

| Client | How |
| --- | --- |
| Claude Code | `claude plugin install deixic --marketplace dx-corp/plugins` |
| Cursor | Add the `dx-corp/plugins` repository as a plugin source, then install `deixic` |
| Codex | Add the `dx-corp/plugins` marketplace, then install `deixic` |
| Any MCP client | Add the server URL `https://app.deixic.com/mcp/workspace` |

## Sign in

No token goes in a config file. The first call opens Deixic sign-in in your
browser (OAuth with PKCE). You pick the organization and workspace there;
`read` with `{"read": "whoami"}` names the one this connection reads.

Sign-in grants `console:read`. Asking Dex needs `console:write` and a governed
change needs `platform:write`; your client asks you to re-authorize the first
time one is needed.

## Changes run as you

`act` makes a change as you, with your permissions. A preview is optional; a
submit runs the change after the workspace's own policy and Dex's background
review, which blocks a change that does not match the request. A change waits
for a person in Deixic only when the workspace's policy requires approval.

## Files

- `.mcp.json`: the server, read by every client.
- `.claude-plugin/plugin.json`: Claude.
- `.cursor-plugin/plugin.json`: Cursor.
- `.codex-plugin/plugin.json`: ChatGPT and Codex.
- `skills/` and `commands/`: shared by all three.

Documentation: <https://www.deixic.com/docs>. Privacy:
<https://www.deixic.com/privacy>. Terms: <https://www.deixic.com/terms>.
