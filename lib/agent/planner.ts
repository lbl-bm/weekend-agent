// Plan 阶段：ReAct 循环让 LLM 调若干检索工具，最后输出结构化方案 JSON
import type OpenAI from "openai";
import { chat } from "../deepseek";
import { TOOL_SCHEMAS, READ_ONLY_TOOLS } from "../tools/schemas";
import { callTool } from "../tools/mock-apis";
import { PLANNER_SYSTEM_BASE, PERSONA_INSTRUCTIONS } from "./prompts";
import type {
  FinalPlan,
  ToolCallLog,
  Scenario,
  PlannerPersona,
} from "../types";

const MAX_LOOPS = 12;
// 在第几轮后强制让模型停止再调用工具，必须输出 JSON
const FORCE_OUTPUT_AFTER = 6;

export async function runPlanner(
  scenario: Scenario,
  userMessage: string,
  opts: {
    persona?: PlannerPersona;
    onLog?: (l: ToolCallLog) => void;
  } = {},
): Promise<{
  plan: FinalPlan;
  logs: ToolCallLog[];
  raw: string;
  persona: PlannerPersona;
  persona_label: string;
}> {
  const persona = opts.persona ?? "experience";
  const personaInfo = PERSONA_INSTRUCTIONS[persona];

  const planTools = TOOL_SCHEMAS.filter((t) =>
    READ_ONLY_TOOLS.has(t.function.name),
  );

  const systemPrompt = `${PLANNER_SYSTEM_BASE}\n\n## 当前 persona：${personaInfo.label}\n${personaInfo.goal}`;

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `场景：${scenario === "family" ? "家庭（带 5 岁孩子和减肥中的老婆）" : "朋友（共 4 人 2男2女）"}\n用户原话：${userMessage}\n请开始规划。当前你的 persona 是【${personaInfo.label}】。`,
    },
  ];

  const logs: ToolCallLog[] = [];

  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    // 当循环到达上限附近时：强制收敛 —— 禁止再调用工具，且强制 JSON 输出
    const forceFinalize = loop >= FORCE_OUTPUT_AFTER;
    const resp = await chat({
      messages: forceFinalize
        ? [
            ...messages,
            {
              role: "user",
              content:
                "请立刻停止调用任何工具，根据现有信息直接输出最终方案。只输出 JSON 对象本体，不要任何前缀/后缀文字，不要 markdown 代码块。",
            },
          ]
        : messages,
      tools: forceFinalize ? undefined : planTools,
      tool_choice: forceFinalize ? "none" : undefined,
      response_format: forceFinalize ? { type: "json_object" } : undefined,
      temperature: forceFinalize ? 0.1 : 0.4,
    });
    const msg = resp.choices[0].message;
    messages.push(msg);

    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      const raw = (msg.content ?? "").trim();
      const jsonStr = extractJson(raw);
      try {
        const plan = JSON.parse(jsonStr) as FinalPlan;
        return {
          plan,
          logs,
          raw,
          persona,
          persona_label: personaInfo.label,
        };
      } catch (e: any) {
        messages.push({
          role: "user",
          content: `你刚才的输出不是合法 JSON：${e.message}。请只输出 JSON 对象本体，不要任何额外文字或代码块。`,
        });
        continue;
      }
    }

    // 如果已经在 forceFinalize 阶段还在调工具，丢掉这些 call、再来一轮硬约束
    if (forceFinalize) {
      messages.push({
        role: "user",
        content:
          "已要求你停止再调用工具。忽略上一次工具调用，立即输出最终 JSON 方案，不要再 call function。",
      });
      continue;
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
          result: { error: `Plan 阶段禁止调用 ${name}` },
          ok: false,
          ms: 0,
        };
        logs.push(log);
        opts.onLog?.(log);
        messages.push({
          role: "tool",
          tool_call_id: c.id,
          content: JSON.stringify(log.result),
        });
        continue;
      }
      const log = await callTool(name, args);
      logs.push(log);
      opts.onLog?.(log);
      messages.push({
        role: "tool",
        tool_call_id: c.id,
        content: JSON.stringify(log.result),
      });
    }
  }

  throw new Error("Planner 超过最大循环次数仍未输出方案");
}

function extractJson(s: string): string {
  const trimmed = s.trim();
  // 1) 完整 ```json``` 代码块
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/;
  const m = trimmed.match(fence);
  if (m) return m[1];
  // 2) 任意位置的 ```json ... ```
  const innerFence = /```(?:json)?\s*([\s\S]*?)\s*```/;
  const m2 = trimmed.match(innerFence);
  if (m2) return m2[1];
  // 3) 用括号配对从第一个 { 抓到最外层匹配的 }
  const start = trimmed.indexOf("{");
  if (start >= 0) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return trimmed.slice(start, i + 1);
      }
    }
  }
  return trimmed;
}

function stripJsonFence(s: string): string {
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/;
  const m = s.match(fence);
  return m ? m[1] : s;
}
