// Execute SSE：执行 + chaos + saga + replan
import { runExecutor, ReplanNeededError } from "@/lib/agent/executor";
import { runReplanner } from "@/lib/agent/replanner";
import { setChaos } from "@/lib/tools/mock-apis";
import type {
  FinalPlan,
  Scenario,
  ChaosConfig,
  ReplanContext,
} from "@/lib/types";

export const runtime = "nodejs";
// Vercel Hobby 计划 Node Function 上限 60s；Pro 可调到 300s
export const maxDuration = 60;

export async function POST(req: Request) {
  const body = (await req.json()) as {
    scenario: Scenario;
    plan: FinalPlan;
    contact: string;
    chaos?: ChaosConfig;
  };

  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (event: string, data: any) => {
        controller.enqueue(
          enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };
      try {
        // 启用 chaos（如果开启）
        const chaosCfg: ChaosConfig =
          body.chaos ?? { enabled: false, level: "medium" };
        setChaos(chaosCfg);
        send("start", { contact: body.contact, chaos: chaosCfg });

        let currentPlan: FinalPlan = body.plan;
        let replanRound = 0;

        while (true) {
          try {
            const { summary, logs, completed } = await runExecutor(
              body.scenario,
              currentPlan,
              body.contact,
              (e) => send(e.kind, e),
            );
            send("summary", {
              summary,
              log_count: logs.length,
              completed,
              replan_rounds: replanRound,
            });
            send("done", { ok: true });
            break;
          } catch (err) {
            if (err instanceof ReplanNeededError && replanRound < 1) {
              replanRound++;
              send("replan_start", {
                round: replanRound,
                reason: err.blockedReason,
                completed: err.completed,
              });
              // saga 已经回滚 → completed 中的成功步骤实际已被撤销
              // 因此 replan 时把 completed 视为空（一切重来）
              const ctx: ReplanContext = {
                original_plan: currentPlan,
                completed: [], // 已回滚
                blocked: [
                  { action: "executor", reason: err.blockedReason },
                ],
                current_time: "17:35",
              };
              const { plan: newPlan } = await runReplanner(
                body.scenario,
                ctx,
                (l) => send("tool", l),
              );
              send("replan_plan", { plan: newPlan });
              currentPlan = newPlan;
              // 关掉 chaos，避免重排后又 chaos 死循环（演示一次足够）
              setChaos({ enabled: false, level: "low" });
              continue;
            }
            throw err;
          }
        }
      } catch (e: any) {
        send("error", { message: e?.message ?? String(e) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
