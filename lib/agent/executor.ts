// Execute 阶段：ReAct 循环执行已确认方案。
// 三大新能力：
//   1. 重试：retryable 失败自动重试（同参数）一次
//   2. 候选切换：sold_out / no_seat 失败时从 candidates 取下一个 ref_id
//   3. Saga 回滚：service_5xx + 重试失败 → 标记 catastrophic，倒序补偿已成功步骤
//   4. Replan：catastrophic 时抛 ReplanNeeded，让外层重排时间线
import type OpenAI from "openai";
import { chat } from "../deepseek";
import {
  TOOL_SCHEMAS,
  READ_ONLY_TOOLS,
  SIDE_EFFECT_TOOLS,
  COMPENSATION_MAP,
} from "../tools/schemas";
import { callTool } from "../tools/mock-apis";
import { EXECUTOR_SYSTEM } from "./prompts";
import type {
  FinalPlan,
  ToolCallLog,
  Scenario,
  CompletedAction,
} from "../types";

const MAX_LOOPS = 16;

export type ExecEvent =
  | { kind: "log"; log: ToolCallLog }
  | { kind: "retry"; tool: string; attempt: number; reason: string }
  | { kind: "switch_candidate"; tool: string; from: string; to: string }
  | { kind: "saga_start"; reason: string; steps: CompletedAction[] }
  | { kind: "saga_step"; ok: boolean; tool: string; ref_id: string; message?: string }
  | { kind: "saga_done"; rolled_back: number }
  | { kind: "replan_needed"; reason: string };

export class ReplanNeededError extends Error {
  completed: CompletedAction[];
  blockedReason: string;
  constructor(reason: string, completed: CompletedAction[]) {
    super(`REPLAN_NEEDED: ${reason}`);
    this.completed = completed;
    this.blockedReason = reason;
  }
}

export async function runExecutor(
  scenario: Scenario,
  plan: FinalPlan,
  contactName: string,
  emit?: (e: ExecEvent) => void,
): Promise<{
  summary: string;
  logs: ToolCallLog[];
  completed: CompletedAction[];
}> {
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: EXECUTOR_SYSTEM },
    {
      role: "user",
      content: `场景：${scenario}\n确认的方案：\n${JSON.stringify(plan, null, 2)}\n请按 pending_actions 执行下单/预订。联系电话填 13800000000。\n注意：当某个工具返回 ok=false 且 retryable=true 时立即重试一次；返回 sold_out / no_seat 时从 candidates 切换同类型下一个 ref_id 重试。`,
    },
  ];

  const logs: ToolCallLog[] = [];
  const completed: CompletedAction[] = [];
  // 用于"候选切换"：记录每类工具已尝试过的 ref_id
  const triedRefs: Record<string, Set<string>> = {};

  for (let loop = 0; loop < MAX_LOOPS; loop++) {
    const resp = await chat({
      messages,
      tools: TOOL_SCHEMAS,
      temperature: 0.2,
    });
    const msg = resp.choices[0].message;
    messages.push(msg);

    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      const content = (msg.content ?? "").trim();
      // 模型可能输出 [REPLAN_NEEDED] 信号
      if (content.startsWith("[REPLAN_NEEDED]")) {
        const reason = content.slice("[REPLAN_NEEDED]".length).trim();
        await rollback(completed, logs, emit);
        emit?.({ kind: "replan_needed", reason });
        throw new ReplanNeededError(reason, completed);
      }
      return { summary: content || "（执行完成）", logs, completed };
    }

    for (const c of calls) {
      const name = c.function.name;
      let args: any = {};
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {
        args = {};
      }
      if (!READ_ONLY_TOOLS.has(name) && !SIDE_EFFECT_TOOLS.has(name)) {
        const log: ToolCallLog = {
          name,
          args,
          result: { error: `Executor 阶段禁止调用 ${name}（仅副作用工具+检索）` },
          ok: false,
          ms: 0,
        };
        logs.push(log);
        emit?.({ kind: "log", log });
        messages.push({
          role: "tool",
          tool_call_id: c.id,
          content: JSON.stringify(log.result),
        });
        continue;
      }

      // 程序化重试 + 候选切换 wrapper
      const refKey = inferRefId(args);
      if (refKey) {
        triedRefs[name] ??= new Set();
        triedRefs[name].add(refKey);
      }

      let log = await callTool(name, args);
      log.attempt = 1;
      logs.push(log);
      emit?.({ kind: "log", log });

      // 重试一次（如果可重试）
      if (!log.ok && log.result?.retryable) {
        emit?.({
          kind: "retry",
          tool: name,
          attempt: 2,
          reason: log.result?.reason ?? "unknown",
        });
        const retry = await callTool(name, args);
        retry.attempt = 2;
        logs.push(retry);
        emit?.({ kind: "log", log: retry });
        log = retry;
      }

      // 仍失败：candidate 切换（仅适用于 sold_out / no_seat）
      if (
        !log.ok &&
        (log.result?.reason === "sold_out" ||
          log.result?.reason === "no_seat")
      ) {
        const nextArgs = pickNextCandidate(name, args, plan, triedRefs[name]);
        if (nextArgs) {
          const nextRef = inferRefId(nextArgs);
          emit?.({
            kind: "switch_candidate",
            tool: name,
            from: refKey ?? "?",
            to: nextRef ?? "?",
          });
          if (nextRef) triedRefs[name].add(nextRef);
          const swapped = await callTool(name, nextArgs);
          swapped.attempt = 3;
          logs.push(swapped);
          emit?.({ kind: "log", log: swapped });
          log = swapped;
        }
      }

      // catastrophic 判定：仍失败 + service_5xx → saga + replan
      if (!log.ok && log.result?.reason === "service_5xx") {
        await rollback(completed, logs, emit);
        const reason = `${name} 服务不可用：${log.result?.message}`;
        emit?.({ kind: "replan_needed", reason });
        throw new ReplanNeededError(reason, completed);
      }

      // 成功 → 进 completed 栈
      if (log.ok && SIDE_EFFECT_TOOLS.has(name) && COMPENSATION_MAP[name]) {
        const compMeta = COMPENSATION_MAP[name];
        const refId = log.result?.[compMeta.resultKey];
        completed.push({
          tool: name,
          args,
          result: log.result,
          ref_id: refId,
        });
      }

      messages.push({
        role: "tool",
        tool_call_id: c.id,
        content: JSON.stringify(log.result),
      });
    }
  }

  return {
    summary: "（执行循环达到上限，已尽力执行；请检查日志）",
    logs,
    completed,
  };
}

