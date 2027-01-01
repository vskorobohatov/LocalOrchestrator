import type { OrchestratorConfig } from "../config.js";
import { PluginError, type Plugin, type PluginContext, type PluginResult, type PluginToolDefinition } from "./types.js";

const MAX_RESULTS_CEILING = 10;
const MAX_PAGE_CHARS_CEILING = 24_000;

interface FirecrawlWebResult {
  url?: unknown;
  title?: unknown;
  description?: unknown;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function compact(text: string): string {
  return text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Rejects non-http(s) targets before a request is made (SSRF guard). */
function safeHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PluginError(`"${raw.slice(0, 120)}" is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PluginError(`only http and https URLs can be fetched (got ${url.protocol})`);
  }
  return url;
}

export class WebSearchPlugin implements Plugin {
  readonly descriptor = {
    id: "web-search",
    name: "Web Search",
    description:
      "Lets the model search the web and read pages through Firecrawl, so answers can use current events, prices, specs and documentation instead of training-data guesses.",
    version: "1.0.0",
    tools: ["web_search", "web_fetch"],
  };

  readonly instruction = `# Plugin: web search (Firecrawl)

You can read the live internet with two tools:

- \`web_search\` - find pages for a query. Use it when the answer depends on current or
  specific information you cannot know reliably: news, prices, release dates, version
  numbers, benchmarks, documentation, or anything after your training cutoff. Write the
  query in English regardless of the language the user wrote in; several short queries
  beat one long one.
- \`web_fetch\` - read one URL as clean markdown. Use it after a search when a snippet is
  not enough, or when the user names a page directly.

Rules:
- Answer from your own knowledge when the question does not need the internet; do not
  search out of habit.
- Cite the sources you used as markdown links in your answer.
- If a search fails or returns nothing useful, say so plainly and answer from your own
  knowledge, marking what may be out of date. Never invent URLs or citations.`;

  private readonly config: OrchestratorConfig;

  constructor(config: OrchestratorConfig) {
    this.config = config;
  }

  keyConfigured(): boolean {
    return this.config.plugins.firecrawl.api_key.trim().length > 0;
  }

  get setupHint(): string {
    return "Runs on Firecrawl's free keyless tier (no account needed), capped per IP per day. Add FIRECRAWL_API_KEY to .env for higher limits.";
  }

  toolDefinitions(): PluginToolDefinition[] {
    return [
      {
        type: "function",
        function: {
          name: "web_search",
          description:
            "Search the web and return the most relevant pages with titles, URLs and excerpts. Use for current or specific facts you cannot know reliably.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query in English, regardless of the user's language" },
              limit: { type: "number", description: "How many results to return (1-10). Defaults to a small number." },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "web_fetch",
          description: "Fetch one web page and return its content as clean markdown. Use when a search snippet is not enough.",
          parameters: {
            type: "object",
            properties: { url: { type: "string", description: "The http(s) URL to read" } },
            required: ["url"],
          },
        },
      },
    ];
  }

  async execute(toolName: string, args: Record<string, unknown>, context: PluginContext): Promise<PluginResult> {
    if (toolName === "web_search") return this.search(args, context);
    if (toolName === "web_fetch") return this.fetchUrl(args, context);
    throw new PluginError(`unknown web search tool "${toolName}"`);
  }

  private get baseUrl(): string {
    return this.config.plugins.firecrawl.api_url.replace(/\/+$/, "");
  }

  private headers(): Record<string, string> {
    const key = this.config.plugins.firecrawl.api_key.trim();
    return {
      "Content-Type": "application/json",
      ...(key.length > 0 ? { Authorization: `Bearer ${key}` } : {}),
    };
  }

  /** Translates transport and API failures into PluginError. */
  private async post(route: string, body: Record<string, unknown>, timeoutMs: number, signal: AbortSignal): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${route}`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (error) {
      if (signal.aborted) throw new PluginError("web search was cancelled");
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new PluginError(`Firecrawl did not answer within ${Math.round(timeoutMs / 1000)}s`);
      }
      throw new PluginError(`could not reach Firecrawl: ${error instanceof Error ? error.message : String(error)}`);
    }

    const text = await response.text().catch(() => "");
    if (!response.ok) {
      const detail = text.slice(0, 200);
      if (response.status === 401 || response.status === 403) {
        throw new PluginError(`Firecrawl refused the request (${response.status}). ${detail}`);
      }
      if (response.status === 429) {
        throw new PluginError("Firecrawl rate limit reached - try again shortly, or add an API key for higher limits.");
      }
      throw new PluginError(`Firecrawl returned ${response.status}: ${detail}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      throw new PluginError("Firecrawl returned a malformed response");
    }
    if (typeof parsed !== "object" || parsed === null) throw new PluginError("Firecrawl returned a malformed response");
    const envelope = parsed as Record<string, unknown>;
    if (envelope["success"] !== true) {
      const error = typeof envelope["error"] === "string" ? envelope["error"] : "unknown error";
      throw new PluginError(`Firecrawl reported a failure: ${error.slice(0, 200)}`);
    }
    const data = envelope["data"];
    if (typeof data !== "object" || data === null) throw new PluginError("Firecrawl returned no data");
    return data as Record<string, unknown>;
  }

  private async search(args: Record<string, unknown>, context: PluginContext): Promise<PluginResult> {
    const query = asString(args["query"]);
    if (query.length === 0) throw new PluginError("web_search needs a non-empty query");
    if (query.length > 500) throw new PluginError("web_search query must be at most 500 characters");

    const fc = this.config.plugins.firecrawl;
    const requested = typeof args["limit"] === "number" && Number.isFinite(args["limit"]) ? Math.floor(args["limit"]) : fc.max_results;
    const limit = Math.min(Math.max(requested, 1), Math.min(fc.max_results, MAX_RESULTS_CEILING));

    context.onProgress?.(`searching the web for "${query.slice(0, 60)}"`);
    const data = await this.post("/search", { query, limit }, fc.timeout_seconds * 1000, context.signal);

    const rawResults = data["web"];
    if (!Array.isArray(rawResults)) throw new PluginError("Firecrawl returned no web results");

    const lines: string[] = [];
    for (const entry of rawResults.slice(0, limit)) {
      if (typeof entry !== "object" || entry === null) continue;
      const result = entry as FirecrawlWebResult;
      const url = asString(result.url);
      if (url.length === 0) continue;
      const title = asString(result.title) || url;
      const description = compact(asString(result.description)).slice(0, 600);
      lines.push(`- ${title}\n  ${url}${description.length > 0 ? `\n  ${description}` : ""}`);
    }

    if (lines.length === 0) {
      return { text: `The web search for "${query}" returned no usable results.`, summary: "no results" };
    }
    return {
      text: `Web results for "${query}":\n\n${lines.join("\n")}`,
      summary: `${lines.length} result(s)`,
    };
  }

  private async fetchUrl(args: Record<string, unknown>, context: PluginContext): Promise<PluginResult> {
    const raw = asString(args["url"]);
    if (raw.length === 0) throw new PluginError("web_fetch needs a url");
    const url = safeHttpUrl(raw);

    const fc = this.config.plugins.firecrawl;
    const cap = Math.min(fc.max_page_chars, MAX_PAGE_CHARS_CEILING);
    context.onProgress?.(`reading ${url.hostname}`);
    const data = await this.post("/scrape", { url: url.toString(), formats: ["markdown"] }, fc.timeout_seconds * 1000, context.signal);

    const markdown = compact(asString(data["markdown"]));
    if (markdown.length === 0) throw new PluginError(`Firecrawl could not extract readable content from ${url.hostname}`);

    const truncated = markdown.length > cap;
    const body = truncated ? `${markdown.slice(0, cap)}\n\n[content truncated]` : markdown;
    return {
      text: `Contents of ${url.toString()}:\n\n${body}`,
      summary: truncated ? `${cap} chars (truncated)` : `${markdown.length} chars`,
    };
  }
}