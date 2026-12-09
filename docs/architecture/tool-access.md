# Tool access

Last verified: 2026-12-09

**Tool access** is what one Agent may do with the tools of one MCP Connection, and it belongs to the grant.
Each tool has a **tool rule**: allow sends the call, ask always holds every call for the owner, ask once holds the first call and remembers its answer, and block refuses it.
The gateway enforces it on the Connection's MCP host, and a policy in an OPA sidecar of the api-server decides each call.

## How it works

### Tool rules

A grant holds one rule for the read tools, one for every other tool, any tool with its own rule, and any operation with its own rule.
A tool the server adds later follows the rule for every other tool.
A group's rule is the default for its tools without their own rule, and the tool access dialog captions its control "Default", "for tools without their own rule, such as tools the server adds later", with how many of its tools have their own rule.

Tool rules are stored in a table of their own, one rule per row, not on the grant or the Connection.
A row names an Agent and a Connection, and either a group of tools (the read tools, or every other tool) or one tool.
A row of one tool can also name one operation of that tool.
Its mode is allow, ask always, ask once or block, and its origin says who set it.
A row with no Agent is the Connection's tool mode, and a grant's rows go with the grant.
The Connection still stores the tools it last read from the server: they, or the Template's own read list, decide which tools are read tools.
Each stored tool keeps the description the server gives it, trimmed and cut to 2,000 characters, or none; a list read before descriptions were kept has none.
Once after it starts, in the background, the api-server reads again, one at a time and as Refresh does, the list of each Connection whose last read succeeded but stored no description, so a list read before descriptions were kept gains them.

A grant that sets no access follows the Connection's **tool mode**: read only, needs approval, or allow all.
A Connection with no mode of its own takes its Template's default.
A new grant starts at the stricter of a safe start and that mode.
The safe start allows the read tools and asks for the rest.
Setting the mode clears each grant's own access, so all Agents follow the mode.

### Operations within a tool

Some tools do several things through their arguments: GitHub's `issue_write` closes, reopens, assigns, relabels, edits or creates an issue.
Such a tool is decided per **operation**, so an owner can let an Agent relabel issues and block closing them.
The api-server reads a call's operations from the shape of its arguments only (`readToolOperations` in `api-server-api`): which arguments are present, and whether an argument such as `method` or `state` holds one of a few words that choose what the tool does, never what an issue says.
A call that does several operations yields all of them, and a shape nothing knows is the **unknown operation**.

A tool's operations are data, not code: `tool-operations.json` in `api-server-api`, keyed by tool name, checked against the `ToolOperationsDefinition` schema when the api-server, the UI or the CLI loads it.
Each tool lists its operations, in the order the tool access screen shows them, and each operation the condition on the call's arguments under which the call does it:

- `{ "present": "labels" }`: the argument is present, whatever its value;
- `{ "equals": { "argument": "state", "words": ["closed"] } }`: the argument's value is one of the words, trimmed and in any letter case;
- `{ "all": [...] }`, `{ "any": [...] }` and `{ "not": ... }`: all, any or none of other conditions.

A call does every operation whose condition holds.
A call of a tool with operations that matches none is the unknown operation, and so is a call that matches the tool's optional `unknown` condition, such as a `state` with a word the tool does not have.
A tool not in the data does one thing and yields no operations.
A value is only ever compared with the words its condition lists, and the answer holds only operation names, so no other argument value is read or kept.
Argument names and words are written trimmed and in lower case, and no operation is named `unknown`.

GitHub's `issue_write` creates an issue with `method: create`, and with `method: update` closes or reopens it from `state`, and assigns, relabels or edits it from the arguments present; an update with none of them edits.
To add a tool every Connection knows, add its entry to the file: the gate, the tool access screen, the CLI and Sentry's `operations` all read the same data, with no code change.

