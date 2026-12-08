export interface OpaClient {
  evaluate(path: string, input: unknown): Promise<unknown>;
}

const DEFAULT_TIMEOUT_MS = 2_000;

/* UNIT_BOUNDARY_DESCRIPTION: the REST API of one OPA server: `evaluate` answers the value of a rule for an input, undefined when the rule has none. It throws when the server cannot be reached, does not answer within the timeout, or answers with an error status, so a caller cannot read a failure as an answer. */
export function createOpaClient(opts: {
  url: string;
  timeoutMs?: number;
}): OpaClient {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async evaluate(path, input) {
      const response = await fetch(
        new URL(`/v1/data/${path}`, opts.url).toString(),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input }),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
      if (!response.ok) {
        const text = (await response.text()).slice(0, 200);
        throw new Error(
          `OPA answered POST ${path} with ${response.status}: ${text}`,
        );
      }
      const answer: unknown = await response.json();
      return typeof answer === "object" && answer !== null
        ? (answer as { result?: unknown }).result
        : undefined;
    },
  };
}
