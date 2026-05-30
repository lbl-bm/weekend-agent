// 方案评审：硬约束程序化校验 + LLM 软分
import { chat } from "../deepseek";
import { CRITIC_SYSTEM } from "./prompts";
import { tools } from "../tools/mock-apis";
import type { FinalPlan, PlanScores, Scenario, UserProfile } from "../types";

function stripJsonFence(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1] : s.trim();
}

// 硬约束（程序化判定，不依赖 LLM 自觉）
function checkHardConstraints(
  plan: FinalPlan,
  profile: UserProfile,
): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];

  // 距离约束
  const overDistance = [
    ...plan.candidates.attractions,
    ...plan.candidates.restaurants,
  ].filter((p: any) => p.distance_km > 6);
  if (overDistance.length > 0) {
    reasons.push(`存在距离 >6km 的候选：${overDistance.map((p: any) => p.name).join("、")}`);
  }

  // 预算约束（× 1.5 容忍）
  const headcount =
    profile.party.adults + profile.party.kids;
  const cap = profile.preferences.budget_per_person * headcount * 1.5;
  if (plan.estimated_cost > cap) {
    reasons.push(`总开销 ${plan.estimated_cost} 超过预算上限 ${cap}`);
  }

  // 场景特定
  if (profile.scenario === "family") {
    const restaurantsInTimeline = plan.timeline.filter(
      (i) => i.type === "restaurant",
    );
    for (const r of restaurantsInTimeline) {
      const meta = plan.candidates.restaurants.find((x) => x.id === r.ref_id);
      if (!meta) continue;
      if (!meta.has_kid_seat) {
        reasons.push(`家庭场景餐厅 ${meta.name} 无儿童座椅`);
      }
      const kidFriendly = ["低卡", "少油", "亲子友好", "轻食"].some((t) =>
        meta.tags.includes(t),
      );
      if (!kidFriendly) {
        reasons.push(`家庭场景餐厅 ${meta.name} 不含轻食/低卡/少油/亲子友好 tag`);
      }
    }
    const attrInTimeline = plan.timeline.filter((i) => i.type === "attraction");
    for (const a of attrInTimeline) {
      const meta = plan.candidates.attractions.find((x) => x.id === a.ref_id);
      if (!meta) continue;
      const kidOk = meta.tags.some((t) =>
        ["亲子", "3-8岁", "5岁可玩"].includes(t),
      );
      if (!kidOk) {
        reasons.push(`家庭场景活动 ${meta.name} 缺少亲子/年龄 tag`);
      }
    }
  } else {
    const restaurantsInTimeline = plan.timeline.filter(
      (i) => i.type === "restaurant",
    );
    for (const r of restaurantsInTimeline) {
      const meta = plan.candidates.restaurants.find((x) => x.id === r.ref_id);
      if (!meta) continue;
      const groupOk = meta.tags.some((t) =>
        ["适合朋友", "聚餐", "热闹"].includes(t),
      );
      if (!groupOk) {
        reasons.push(`朋友场景餐厅 ${meta.name} 缺少聚餐/适合朋友 tag`);
      }
    }
  }

  // pending_actions 完整性（旧逻辑里还要求"发送给联系人"，已移除）
  const pa = plan.pending_actions.join(" ");
  if (!/(餐|预订|book|订位)/.test(pa)) reasons.push("pending_actions 缺少餐厅预订");

  return { pass: reasons.length === 0, reasons };
}

export async function runCritic(
  plan: FinalPlan,
  scenario: Scenario,
): Promise<PlanScores> {
  const profile = await tools.get_user_profile({ scenario });
  const hard = checkHardConstraints(plan, profile);

  // 软分：交给 LLM
  const userPayload = `用户画像：\n${JSON.stringify(profile, null, 2)}\n\n候选方案：\n${JSON.stringify(plan, null, 2)}\n\n硬约束程序化预检结果：${hard.pass ? "全部通过" : "失败 → " + hard.reasons.join("；")}`;

  const resp = await chat({
    messages: [
      { role: "system", content: CRITIC_SYSTEM },
      { role: "user", content: userPayload },
    ],
    temperature: 0.2,
  });
  const raw = (resp.choices[0].message.content ?? "").trim();

  let llmScores: any = {};
  try {
    llmScores = JSON.parse(stripJsonFence(raw));
  } catch {
    llmScores = {
      budget_score: 5,
      experience_score: 5,
      feasibility_score: 5,
      reasons: ["critic 解析失败，给中位分"],
    };
  }

  // 用程序化硬约束覆盖 LLM 的 pass 字段
  const hardPass = hard.pass;
  const rejected = !hardPass;
  const reasons = [
    ...(hard.pass ? [] : hard.reasons.map((r) => `❌ ${r}`)),
    ...((llmScores.reasons as string[]) ?? []),
  ];

  const b = clamp(llmScores.budget_score, 0, 10);
  const e = clamp(llmScores.experience_score, 0, 10);
  const f = clamp(llmScores.feasibility_score, 0, 10);
  const total = b * 3 + e * 4 + f * 3;

  return {
    hard_constraints_pass: hardPass,
    budget_score: b,
    experience_score: e,
    feasibility_score: f,
    total: rejected ? Math.min(total, 40) : total,
    reasons,
    rejected,
    rejected_reason: rejected ? hard.reasons.join("；") : undefined,
  };
}

function clamp(n: any, lo: number, hi: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return Math.floor((lo + hi) / 2);
  return Math.max(lo, Math.min(hi, Math.round(v)));
}