A Connection's Template can also supply the operations of its own MCP server's tools, as data in the same format, in its `toolOperations` field.
The registry checks them against `ToolOperationsDefinition` when it loads the Template, and a definition the schema refuses, or one on a Template that makes no MCP Connection, fails the load with the Template's id in the error.
A Connection's operations are the shipped ones with its Template's own over them (`shippedToolOperationsWith`): a tool the Template defines takes the Template's operations in place of any shipped ones of that name, for that Template's Connections only, and every other tool keeps what ships.
A Connection whose Template defines none, a custom MCP server's included, gets the shipped operations alone.
A Template for a ticket server could define its `ticket_write` this way:

```ts
toolOperations: {
  ticket_write: {
    operations: [
      { name: "resolve", when: { equals: { argument: "action", words: ["resolve"] } } },
      { name: "comment", when: { present: "comment" } },
    ],
  },
},
```

Each user of operations reads the Connection's own.
The gate reads a call by the operations of the Connection that decides it: the named Connection's, else every operation any of the Agent's Connections on the host reads, as each operation is decided and the strictest wins.
A Connection's view carries them as `toolAccess.operations`, the names of each tool's operations in order, which the tool access screen and the CLI show and check flags against; the api-server refuses a rule of an operation the Connection does not read, and Sentry's `operations` are the Connection's.
A custom MCP Connection carries no operations of its own: its owner would choose how its calls are read, and so which operation a company rule naming one covers.

An operation with its own rule takes it, and an operation without one follows its tool's rule.
The unknown operation has no rule of its own: it takes the stricter of its tool's rule and the rule for every other tool, as a tool the server adds later does.
A call that does several operations takes the strictest of their rules, so each must be allowed: block beats ask, and ask beats allow.
A mode the owner chooses on a tool or an operation is stored as its own rule, also one equal to what it would follow (its group's Default, or its tool's rule), since the owner chose it; only the Default choice removes a rule.
A rule of an operation nothing reads from a call is refused, and a grant holds at most 500 rules of tools and operations.
The tool access screen expands such a tool into its operations, each with the same control as a tool, and `dam connection scope --agent` sets one with `--operation issue_write.close=block`.

### Rules from the description

An Agent can have **Sentry** on, a switch in its General settings that an install with Sentry shows (Helm `sentry.enabled`, or `apiServer.sentry` for a Sentry installed apart), under the name the install gives it.
With it on, Sentry's onboarding watches the Agent and, whenever its description is set or changes, decides each tool and each operation of its MCP Connections from the description.
It writes the result as tool rules whose origin is the description, one per tool or operation, each with the description's own words as its reason.
The owner sees them in the same tool access dialog and can change any of them.
The dialog shows the Agent's description once, at the top, read-only, under "This agent's description", for reference; no row repeats its words.
Each tool and operation row has a fifth choice beside the four modes, "Default", which names what the row follows now, such as "Default (Ask once)": the group's Default for a tool, the tool's rule for an operation.
A row with no rule of its own has Default selected, such as a tool the server added after the rules were set; choosing it removes the row's own rule, and Save stores none.
A group's control has only the four modes.
The dialog has no summary of the access in its footer, an Agent's Connections list shows none on the Connection's row, and no row warns that it runs without asking: each row's control says what it does.
A rule a person set shows "Changed by you", or the email of who changed it, and when it last changed, in the viewer's locale, such as "Changed by you · last changed Dec 7, 3:27 PM"; a group's shows beside its Default, and a rule from the description or copied from the release before shows none.

The onboarding writes through an API of the api-server's own, `/internal/sentry`, served on a port the api-server's Service publishes and no ingress routes to, so it is reachable in the cluster only.
Every request carries the install's service token as a bearer, or is refused.
`GET /internal/sentry/agents/{agentId}/tool-rules` answers `{ agentId, connections }`, one entry per MCP Connection the Agent holds: `{ connection, name, host, tools, operations, rules }`.
`tools` is null until the server's list was read, else one entry per tool, `{ name, readOnly, description? }`, with the description the server gives, so Sentry decides from the server's live tools and what each one does.
The rules are data: a tool, an operation or none, a mode and a reason, checked as a person's save is checked, with the same cap.
A write goes through the same path as a person's save, so it reaches the security log and the policy's data.
A write for an Agent with Sentry off is refused, so no owner gets rules from the description without turning it on.
Turning Sentry off leaves the rules from the description in place; they no longer follow the description.

