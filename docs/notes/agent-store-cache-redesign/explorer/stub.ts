export const hooks: { read: (kind: "fleet" | "one", id?: string) => Promise<unknown> } = {
  read: () => { throw new Error("no hook"); },
};
export const readAgentRows = (_tx: unknown) => hooks.read("fleet");
export const readOneAgent = (_db: unknown, id: string) => hooks.read("one", id);
export const resourceFromRows = (row: any) => ({
  metadata: { name: row.agent.id, resourceVersion: String(row.v), labels: {}, annotations: {} },
  spec: { v: row.v },
  status: {},
});
