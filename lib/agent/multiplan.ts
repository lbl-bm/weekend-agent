// 多方案竞标：3 个 persona 并行规划 → critic 打分 → 排序
import { runPlanner } from "./planner";
import { runCritic } from "./critic";
import { PERSONA_INSTRUCTIONS } from "./prompts";
import type {
  RankedPlan,
  Scenario,
  PlannerPersona,
  ToolCallLog,
} from "../types";

const PERSONAS: PlannerPersona[] = ["budget", "speed", "experience"];

export type MultiPlanEvent =
  | { kind: "persona_start"; persona: PlannerPersona; label: string }
  | {
      kind: "persona_log";
      persona: PlannerPersona;
      log: ToolCallLog;
    }
  | { kind: "persona_plan_done"; persona: PlannerPersona; label: string }
  | { kind: "scoring"; persona: PlannerPersona; label: string }
  | { kind: "ranked_plan"; ranked: RankedPlan }
  | { kind: "winner"; persona: PlannerPersona; label: string }
  | { kind: "error"; persona: PlannerPersona; message: string };

export async function runMultiPlan(
  scenario: Scenario,
  userMessage: string,
  emit: (e: MultiPlanEvent) => void,
): Promise<RankedPlan[]> {
  // 同时启动 3 个 planner
  const settled = await Promise.all(
    PERSONAS.map(async (persona) => {
      const label = PERSONA_INSTRUCTIONS[persona].label;
      emit({ kind: "persona_start", persona, label });
      try {
        const result = await runPlanner(scenario, userMessage, {
          persona,
          onLog: (log) =>
            emit({ kind: "persona_log", persona, log }),
        });
        emit({ kind: "persona_plan_done", persona, label });
        return { ok: true as const, label, ...result };
      } catch (e: any) {
        emit({
          kind: "error",
          persona,
          message: e?.message ?? String(e),
        });
        return { ok: false as const, persona, label, error: e };
      }
    }),
  );

  // 给每个成功的方案打分
  const ranked: RankedPlan[] = [];
  for (const r of settled) {
    if (!r.ok) continue;
    emit({ kind: "scoring", persona: r.persona, label: r.label });
    const scores = await runCritic(r.plan, scenario);
    const rp: RankedPlan = {
      persona: r.persona,
      persona_label: r.label,
      plan: r.plan,
      scores,
      logs: r.logs,
    };
    emit({ kind: "ranked_plan", ranked: rp });
    ranked.push(rp);
  }

  // 排序：rejected 在最后；否则按 total 降序
  ranked.sort((a, b) => {
    if (a.scores.rejected !== b.scores.rejected)
      return a.scores.rejected ? 1 : -1;
    return b.scores.total - a.scores.total;
  });

  if (ranked.length > 0 && !ranked[0].scores.rejected) {
    emit({
      kind: "winner",
      persona: ranked[0].persona,
      label: ranked[0].persona_label,
    });
  }

  return ranked;
}
