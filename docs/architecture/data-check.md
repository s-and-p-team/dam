# Data check

Last verified: 2026-12-09

The company security policy can also say which data may leave, such as "Personal data may not leave the company.".
Such **data rules** are Sentry's own.
The gate asks **Sentry's data check** about them, once the policy allows a call and before any approval.

## How it works

Data rules are not stored in the database, not shown in any screen and not sent to the policy.
The gate asks Sentry's data check about them instead, for an Agent with Sentry on.
It does so on an install with Sentry ([sentry](sentry.md)), or one whose Helm `apiServer.sentry.dataCheck.url` names a check installed apart.

Once the policy allows a call, or before it asks for an approval, the gate sends each tool call of the body to the check.
It calls `POST /v1/data-check` with the install's data check token as a bearer (Helm `apiServer.sentry.dataCheck.tokenSecret`).
The question names the Agent by id and name, and the Connection whose grant decided the call by id and name.
It also names the host, the tool, its operations, and the people the Agent acts for, or null.
It carries the call's arguments as the body the gateway sent carries them.

The check answers `{"verdict": "allow"}`, `{"verdict": "deny", "policy": [sentences], "carries": what}` or `{"verdict": "undecided"}`.
A deny refuses the call, quoting the policy's sentence and what the call carries.
An example is `the company security policy says: "Personal data may not leave the company." and this call carries personal contact details`.
The refusal says only an Operator changes the policy.
A company policy with no data rule refuses nothing here.

The check runs before the approval, so nobody is asked about a call it refuses.
An approval never releases data it would refuse, and the approved call then still passes the egress rules.
A call the policy refuses never reaches the check, and an Agent with Sentry off is not checked.
The check fails closed, and refuses the call with a retry.
That happens on an answer that is undecided, an error status, or an answer that is not a verdict.
It also happens on no answer within the timeout (Helm `apiServer.sentry.dataCheck.timeoutSeconds`, 6 seconds).
So does a check that cannot be reached, or an install with no token.

## Guarantees

- On an Agent with Sentry on and an install with a data check, no tool call is sent or held for approval without an allow from the data check.
- Data rules never reach the platform's database.

## Related

- [sentry](sentry.md): the extension that answers the data check.
- [company-security-policy](company-security-policy.md): where the data rules are written.
- [policy-decisions](policy-decisions.md): the decision that runs before the check.
- [security-and-credentials](security-and-credentials.md): the egress gate that asks it.
