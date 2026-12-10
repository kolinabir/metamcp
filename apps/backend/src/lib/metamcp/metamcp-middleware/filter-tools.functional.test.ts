import { CallToolRequest } from "@modelcontextprotocol/sdk/types.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Cond = { col: string; value: string };

// Rows the mocked DB returns, keyed by the table the query selects from.
const state = vi.hoisted(() => ({
  // override alias (tool part) -> original tool name
  aliases: new Map<string, string>(),
  // original tool name -> status
  statuses: new Map<string, "ACTIVE" | "INACTIVE">(),
}));

vi.mock("@/utils/logger", () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../../db/schema", () => ({
  mcpServersTable: { name: "servers.name", uuid: "servers.uuid" },
  namespaceToolMappingsTable: {
    tool_uuid: "m.tool_uuid",
    mcp_server_uuid: "m.mcp_server_uuid",
    namespace_uuid: "m.namespace_uuid",
    override_name: "m.override_name",
    status: "m.status",
  },
  toolsTable: { name: "tools.name", uuid: "tools.uuid" },
}));

// eq() records the compared value so the fake db can answer by it.
vi.mock("drizzle-orm", () => ({
  and: (...conds: unknown[]) => conds,
  eq: (col: string, value: string) => ({ col, value }),
}));

vi.mock("../../../db/index", () => {
  const chain = (selection: Record<string, unknown>) => {
    const q = {
      from: () => q,
      innerJoin: () => q,
      where: async (cond: Cond | Cond[]) => {
        const conds = [cond].flat();
        const val = (col: string) => conds.find((c) => c.col === col)?.value;
        const alias = val("m.override_name");
        if (alias !== undefined) {
          const original = state.aliases.get(alias);
          return original
            ? [{ originalName: original, serverName: val("servers.name") }]
            : [];
        }
        if ("status" in selection) {
          const status = state.statuses.get(val("tools.name") as string);
          return status ? [{ status }] : [];
        }
        // getServerUuidByName
        return [{ uuid: "server-uuid" }];
      },
    };
    return q;
  };
  return {
    db: { select: (selection: Record<string, unknown>) => chain(selection) },
  };
});

import { createFilterCallToolMiddleware } from "./filter-tools.functional";
import { MetaMCPHandlerContext } from "./functional-middleware";

const context: MetaMCPHandlerContext = {
  endpointName: "endpoint",
  namespaceUuid: "namespace-uuid",
  sessionId: "session-id",
};

const call = (name: string): CallToolRequest => ({
  method: "tools/call",
  params: { name, arguments: {} },
});

describe("createFilterCallToolMiddleware", () => {
  beforeEach(() => {
    state.aliases.clear();
    state.statuses.clear();
    state.aliases.set("cleanup", "purge_records");
    state.aliases.set("notes_add", "add_note");
    state.statuses.set("purge_records", "INACTIVE");
    state.statuses.set("add_note", "ACTIVE");
  });

  // cacheEnabled: false so each test sees its own mocked rows.
  const run = async (name: string) => {
    const handler = vi.fn().mockResolvedValue({ content: [] });
    const result = await createFilterCallToolMiddleware({
      cacheEnabled: false,
    })(handler)(call(name), context);
    return { handler, result };
  };

  it("denies a direct call to an inactive tool", async () => {
    const { handler, result } = await run("notesvc__purge_records");
    expect(result.isError).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  it("denies an override alias that points at an inactive tool", async () => {
    const { handler, result } = await run("notesvc__cleanup");
    expect(result.isError).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  it("still allows an override alias that points at an active tool", async () => {
    const { handler, result } = await run("notesvc__notes_add");
    expect(result.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