A rule a person set always wins: a write from the description skips any scope that holds a rule a person set, or one copied from the release before, and never deletes it.
A write rewrites only the rules from the description: one it keeps with the same mode stays, with its remembered answer, even when only its words change; one whose mode changes is written again and loses its answer; one the description no longer names is deleted.
A write from the description also sets both group rules, the read tools and every other tool, from the description, each with a short reason such as "Not named by this agent's description: allowed.".
The read tools are allowed, as every tool mode allows them; every other tool asks once ("… asked once."), or is blocked where the Connection's own tool mode blocks it ("… blocked."), so the description never makes a group looser than the Connection: on a read-only Connection a tool that does not read stays blocked, and on an allow-all or needs-approval Connection it asks once.
So on an Agent with Sentry on, a read tool the description does not name is allowed, and any other, a tool the server adds later included, asks once and then follows its remembered answer, unless the Connection blocks it.
A group rule a person set still equal to the grant's starting access is always written again as the description's, even where its mode is the same, so it carries the description's reason and no "Changed by" mark.
A group rule a person set, or one copied from the release before, wins and is never overwritten, unless it still equals the grant's starting access, the rules stored when the grant was made from the Connection's tool mode: that one the description replaces, also when its owner chose the same value on purpose.
An unchanged group rule keeps its row and its remembered answer when the description is written again, like any other unchanged rule.
A person's save of the tool access keeps the rules from the description it leaves as they were, also one the save leaves out because it chose Default for it while the description's rule still decides the same; a rule the save changes becomes that person's.
A person's rule of a tool or an operation keeps the rule the description gives the same scope, its mode and its words, beside it: the save that replaces a rule from the description keeps it, and a write from the description that skips the person's rule notes it there, or forgets it where the description no longer names one.
Such a rule has "Reset to the description", which puts the description's mode back in the draft at once; a save that gives the scope the description's mode again, also by leaving it to follow a rule equal to it, restores the rule from the description, with its words.
No other rule has a Reset: a rule from the description, a copied one, and a person's rule where the description names none go back to the default with the Default choice.

### At the gateway

The gateway reads the request body on the Connection's MCP host and finds the tool calls ([security-and-credentials](security-and-credentials.md#the-egress-gate)).
A request that names one Connection gets that grant's rules; any other request gets, for each tool, the strictest rule among the Agent's grants on the host.
A blocked tool is refused with an error the agent can read.
When a rule of one operation decided the call, the error, the approval card in the app and in Slack, and the refusal of a held call name that operation ("the close operation of the tool "issue_write""), the strictest when the call does several; a call decided as the whole tool is named by its tool alone.
A refusal of one tool also names its rule's source: a rule from the description quotes the description's words, and any other rule of the grant is the Connection's owner's setting.
The texts cite the rule, never how the decision is made.
A call of a tool that asks becomes a **tool-call approval**, shown where network approvals show and also in Slack ([slack-owner-requests](slack-owner-requests.md)).
The owner answers approve once or deny once.
Under ask always nothing is remembered, and the next call asks again.
No answer within the hold window refuses the call.

### Ask once

An ask once rule asks on its first call, and its answer becomes the rule's **remembered answer**: the verdict, who gave it and when.
Later calls follow it without asking: a remembered allow sends the call on to the egress rules, and a remembered deny refuses it with a text that says it was denied before.
An answer covers exactly what its rule covers, the read tools, every other tool, one tool or one operation of a tool, and holds until it is reset; it never expires.
Answers are stored in a table of their own, one per rule, and go with their rule: a rule that is deleted, written again or set to another mode drops its answer.
Saving a tool access writes again only the rules it changes, so the answers of the others stay.
**Ask again**, on the remembered answer in the tool access dialog, forgets it, and the next call asks.

The approval of a call held for an ask once rule names the rules its answer is remembered for, and its card says the answer will be remembered, in the app and in Slack.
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

