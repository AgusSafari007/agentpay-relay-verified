// Minimal MCP (Model Context Protocol) client over Streamable HTTP.
// Ported from the HSK AgentPay Relay `hspClient.js`: plain JSON-RPC 2.0
// POSTs, tool list read at connect time, required tools verified before
// any flow continues. The Concordium Agent Registry MCP server is
// stateless (no session header), which this client handles naturally.

export class McpError extends Error {
  status: number | null;
  body: string | null;
  constructor(message: string, { status = null, body = null }: { status?: number | null; body?: string | null } = {}) {
    super(message);
    this.name = "McpError";
    this.status = status;
    this.body = body;
  }
}

interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export class McpClient {
  baseUrl: string;
  clientInfo: { name: string; version: string };
  sessionId: string | null = null;
  nextId = 1;
  tools = new Map<string, McpTool>();

  constructor(baseUrl: string, { name = "agentpay-verified", version = "0.1.0" } = {}) {
    this.baseUrl = baseUrl;
    this.clientInfo = { name, version };
  }

  async #post(payload: unknown, { isNotification = false } = {}): Promise<any> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    let res: Response;
    try {
      res = await fetch(this.baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
    } catch (err: any) {
      throw new McpError(`Network error calling MCP at ${this.baseUrl}: ${err.message}`);
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    const text = await res.text();
    if (!res.ok) {
      const snippet = text.slice(0, 200).replace(/\s+/g, " ");
      throw new McpError(`MCP HTTP ${res.status} from ${this.baseUrl} — ${snippet}`, {
        status: res.status,
        body: snippet,
      });
    }
    if (isNotification || !text) return null;
    // Streamable HTTP may answer with JSON or with an SSE stream.
    if (res.headers.get("content-type")?.includes("text/event-stream")) {
      const dataLines = text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim());
      const last = dataLines[dataLines.length - 1];
      return last ? JSON.parse(last) : null;
    }
    return JSON.parse(text);
  }

  async #rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    const out = await this.#post({ jsonrpc: "2.0", id, method, params });
    if (out?.error) {
      throw new McpError(`MCP error in ${method}: ${JSON.stringify(out.error)}`);
    }
    return out?.result;
  }

  async connect(): Promise<any> {
    const init = await this.#rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: this.clientInfo,
    });
    await this.#post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { isNotification: true },
    );
    const listed = await this.#rpc("tools/list", {});
    for (const tool of listed?.tools || []) this.tools.set(tool.name, tool);
    return init;
  }

  requireTools(names: string[]): void {
    const missing = names.filter((n) => !this.tools.has(n));
    if (missing.length) {
      throw new McpError(
        `MCP server is missing required tools: ${missing.join(", ")}. ` +
          `Available: ${[...this.tools.keys()].join(", ") || "(none)"}`,
      );
    }
  }

  async callTool<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await this.#rpc("tools/call", { name, arguments: args });
    const textBlock = (result?.content || []).find((c: any) => c.type === "text");
    if (result?.isError) {
      throw new McpError(`MCP tool ${name} failed: ${textBlock?.text || "unknown error"}`);
    }
    if (textBlock) {
      try {
        return JSON.parse(textBlock.text);
      } catch {
        return { raw: textBlock.text } as T;
      }
    }
    return (result?.structuredContent || result) as T;
  }
}

// Read/check tools used by the badge gate and by registration lookups.
export const REGISTRY_READ_TOOLS = [
  "contract_info",
  "network_status",
  "check_badge",
  "check_account_badges",
  "get_badge_json",
  "verify_agent_card",
  "get_agent_wallet",
  "is_active",
  "agents_by_owner",
  "token_address",
  "agent_of",
  "get_metadata",
];

// Builder tools: each returns a sign-ready contract-update payload
// ({ contract_address, receive_name, parameter_hex, suggested_energy, sender }).
export const REGISTRY_BUILD_TOOLS = [
  "build_agent_card",
  "build_register",
  "build_set_agent_uri",
  "build_set_metadata",
  "build_set_agent_wallet",
  "set_agent_wallet_canonical_bytes",
  "build_cis8_canonical_bytes",
  "build_cis8_register",
  "build_set_external_reference",
];