// 从一个工具调用的 args 提取它的 ref_id（用于"已尝试"集合）
function inferRefId(args: any): string | undefined {
  return (
    args?.restaurant_id ?? args?.attraction_id ?? args?.restaurant_booking_id
  );
}

// 从 plan.candidates 里挑一个还没试过的同类候选，复制 args 替换 ref_id
function pickNextCandidate(
  toolName: string,
  args: any,
  plan: FinalPlan,
  tried: Set<string>,
): any | null {
  if (toolName === "book_restaurant") {
    const next = plan.candidates.restaurants.find((r) => !tried.has(r.id));
    if (!next) return null;
    return { ...args, restaurant_id: next.id };
  }
  if (toolName === "book_attraction_ticket") {
    const next = plan.candidates.attractions.find((a) => !tried.has(a.id));
    if (!next) return null;
    return { ...args, attraction_id: next.id };
  }
  return null;
}

// Saga 倒序回滚
async function rollback(
  completed: CompletedAction[],
  logs: ToolCallLog[],
  emit?: (e: ExecEvent) => void,
) {
  if (completed.length === 0) return;
  emit?.({
    kind: "saga_start",
    reason: "下游不可恢复失败，启动 saga 倒序补偿",
    steps: completed.slice(),
  });
  let rolled = 0;
  for (let i = completed.length - 1; i >= 0; i--) {
    const step = completed[i];
    const meta = COMPENSATION_MAP[step.tool];
    if (!meta || !step.ref_id) continue;
    const compArgs = { [meta.argKey]: step.ref_id };
    const log = await callTool(meta.tool, compArgs);
    logs.push(log);
    emit?.({ kind: "log", log });
    emit?.({
      kind: "saga_step",
      ok: log.ok,
      tool: meta.tool,
      ref_id: step.ref_id,
      message: log.ok ? "已撤销" : log.result?.message,
    });
    if (log.ok) rolled++;
  }
  emit?.({ kind: "saga_done", rolled_back: rolled });
}
