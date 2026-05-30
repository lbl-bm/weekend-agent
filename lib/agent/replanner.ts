// 重规划：根据 ReplanContext 生成"剩余时间窗"的新方案
import type OpenAI from "openai";
import { chat } from "../deepseek";
import { TOOL_SCHEMAS, READ_ONLY_TOOLS } from "../tools/schemas";
import { callTool } from "../tools/mock-apis";
import { REPLANNER_SYSTEM } from "./prompts";
import type {
  FinalPlan,
  ToolCallLog,
  Scenario,
  ReplanContext,
} from "../types";

const MAX_LOOPS = 8;

export async function runReplanner(
  scenario: Scenario,
  ctx: ReplanContext,
  onLog?: (l: ToolCallLog) => void,
): Promise<{ plan: FinalPlan; logs: ToolCallLog[]; raw: string }> {
  const planTools = TOOL_SCHEMAS.filter((t) =>
    READ_ONLY_TOOLS.has(t.function.name),
  );

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: REPLANNER_SYSTEM },
    {
      role: "user",
      content: `场景：${scenario}\n当前时间：${ctx.current_time}\n原方案：${JSON.stringify(ctx.original_plan)}\n已成功（不可撤销，需保留）：${JSON.stringify(ctx.completed)}\n阻塞原因：${JSON.stringify(ctx.blocked)}\n请输出新的 FinalPlan JSON。`,
    },
  ];
  const logs: ToolCallLog[] = [];

  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const resp = await chat({
      messages,
      tools: planTools,
      temperature: 0.3,
    });
    const msg = resp.choices[0].message;
    messages.push(msg);

    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      const raw = (msg.content ?? "").trim();
      const jsonStr = stripJsonFence(raw);
      try {
        const plan = JSON.parse(jsonStr) as FinalPlan;
        return { plan, logs, raw };
      } catch (e: any) {
        messages.push({
          role: "user",
          content: `JSON 解析失败：${e.message}。只输出对象本体。`,
        });
        continue;
      }
    }

    for (const c of calls) {
      const name = c.function.name;
      let args: any = {};
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {
        args = {};
      }
      if (!READ_ONLY_TOOLS.has(name)) {
        const log: ToolCallLog = {
          name,
          args,
          result: { error: `Replan 阶段禁止 ${name}` },
          ok: false,
          ms: 0,
        };
        logs.push(log);
        onLog?.(log);
        messages.push({
          role: "tool",
          tool_call_id: c.id,
          content: JSON.stringify(log.result),
        });
        continue;
      }
      const log = await callTool(name, args);
      logs.push(log);
      onLog?.(log);
      messages.push({
        role: "tool",
        tool_call_id: c.id,
        content: JSON.stringify(log.result),
      });
    }
  }
  throw new Error("Replanner 超过最大循环次数");
}

function stripJsonFence(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1] : s.trim();
}
