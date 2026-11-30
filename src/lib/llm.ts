/**
 * Every model call Otto makes goes through the Claude API, server-side. The desktop
 * app is a shell around the hosted site, so the key lives only in Vercel's env
 * (ANTHROPIC_API_KEY) and never ships in the installer.
 *
 * One cheap, fast, vision-capable model with tool calling: Claude Haiku 5.5 with
 * thinking off reads a screenshot, picks a tool, and answers in a second or two.
 * Override with OTTO_MODEL.
 */
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.OTTO_MODEL || "claude-haiku-5-5";

let client: Anthropic | null = null;
const claude = () => (client ??= new Anthropic());

export type Image = { mediaType: string; data: string };

/** A tool in the shape the prompts define it (name/description/input_schema). */
export type ToolDef = { name: string; description: string; input_schema: object };

export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> };

function userContent(text: string, image?: Image | null): Anthropic.ContentBlockParam[] {
  const content: Anthropic.ContentBlockParam[] = [];
  // Screenshot first so the model reads it as context for the question.
  if (image) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: image.mediaType as Anthropic.Base64ImageSource["media_type"], data: image.data },
    });
  }
  content.push({ type: "text", text });
  return content;
}

/**
 * Stream a completion: text chunks as they arrive, then each tool call once the
 * message is complete. Throws before the first event if the model won't answer,
 * so the caller can report it.
 */
export async function* streamChat(opts: {
  system: string;
  text: string;
  image?: Image | null;
  maxTokens: number;
  tools?: ToolDef[];
}): AsyncGenerator<StreamEvent> {
  const stream = claude().messages.stream({
    model: MODEL,
    max_tokens: opts.maxTokens,
    // Thinking off: Otto answers live while the user waits, and the routing is simple.
    thinking: { type: "disabled" },
    system: opts.system,
    ...(opts.tools?.length
      ? { tools: opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Tool.InputSchema })) }
      : {}),
    messages: [{ role: "user", content: userContent(opts.text, opts.image) }],
  });
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      yield { type: "text", text: event.delta.text };
    }
  }
  const final = await stream.finalMessage();
  for (const block of final.content) {
    if (block.type === "tool_use" && block.input && typeof block.input === "object") {
      yield { type: "tool", name: block.name, input: block.input as Record<string, unknown> };
    }
  }
}

/** Stream plain text only (the public demo: no tools). */
export async function* streamDemo(opts: {
  system: string;
  text: string;
  image?: Image | null;
  maxTokens: number;
}): AsyncGenerator<string> {
  for await (const e of streamChat(opts)) if (e.type === "text") yield e.text;
}

/** One non-streamed completion that should come back as a JSON object. */
export async function completeJson(opts: {
  system: string;
  text: string;
  image?: Image | null;
  maxTokens: number;
}): Promise<string> {
  const res = await claude().messages.create({
    model: MODEL,
    max_tokens: opts.maxTokens,
    thinking: { type: "disabled" },
    system: `${opts.system}\n\nReply with a single JSON object and nothing else.`,
    messages: [{ role: "user", content: userContent(opts.text, opts.image) }],
  });
  return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}
