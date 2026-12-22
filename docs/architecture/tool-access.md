# Tool access

Last verified: 2026-12-09

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it belongs to the grant.
Each tool has a **tool rule**, one of four modes.
Allow sends the call, ask always holds every call for the owner, and block refuses it.
Ask once holds the first call and remembers its answer.
The gateway enforces it on the Connection's MCP host, and a policy in an OPA sidecar of the api-server decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, any tool with its own rule, and any operation with its own rule.
A tool the server adds later follows the rule for every other tool.
A group's rule is the default for its tools without their own rule.
The tool access dialog captions its control "Default", "for tools without their own rule, such as tools the server adds later".
It also says how many of the group's tools have their own rule.

Tool rules are stored in a table of their own, one rule per row, not on the grant or the Connection.
A row names an Agent and a Connection, and either a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always, ask once or block, and its origin says who set it.
A row with no Agent is the Connection's tool mode, and a grant's rows go with the grant.
The Connection still stores the tools it last read from the server.
They, or the Template's own read list, decide which tools are read tools.
Each stored tool keeps the description the server gives it, trimmed and cut to 2,000 characters, or none.
A list read before descriptions were kept has none.
Once after it starts, in the background, the api-server reads again the list of each Connection whose last read succeeded but stored no description.
It reads them one at a time, as Refresh does, so a list read before descriptions were kept gains them.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A Connection with no mode of its own takes its Template's default.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow the mode.

Some tools are decided per operation within the tool ([tool-operations](tool-operations.md)).
On an Agent with Sentry on, Sentry writes tool rules from the Agent's description ([tool-rules-from-description](tool-rules-from-description.md)).

### At the gateway

The gateway reads the request body on the Connection's MCP host and finds the tool calls ([security-and-credentials](security-and-credentials.md#the-egress-gate)).
A request that names one Connection gets that grant's rules.
Any other request gets, for each tool, the strictest rule among the Agent's grants on the host.
A blocked tool is refused with an error the agent can read.
When a rule of one operation decided the call, the texts about it name that operation, the strictest when the call does several.
Those texts are the error, the approval card in the app and in Slack, and the refusal of a held call.
Such a text reads "the close operation of the tool "issue_write"".
A call decided as the whole tool is named by its tool alone.
A refusal of one tool also names its rule's source.
A rule from the description quotes the description's words, and any other rule of the grant is the Connection's owner's setting.
The texts cite the rule, never how the decision is made.
A call of a tool that asks becomes a **tool-call approval**, shown where network approvals show and also in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner answers approve once or deny once.
Under ask always nothing is remembered, and the next call asks again.
No answer within the hold window refuses the call.

Before the policy, a grant limited to some Slack channels ([connections](connections.md#channel-limit)) refuses every call that is not a read of one of its channels, with a text that says so; a call it lets through is decided by the policy, with the rules of that grant among those of the host.
After the policy, on a [Restricted Agent](restricted-agent-connections.md#every-write-through-a-tool-asks) a call of a tool that is not a read tool asks where the policy allows it, also where an Ask once rule remembers an allow: every write waits for the owner.
On such an Agent an MCP server without a Secret is read too, so its calls are decided the same way.
A request an approval released is checked again whole before it goes, so a rule, a limit or a grant that changed while it waited holds.

### Ask once

An ask once rule asks on its first call, and its answer becomes the rule's **remembered answer**: the verdict, who gave it and when.
Later calls follow it without asking.
A remembered allow sends the call on to the egress rules, and a remembered deny refuses it with a text that says it was denied before.
An answer covers exactly what its rule covers: the read tools, every other tool, one tool or one operation of a tool.
It holds until it is reset, and never expires.
Answers are stored in a table of their own, one per rule, and go with their rule.
A rule that is deleted, written again or set to another mode drops its answer.
Saving a tool access writes again only the rules it changes, so the answers of the others stay.
**Ask again**, on the remembered answer in the tool access dialog, forgets it, and the next call asks.

The approval of a call held for an ask once rule names the rules its answer is remembered for.
Its card says the answer will be remembered, in the app and in Slack.
The answer releases the held call at once, and every identical call that joined the same approval: approve once lets them all through, since the remembered allow would.
The approvals service then writes the answer, which reaches the policy like any other change.
For now anyone who can use the Agent may answer and reset: the owner and its editors, the person asking included.
A custom MCP server with no auth has no Secret, so the gateway does not read its requests, and every tool is allowed.

### The policy

An OPA sidecar in the api-server's pod decides each tool call, with one fixed policy the chart ships (`helm/policy/tool_access.rego`).
The rules are data, not code: the api-server pushes the tool rule rows, a Connection's mode rows with the Connection and a grant's rows with the grant.
Each Connection also carries what the database does not hold: its MCP host, its Template's default mode and its read tools.
The policy answers allow, ask or deny, with its reason, the rules that gave the verdict, and the data version it used.
The database stays the source of truth, and still says which grants limit a request; the policy says what each tool call gets.
Its table tests run in OPA itself (`mise run //helm:check:policy`).

The api-server keeps the sidecar's copy in step.
It pushes the full data on start and every 30 seconds.
It pushes again after every write that can change a decision: a tool rule, a grant, a Connection's host or tool list, or a removed Connection.
Each change takes a new data version, larger than every earlier one, and the gate refuses a decision from an older version.
A sidecar that restarted empty is filled again as soon as a decision finds no data.

Each row goes with its id, its origin, its reason, who set it, and its remembered answer.
An ask once row with an answer gives that answer's verdict.
A decision names what the gate needs from it:

- the ask once rules without an answer that the call read, the rules of each of its operations included, so the gate can hold the call for them;
- the answer it followed, so a refusal can say it was denied before;
- the operation that decided it, so a refusal can name it.

The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.

On an Agent with Sentry on, the company security policy and the Agent's own policy decide too ([policy-decisions](policy-decisions.md)).

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, or Sentry from the description of an Agent with Sentry on, and every change is written to the security log.
- Every remembered answer, and every reset of one (Ask again or a change of the rule's mode), is written to the security log.
- No rule is decided by an answer given under another mode.
- The gateway reads which grants limit a request on every request, with no cache; an access it cannot read blocks every tool.
- A tool call the policy cannot decide is refused with a retry: the sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends exactly one call.
- A channel limit, and a Restricted Agent's every write asking, hold whatever the policy decides.

## Related

- [connections](connections.md): Connections, grants and their MCP servers.
- [security-and-credentials](security-and-credentials.md): the egress gate that runs the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner in Slack.
- [tool-operations](tool-operations.md): a tool decided per operation.
- [tool-rules-from-description](tool-rules-from-description.md): rules from an Agent's description.
- [company-security-policy](company-security-policy.md) and [agent-policy](agent-policy.md): the written policies.
- [policy-decisions](policy-decisions.md): how their rules decide a call.
- [data-check](data-check.md): the check of a call's data.
- [call-attribution](call-attribution.md): whom a call acts for.
- [sentry](sentry.md): the extension that writes the rules from the description and the policies, and answers the data check.
