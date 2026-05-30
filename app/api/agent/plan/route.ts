// SSE 流：多方案竞标 → critic 打分 → 排序 → 选定 winner
import { runMultiPlan } from "@/lib/agent/multiplan";
import { setChaos, resetLedger } from "@/lib/tools/mock-apis";
import type { Scenario, ChaosConfig } from "@/lib/types";

export const runtime = "nodejs";
// Vercel Hobby 计划 Node Function 上限 60s；Pro 可调到 300s
export const maxDuration = 60;

export async function POST(req: Request) {
  const body = (await req.json()) as {
    scenario: Scenario;
    message: string;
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
        // 重置台账，每次规划都是干净的
        resetLedger();
        // Plan 阶段不需要故障注入；先关掉
        setChaos({ enabled: false, level: "low" });

        send("start", {
          scenario: body.scenario,
          chaos: body.chaos ?? { enabled: false, level: "low" },
        });

        const ranked = await runMultiPlan(body.scenario, body.message, (e) => {
          send(e.kind, e);
        });

        send("ranked_done", {
          plans: ranked.map((r) => ({
            persona: r.persona,
            persona_label: r.persona_label,
            scores: r.scores,
          })),
        });
        send("plan", {
          // 兼容旧前端：把 winner 当 plan 字段
          plan: ranked.find((r) => !r.scores.rejected)?.plan ?? ranked[0]?.plan,
          ranked,
        });
        send("done", { ok: true });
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