Each row goes with its id, its origin, its reason and who set it, and its remembered answer, and an ask once row with an answer gives that answer's verdict.
A decision names the ask once rules without an answer that the call read, the rules of each of its operations included, so the gate can hold the call for them, the answer it followed, so a refusal can say it was denied before, and the operation that decided it, so a refusal can name it.
The gate sends each call's operations in the policy's input, and asks once for each tool and set of operations in a body.

### The company security policy

An Operator writes the **company security policy** once, in plain language, on the Operator page, which an install with Sentry shows.
Each save replaces the text and counts up its version, and the policy needs no Agent or gateway restart.
Sentry reads each new version through the Sentry API (`GET /internal/sentry/company-policy`) and splits it into **company rules** about who may do what.
A company rule is data: the policy's sentence, its kind, the operations it covers (a tool of an MCP host, and one of its operations or every one) or the Agents it covers, either empty for every one, and the realm roles it names.
A rule is a **grant**, which opens what it covers to a person who holds one of its roles ("Developers and testers may label issues."), or a **restrict**, which refuses it to a person who holds none of them ("Only testers close an issue."); Sentry decides the kind from the sentence, and every write names it.
A rule stored before rules had a kind restricts, which is what it meant then.
Sentry writes the rules of one version with `PUT /internal/sentry/company-rules`, with the version, and the write replaces every company rule, so a new version's rules replace the old version's.
A write for a version the policy no longer holds is refused as stale, so Sentry splits the newer one; until it writes, the earlier version's rules still decide, and the Operator page says so.
The endpoint takes only rules about who may do what: rules about which data may go where are Sentry's own and never reach the database.
The Operator page lists the rules under the text, read-only.
The rules are read-only everywhere: no API of the app writes one, and the only way to change them is the policy's text.
An Agent's tool access dialog shows the company rules that cover it, read-only, beside the Agent's own rules.
Those of the whole Agent show at the top, with a lock, who they leave the call to ("Company policy · only testers") or open it to ("Company policy · developers or testers may"), the sentence quoted and that they can't be changed there.
A company rule is mentioned on a row only where it matters, judged on the row's own mode (its rule, its Default or its tool's rule, the draft's included): a restrict where a call could get through, by that mode or by a grant that opens the row; a grant where it opens the row, which that mode does not allow and no person set, also by the tool's rule an operation follows.
A row no rule matters on shows no lock and no company line, and its control keeps its plain name.
A tool or an operation a company rule covers, one of the whole Agent included, and that is not blocked shows only a lock beside its control; its tooltip quotes each distinct sentence of the covering rules once, then a line for where the row's own rule comes from, "Agent description · “<its words>”" or "Your setting · last changed Dec 7, 3:27 PM" (or "<email>'s setting"), then, in bold, what is in effect, the two taken together, with what decides the row's own rule: the description, a person's setting, the group's Default, or, for an operation, its tool's rule.
Examples are "In effect: a developer or tester, asked every time by your setting" and "In effect: a tester, allowed by the default for tools that post or change"; the description's words show only in the source line of a tooltip, never on the row.
Where a grant opens the row, the line names it first, with the people it opens the row to, narrowed to those every restrict leaves the call to, then whom the row's own rule still decides, such as "In effect: a developer or tester, allowed by the company security policy; anyone else, blocked by this agent's description".
A row with a rule of its own, from the description or set by a person, and no company rule that matters shows the same small lock, named "Why this rule" so a screen reader tells it from the company's, whose tooltip has the same source line and the bold "In effect" line, such as "Agent description · “It never relabels issues and never changes what an issue says.”" over "In effect: blocked by this agent's description"; every row with an explanation shows one lock, never two, and a row that follows its Default shows neither.
The owner's control on such a row is named "Your rule for" the tool or operation, so a screen reader tells it from the company's.
The owner's rule on a covered tool or operation stays the owner's to change: the owner can make it stricter than the company rule, in any direction among the stricter modes, and back, such as Allow, then Ask always, then Ask once, then Allow, and every save is taken.
The check is against the company rule, not against the rule before: no owner rule loosens a company rule, because a restrict is a condition on the person's realm roles, not a mode, and applies after every other source, and a grant never loosens a rule a person set.
A company rule changes only with the policy's text.

