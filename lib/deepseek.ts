import OpenAI from "openai";

export const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-v4-flash";

export const ds = new OpenAI({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
});

// 简单的 chat 包装；保留 messages 与 tools，使我们可以做 ReAct 循环
export async function chat(params: {
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
  tool_choice?: OpenAI.Chat.Completions.ChatCompletionToolChoiceOption;
  response_format?: { type: "json_object" } | { type: "text" };
  temperature?: number;
}) {
  return ds.chat.completions.create({
    model: MODEL,
    messages: params.messages,
    tools: params.tools,
    tool_choice: params.tool_choice,
    response_format: params.response_format,
    temperature: params.temperature ?? 0.4,
  });
}
