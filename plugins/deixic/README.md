# Deixic

Investigate failed tests, check what changed and draft answers for auditors
using the records you can access in Deixic. You need a Deixic account with
access to a workspace.

## Try these questions

- “Which Deixic tests are failing? Show the affected resources and when they were checked.”
- “Which evidence requests are waiting for me, and when are they due?”
- “Draft an answer from our Deixic records. Do we require pull request reviews? Cite the evidence and flag any gaps.”

## What you get

- The six tools Dex uses: `search`, `read`, `call`, `run`, `act` and
  `ask_dex`. Each call runs with your own Deixic permissions, so a result
  shows what the matching Deixic page shows you.
- Skills: `security-compliance` (checks your company's records with Dex),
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
commitment?” Run the comparison locally in a trusted Node client using the
test and a trusted plan for the proposed revision. Keep plans out of chat.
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
| Claude | Add a custom connector using `https://app.deixic.com/mcp/workspace` for the six tools. The plugin also includes the skills. |
| Claude Code | `claude plugin install deixic --marketplace dx-corp/plugins` |
| Cursor | Add the `dx-corp/plugins` repository as a plugin source, then install `deixic` |
| Codex | Add the `dx-corp/plugins` marketplace, then install `deixic` |
| Any MCP client | Add the server URL `https://app.deixic.com/mcp/workspace` |

## Sign in

No token goes in a config file. The first call opens Deixic sign-in in your
browser (OAuth with PKCE). You pick the organization and workspace there;
`read` with `{"read": "whoami"}` names the one this connection reads.

Sign-in grants `console:read`. Asking Dex needs `console:write` and governed
changes need `platform:write`. If a tool reports a missing permission, follow
the instructions in the response to grant the requested scope and reconnect.

## Changes run as you

`act` makes a change as you, with your permissions. A preview is optional; a
submit runs the change after the workspace's own policy and Dex's background
review, which blocks a change that does not match the request. A change waits
for a person in Deixic only when the workspace's policy requires approval.

## Data and support

Deixic receives tool arguments and returns the records needed for the task.
Dex can save a thread and use the model providers described in the
[privacy policy](https://www.deixic.com/privacy). In Claude, ask about a
questionnaire saved in Deixic or type the questions you want to check.
Keep credentials, private attachments and unrelated conversation details out
of requests. Repository fixes require a coding client with repository access
and the GitHub CLI. A requested pull request or advisory shares information
with people who can access that repository.

If you see the wrong workspace, reconnect and select the right one. For
missing data, check your access to the same record in Deixic. If the issue
persists, [contact support](https://www.deixic.com/support) with the time and
affected tool. Omit tokens and confidential records. Report security issues
to security@deixic.com.

## Files

- `.mcp.json`: the server, read by every client.
- `.claude-plugin/plugin.json`: Claude.
- `.cursor-plugin/plugin.json`: Cursor.
- `.codex-plugin/plugin.json`: ChatGPT and Codex.
- `skills/` and `commands/`: shared by all three.

Documentation: <https://www.deixic.com/docs>. Privacy:
<https://www.deixic.com/privacy>. Terms: <https://www.deixic.com/terms>.