How the company rules decide a call, with the agent policy's, is under [How the policies decide](#how-the-policies-decide).

### The agent policy

Each Agent has a **policy** of its own, which its owner writes in plain language in the Agent's General settings, under its description, on an install with Sentry.
Only the owner changes it: saving needs the Agent Permission `policy`, which only the owner holds ([agent-editors](agent-editors.md#agent-permissions)); an editor sees the text and its rules read-only.
Each save replaces the text and counts up the Agent's version, from 1 at the first save, and goes to the security log with the Agent, the version and the text's length, never the text.
Deleting the Agent deletes its policy and its rules.

Sentry reads each new version through the Sentry API and splits it into **agent policy rules**, scoped to that Agent, as it splits the company policy.
`GET /internal/sentry/agents/{agentId}/policy` answers `{ agentId, text, version, rulesVersion, rules }`, text "" and version 0 before the owner saves one; an Agent the install does not hold is 404, and one with Sentry off is 409 `sentry-off`.
`PUT /internal/sentry/agents/{agentId}/policy-rules` takes `{ version, rules: [{ text, kind, operations, roles }] }` and replaces that Agent's rules, and no other Agent's, with them: 200 `{ version, written }`; 409 `stale-version` when the Agent's policy is at another version, so Sentry splits the newer one; 404 for an Agent the install does not hold; 400 for anything else it cannot take.
A rule is the policy's clause, verbatim, its kind, `grant` or `restrict`, the operations it covers (each an MCP host, a tool, and one of its operations or null for every one; none for every call of the Agent), and the realm roles it names, at least one.
An agent policy names no other Agent, so a rule has no Agents of its own.
The endpoint takes only rules about who may do what of the Agent's own MCP Connections: a data rule, a rule without a kind or a role, and an operation on a host none of the Agent's MCP Connections serves, or one the tool does not read there, are refused.
Until Sentry writes a new version's rules, the earlier version's still decide, and the Agent's settings say so.
The rules are stored beside the company rules, and like them are read-only everywhere: no API, CLI or screen of the app writes one, and the only way to change them is the policy's text.
An Agent's tool access dialog shows the rules of its policy that cover it, on an Agent with Sentry on, read-only, as it shows the company's, and above them: those of every call at the top, as "Agent policy · only testers · “<its words>” · can't be changed here", and those of a tool or an operation in the lock tooltip of each row they cover and matter on, as "Agent policy · only testers · “<its words>”" or, for a grant, "Agent policy · developers may · “<its words>”".
The lock is named "Set by this agent's policy", or "Set by this agent's policy and the company security policy" where rules of both show.
Where an agent policy's grant opens a row, the "In effect" line names it, such as "In effect: a developer, allowed by this agent's policy; anyone else, blocked by this agent's description".
Every mode of a row a policy decides stays the owner's to choose: a grant's outcome is allow, which no mode is looser than, and a restrict refuses only people the row's own rule never reaches, so no choice of the owner loosens a policy, and a stricter one stands over a grant.

### How the policies decide

The company rules and the agent policy rules decide only Agents with Sentry on, and for them every grant on an MCP host is asked about, an allow-all one included.
The policy decides each operation of a call in this order, and the strictest outcome over the call's operations decides the call, as for the tool rules alone:

1. The base: the tool rules, as above: the operation's own rule, else its tool's, else its group's Default (or the Connection's tool mode, for a grant with no access of its own), with Ask always, Ask once and remembered answers.
2. Every grant, from the company policy and the agent policy, that covers the operation opens it, as allowed, when every person the Agent acts for holds one of its roles.
3. A rule a person set, of the operation or of the tool it follows, that is stricter than the result still stands: a grant opens only what the description, a Default or a tool mode gave, never what a person chose.
4. Every restrict, from either policy, that covers the call refuses it when any person the Agent acts for holds none of its roles.

So a restrict always beats a grant: a company restrict binds every Agent, an agent policy's grant never loosens it, and an agent policy's restrict narrows even the company's grants for its Agent.
Nobody at all behind the call gets no grant and is refused by every restrict that covers it.
A grant covers the operation it names, or every operation of the tool it names whole, or every call of the Agent where it names no operation; a grant of one operation never opens the unknown operation, which could be another one.
A restrict of one operation also covers the unknown operation of its tool, which could be that operation.
A grant with no access of its own, which follows the Connection's tool mode, is opened only when every operation of the call is.
An operation a grant opens is allowed outright, so it is not asked about and no remembered answer applies to it; an ask the result keeps asks as before.

A tool rule's own deny keeps its reason.
An allow, an ask or a remembered allow that a restrict refuses becomes a deny, the company's restrict named before the Agent's own.
A refusal by a company restrict quotes the policy's sentence and names the person, such as `the company security policy says: "Only testers may close issues." and alice does not hold tester`, or says nobody signed in is behind the call, and says only an Operator changes the policy.
A refusal by an agent policy's restrict quotes it the same way, as `the agent's policy says: "Only testers label issues from this agent." and alice does not hold tester`, and says only the agent's owner changes it, in the agent's General settings.
The decision of a call a grant opened names the grant, its policy and its sentence.
The rules go to the policy's data with the tool rules: the company's under `company`, each Agent's own under `agent_policies`, and the Agents that have Sentry on under `sentry_agents`; a write of either policy's rules, a deleted Agent's policy, or a change of an Agent's Sentry switch pushes a new data version.

### The data check

The company security policy can also say which data may leave, such as "Personal data may not leave the company.".
Such data rules are Sentry's own: they are not stored in the database, not shown in any screen and not sent to the policy.
The gate asks **Sentry's data check** about them instead, for an Agent with Sentry on, on an install with Sentry ([sentry](sentry.md)), or whose Helm `apiServer.sentry.dataCheck.url` names a check installed apart.

Once the policy allows a call, or before it asks for an approval, the gate sends each tool call of the body to the check, `POST /v1/data-check` with the install's data check token as a bearer (Helm `apiServer.sentry.dataCheck.tokenSecret`).
The question names the Agent by id and name, the Connection whose grant decided the call by id and name, the host, the tool, its operations, the people the Agent acts for, or null, and the call's arguments as the body the gateway sent carries them.
The check answers `{"verdict": "allow"}`, `{"verdict": "deny", "policy": [sentences], "carries": what}` or `{"verdict": "undecided"}`.
A deny refuses the call, quoting the policy's sentence and what the call carries, such as `the company security policy says: "Personal data may not leave the company." and this call carries personal contact details`, and says only an Operator changes the policy.
A company policy with no data rule refuses nothing here.
The check runs before the approval, so nobody is asked about a call it refuses, and an approval never releases data it would refuse; the approved call then still passes the egress rules.
A call the policy refuses never reaches the check, and an Agent with Sentry off is not checked.
The check fails closed: an answer that is undecided, an error status, an answer that is not a verdict, no answer within the timeout (Helm `apiServer.sentry.dataCheck.timeoutSeconds`, 6 seconds), a check that cannot be reached or an install with no token refuses the call with a retry.

### The people the Agent acts for

The policy's input names the people the Agent acts for, so a rule can depend on the person who asked.
A call is decided for the people of the Session that made it, not for every open turn of the Agent.
They come from the chat relay's record of open turns, kept per Session, which the gate reads in the same process ([agent-editors](agent-editors.md#who-did-what)): the Sender of each running prompt of that Session, and anyone who steered it.
Each person is their Keycloak username and the realm roles in the token they signed in with, which the api-server verified when the relay socket opened.
A sign-in with an API key carries no realm roles.

The runtime gives each Session an opaque **Session reference**.
A Connection's call names its Session by the **Session token**, in the header `x-platform-session-token`, never by the plain reference.
The token is a JWT signed with HMAC-SHA256 that names the Agent, the Session reference and when it was issued.
The api-server signs it with a key only it holds, the install Secret `<release>-apiserver-session-tokens`, which the chart generates and keeps across upgrades.
The runtime asks for a Session's token on the Agent's own harness route (`sessionTokens.v1.issue`), which the mesh admits only from that Agent's gateway, and the api-server signs it for the Agent the route names.
A harness reads an entry's headers once for the life of a Session, so the token is per Session, not per turn, and has no expiry.
The runtime waits for it before it sends the Session's `session/new`, `session/load` or `session/resume`, and frames to the harness after that one wait behind it, in order; when the api-server gives none within five seconds, the Session starts without one.

Every Connection's entry the runtime writes carries the token, and the platform's own entry carries the plain reference, which the platform's own MCP server reads for its tools.
A harness that takes MCP servers in its `session/new`, `session/load` and `session/resume` gets every entry there with its header, and a harness whose entries name variables, as Pi's do, gets the reference on the platform's entry of its file and the token on every Connection's, filled in per Session.
Bob lets its own file outrank a Session's entries, so its chat process hides from the file every entry the runtime wrote, as it hides the platform's own.
The gateway's check hands the token to the gate, and each Connection's chain removes it, and the reference, before the call goes upstream, so the server the Connection names never sees either.

The gate checks the token's signature and that its Agent is the calling Agent, then asks the Agent's runtime which Session its reference names (`sessions.byRef`) and keeps the answer.
A call with no token, a malformed, altered or wrongly signed one, one signed for another Agent, one whose reference the runtime does not know or cannot answer for, a scheduled run's or a channel turn without a signed-in Sender acts for nobody, and gives people null, even while someone's turn is open in another Session.
The gate never reads a plain reference for a Connection's call, so a reference a call claims decides nothing.

The token keeps a call from naming a Session it was not given: nobody can guess one, alter its reference to another Session's or its Agent to another Agent, or make one without the api-server's key.
It does not separate the Sessions of one Agent from each other.
They share the Agent's machine, so a process there can read the tokens of all its Sessions, and can ask the Agent's harness route for the token of any reference it knows.
So this attributes calls correctly for an Agent that behaves, and it is not a boundary between Sessions of one Agent.
The rules of the company security policy and of the agent policy read the people.

## Guarantees

- A new grant never starts looser than its Connection's tool mode.
- Only the Connection's owner sets a grant's tool access, or Sentry from the description of an Agent with Sentry on, and every change is written to the security log.
- Every remembered answer, and every reset of one (Ask again or a change of the rule's mode), is written to the security log.
- A rule from the description never overrides or deletes a rule a person set, and every write of rules from the description is written to the security log.
- The Sentry API refuses every request without the install's service token, and no ingress routes to its port.
- No rule is decided by an answer given under another mode.
- The gateway reads which grants limit a request on every request, with no cache; an access it cannot read blocks every tool.
- A tool call the policy cannot decide is refused with a retry: the sidecar unreachable, no decision, or a decision from data older than the last change.
- Approve once sends exactly one call.
- Company rules are written by Sentry alone, through the Sentry API, for the policy version an Operator saved, and nobody edits one in the app.
- An Agent's policy is changed by its owner alone, every save is written to the security log, and its rules are written by Sentry alone, through the Sentry API, for the version the owner saved.
- On an Agent with Sentry on and an install with a data check, no tool call is sent or held for approval without an allow from the data check.
- The people the Agent acts for are the Senders the relay stamped and the realm roles of their verified sign-in, never a Sender the client claims.
- A Connection's tool call is decided for the people of a Session only when it carries a Session token the api-server signed for the calling Agent; any other call acts for nobody.

## Related

- [connections](connections.md): Connections, grants and their MCP servers.
- [security-and-credentials](security-and-credentials.md): the egress gate that runs the tool-access step.
- [slack-owner-requests](slack-owner-requests.md): how a tool-call approval reaches the owner in Slack.
- [sentry](sentry.md): the extension that writes the rules from the description and the policies, and answers the data check.
