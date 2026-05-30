"use client";
import { useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { readSSE } from "@/lib/sse";
import type {
  FinalPlan,
  ToolCallLog,
  Scenario,
  RankedPlan,
  ChaosConfig,
} from "@/lib/types";

// ------------------------------------------------------------------ presets

const PRESETS: Record<Scenario, { title: string; subtitle: string; text: string }> = {
  family: {
    title: "家庭版",
    subtitle: "和老婆孩子在附近溜达半天",
    text: "今天下午是空的，想和老婆孩子出去玩个时，别离家太远，帮我安排下。",
  },
  friends: {
    title: "朋友版",
    subtitle: "约 4 个朋友（2 男 2 女）",
    text: "今天下午有空，想约 4 个朋友（2男2女）一起玩，别离家太远，帮我安排下。",
  },
};

type ChaosLevel = "off" | "medium" | "high";
const CHAOS_LABEL: Record<ChaosLevel, string> = {
  off: "关",
  medium: "中",
  high: "高",
};
const CHAOS_DESC: Record<ChaosLevel, string> = {
  off: "不注入故障，所有工具按理想路径执行。",
  medium: "中等故障率（约 30-40%）：会触发可重试的网络抖动 / 偶发卖空，演示重试与候选切换。",
  high: "高故障率（约 60-80%）：会触发 service_5xx 等不可恢复故障，演示 saga 倒序回滚 + 重规划。",
};

// ------------------------------------------------------------------ types

type SagaStep = { ok: boolean; tool: string; ref_id: string; message?: string };

type ExecStepStatus =
  | "running" | "retrying" | "switching" | "done" | "failed" | "rolled_back";

interface ExecStep {
  key: string;
  tool: string;
  label: string;
  phase: "execute" | "rollback";
  status: ExecStepStatus;
  attempt: number;
  detail?: string;
  argSummary: string;
  ms?: number;
  injected?: string;
  failMsg?: string;
}

interface ToolLogEntry {
  id: string;
  source: "plan" | "exec";
  persona?: string;
  name: string;
  ok: boolean;
  ms?: number;
  attempt?: number;
  injected?: string;
}

const SIDE_EFFECT_META: Record<string, { label: string; phase: "execute" | "rollback" }> = {
  book_restaurant: { label: "预订餐厅", phase: "execute" },
  book_attraction_ticket: { label: "购买门票", phase: "execute" },
  order_delivery_to_restaurant: { label: "下单配送（蛋糕/鲜花）", phase: "execute" },
  cancel_restaurant: { label: "撤销餐厅预订", phase: "rollback" },
  refund_attraction_ticket: { label: "退门票", phase: "rollback" },
  cancel_delivery_order: { label: "取消配送订单", phase: "rollback" },
};

const TOOL_LABEL: Record<string, string> = {
  get_user_profile: "获取用户画像",
  search_attractions: "搜索玩乐",
  search_restaurants: "搜索餐厅",
  search_events: "搜索活动",
  check_restaurant_availability: "查询餐位",
  get_queue_status: "查询排队",
  estimate_taxi: "估算打车",
  book_restaurant: "预订餐厅",
  book_attraction_ticket: "购买门票",
  order_delivery_to_restaurant: "下单配送",
  cancel_restaurant: "撤销餐厅预订",
  refund_attraction_ticket: "退门票",
  cancel_delivery_order: "取消配送",
};

const PERSONA_LABEL: Record<string, string> = {
  budget: "省钱版",
  speed: "省时版",
  experience: "体验版",
};

type Msg =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "thinking"; text: string }
  | { id: string; kind: "system"; tone?: "warn" | "danger" | "info"; text: string }
  | {
      id: string;
      kind: "compete";
      ranked: RankedPlan[];
      logCounts: Record<string, number>;
      toolLog: ToolLogEntry[];
      planningDone: boolean;
      scenario: Scenario;
      chosenPersona?: string | null;
    }
  | { id: string; kind: "plan"; plan: FinalPlan; title?: string; tone?: "default" | "replan" }
  | {
      id: string;
      kind: "exec";
      steps: ExecStep[];
      finished: boolean;
      sagaActive: boolean;
      sagaSteps: SagaStep[];
      toolLog: ToolLogEntry[];
    }
  | { id: string; kind: "summary"; text: string };

// ------------------------------------------------------------------ icons

const Icon = {
  Sparkle: (p: any) => (
    <svg width={p.size || 16} height={p.size || 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M12 3l1.6 4.6L18 9l-4.4 1.4L12 15l-1.6-4.6L6 9l4.4-1.4L12 3zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/>
    </svg>
  ),
  Send: (p: any) => (
    <svg width={p.size || 16} height={p.size || 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>
    </svg>
  ),
  Check: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <polyline points="20 6 9 17 4 12"/>
    </svg>
  ),
  X: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M18 6L6 18M6 6l12 12"/>
    </svg>
  ),
  Clock: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>
    </svg>
  ),
  Restart: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/>
    </svg>
  ),
  Swap: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
      <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
    </svg>
  ),
  Alert: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M10.3 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
      <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
    </svg>
  ),
  Trophy: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/>
      <path d="M17 5h3v3a3 3 0 0 1-3 3M7 5H4v3a3 3 0 0 0 3 3"/>
    </svg>
  ),
  Undo: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <polyline points="9 14 4 9 9 4"/><path d="M4 9h11a5 5 0 0 1 5 5v0a5 5 0 0 1-5 5h-4"/>
    </svg>
  ),
  Bot: (p: any) => (
    <svg width={p.size || 16} height={p.size || 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 8V4M8 4h8"/>
      <circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/>
    </svg>
  ),
  User: (p: any) => (
    <svg width={p.size || 16} height={p.size || 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
    </svg>
  ),
  Wallet: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <path d="M20 7H5a2 2 0 0 1 0-4h14v4z"/><path d="M3 5v14a2 2 0 0 0 2 2h16V7"/><circle cx="17" cy="14" r="1.2"/>
    </svg>
  ),
  Help: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7"/><circle cx="12" cy="17" r=".6" fill="currentColor"/>
    </svg>
  ),
  Share: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
      <line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>
    </svg>
  ),
  Play: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/>
    </svg>
  ),
  Chevron: (p: any) => (
    <svg width={p.size || 14} height={p.size || 14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <polyline points="9 6 15 12 9 18"/>
    </svg>
  ),
};

// ------------------------------------------------------------------ Page

export default function Page() {
  const [scenario, setScenario] = useState<Scenario>("family");
  const [chaos, setChaos] = useState<ChaosLevel>("medium");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([
    {
      id: "m0",
      kind: "system",
      tone: "info",
      text: "你好，我是美团周末规划助手。选一个预设场景，我会派出三位规划师并行竞标，由你来选择最终执行哪一份。",
    },
  ]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const append = (m: Msg) => setMessages((xs) => [...xs, m]);
  const update = (id: string, patch: Partial<Msg>) =>
    setMessages((xs) => xs.map((m) => (m.id === id ? ({ ...m, ...patch } as Msg) : m)));
  const remove = (id: string) =>
    setMessages((xs) => xs.filter((m) => m.id !== id));

  // -------------------- run a preset / message → plan only

  const runPlanFlow = async (s: Scenario, presetText: string) => {
    if (busy) return;
    setBusy(true);
    setScenario(s);

    append({ id: mid(), kind: "user", text: presetText });

    const thinkingId = mid();
    append({ id: thinkingId, kind: "thinking", text: "三位规划师正在并行起草方案" });

    const competeId = mid();
    let competeInited = false;
    const logCounts: Record<string, number> = {};
    const toolLog: ToolLogEntry[] = [];
    const ranked: RankedPlan[] = [];

    try {
      const chaosCfg: ChaosConfig = {
        enabled: chaos !== "off",
        level: chaos === "off" ? "low" : (chaos as "medium" | "high"),
      };
      const resp = await fetch("/api/agent/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: s, message: presetText, chaos: chaosCfg }),
      });

      const ensureCompete = () => {
        if (competeInited) return;
        competeInited = true;
        remove(thinkingId);
        append({
          id: competeId,
          kind: "compete",
          ranked: [...ranked],
          logCounts: { ...logCounts },
          toolLog: [...toolLog],
          planningDone: false,
          scenario: s,
        });
      };

      await readSSE(resp, (event, data: any) => {
        if (event === "persona_log") {
          logCounts[data.persona] = (logCounts[data.persona] ?? 0) + 1;
          const log: ToolCallLog = data.log;
          toolLog.push({
            id: `pl-${toolLog.length}`,
            source: "plan",
            persona: data.persona,
            name: log.name,
            ok: log.ok,
            ms: log.ms,
          });
          ensureCompete();
        } else if (event === "ranked_plan") {
          ranked.push(data.ranked);
          ensureCompete();
        } else if (event === "persona_start") {
          ensureCompete();
        } else if (event === "error") {
          append({ id: mid(), kind: "system", tone: "danger", text: `规划出错：${data.message}` });
        }
        if (competeInited) {
          update(competeId, {
            ranked: [...ranked],
            logCounts: { ...logCounts },
            toolLog: [...toolLog],
          } as Partial<Msg>);
        }
      });

      remove(thinkingId);
      if (!competeInited) {
        append({
          id: competeId,
          kind: "compete",
          ranked: [...ranked],
          logCounts: { ...logCounts },
          toolLog: [...toolLog],
          planningDone: true,
          scenario: s,
        });
      } else {
        update(competeId, { planningDone: true } as Partial<Msg>);
      }

      if (ranked.length === 0) {
        append({ id: mid(), kind: "system", tone: "danger", text: "未生成可用方案" });
        return;
      }

      append({
        id: mid(),
        kind: "system",
        tone: "info",
        text: "请点击任意一份方案查看详情，并选择「执行」或「分享」。",
      });
    } catch (e: any) {
      append({ id: mid(), kind: "system", tone: "danger", text: `异常：${e?.message ?? e}` });
    } finally {
      setBusy(false);
    }
  };

  const runPreset = (s: Scenario) => runPlanFlow(s, PRESETS[s].text);

  const sendCustom = async () => {
    if (!draft.trim() || busy) return;
    const text = draft.trim();
    setDraft("");
    await runPlanFlow(scenario, text);
  };

  // -------------------- execute (called when user clicks 执行)

  const handleExecute = async (plan: FinalPlan, personaLabel: string, scn: Scenario, competeId: string, persona: string) => {
    if (busy) return;
    setBusy(true);
    update(competeId, { chosenPersona: persona } as Partial<Msg>);
    append({
      id: mid(),
      kind: "plan",
      plan,
      title: `已选定 · ${personaLabel}`,
    });
    try {
      await runExecute(scn, plan);
    } finally {
      setBusy(false);
    }
  };

  const handleShare = async (plan: FinalPlan, personaLabel: string) => {
    const text = renderPlanShareText(plan, personaLabel);
    try {
      await navigator.clipboard.writeText(text);
      append({
        id: mid(),
        kind: "system",
        tone: "info",
        text: `已复制「${personaLabel}」方案文本到剪贴板，可以粘贴给朋友。`,
      });
    } catch {
      append({
        id: mid(),
        kind: "system",
        tone: "warn",
        text: "复制失败，请手动选择方案文本复制。",
      });
    }
  };

  const runExecute = async (s: Scenario, plan: FinalPlan) => {
    const execId = mid();
    let execSteps: ExecStep[] = [];
    let sagaSteps: SagaStep[] = [];
    let sagaActive = false;
    let toolLog: ToolLogEntry[] = [];
    const lastStepKeyByTool: Record<string, string> = {};
    const stepCounter: Record<string, number> = {};

    append({
      id: execId,
      kind: "exec",
      steps: [],
      finished: false,
      sagaActive: false,
      sagaSteps: [],
      toolLog: [],
    });

    const refresh = () => {
      update(execId, {
        steps: [...execSteps],
        sagaActive,
        sagaSteps: [...sagaSteps],
        toolLog: [...toolLog],
      } as Partial<Msg>);
    };

    const chaosCfg: ChaosConfig = {
      enabled: chaos !== "off",
      level: chaos === "off" ? "low" : (chaos as "medium" | "high"),
    };

    const resp = await fetch("/api/agent/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario: s,
        plan,
        contact: "本人",
        chaos: chaosCfg,
      }),
    });

    await readSSE(resp, (event, data: any) => {
      if (event === "log" || event === "tool") {
        const log: ToolCallLog = data.log ?? data;
        toolLog.push({
          id: `ex-${toolLog.length}`,
          source: "exec",
          name: log.name,
          ok: log.ok,
          ms: log.ms,
          attempt: log.attempt,
          injected: log.injected_failure,
        });
        const meta = SIDE_EFFECT_META[log.name];
        if (!meta) {
          refresh();
          return;
        }
        const isRetry = (log.attempt ?? 1) > 1;
        const lastKey = lastStepKeyByTool[log.name];
        if (isRetry && lastKey) {
          execSteps = execSteps.map((st) =>
            st.key === lastKey
              ? {
                  ...st,
                  attempt: log.attempt ?? st.attempt,
                  argSummary: argSummary(log.name, log.args),
                  status: log.ok ? "done" : "failed",
                  ms: log.ms,
                  injected: log.injected_failure ?? st.injected,
                  detail: log.ok ? extractDetail(log) : st.detail,
                  failMsg: log.ok ? undefined : log.result?.message,
                }
              : st,
          );
        } else {
          stepCounter[log.name] = (stepCounter[log.name] ?? 0) + 1;
          const key = `${log.name}#${stepCounter[log.name]}`;
          lastStepKeyByTool[log.name] = key;
          execSteps.push({
            key,
            tool: log.name,
            label: meta.label,
            phase: meta.phase,
            attempt: log.attempt ?? 1,
            argSummary: argSummary(log.name, log.args),
            status: log.ok
              ? meta.phase === "rollback" ? "rolled_back" : "done"
              : "failed",
            ms: log.ms,
            injected: log.injected_failure,
            detail: log.ok ? extractDetail(log) : undefined,
            failMsg: log.ok ? undefined : log.result?.message,
          });
        }
        refresh();
      } else if (event === "retry") {
        const lastKey = lastStepKeyByTool[data.tool];
        if (lastKey) {
          execSteps = execSteps.map((st) =>
            st.key === lastKey ? { ...st, status: "retrying", attempt: data.attempt } : st,
          );
          refresh();
        }
      } else if (event === "switch_candidate") {
        const lastKey = lastStepKeyByTool[data.tool];
        if (lastKey) {
          execSteps = execSteps.map((st) =>
            st.key === lastKey
              ? { ...st, status: "switching", failMsg: `候选切换 · ${data.from} → ${data.to}` }
              : st,
          );
          refresh();
        }
      } else if (event === "saga_start") {
        sagaActive = true;
        sagaSteps = [];
        refresh();
      } else if (event === "saga_step") {
        sagaSteps = [...sagaSteps, { ok: data.ok, tool: data.tool, ref_id: data.ref_id, message: data.message }];
        refresh();
      } else if (event === "replan_start") {
        append({
          id: mid(),
          kind: "system",
          tone: "warn",
          text: `检测到阻塞：${data.reason}。撤销已完成步骤后，正在重排时间线…`,
        });
      } else if (event === "replan_plan") {
        for (const k of Object.keys(lastStepKeyByTool)) delete lastStepKeyByTool[k];
        append({
          id: mid(),
          kind: "plan",
          plan: data.plan,
          title: "时间线已重排",
          tone: "replan",
        });
      } else if (event === "summary") {
        append({ id: mid(), kind: "summary", text: data.summary });
      }
    });

    update(execId, { finished: true, steps: [...execSteps], toolLog: [...toolLog] } as Partial<Msg>);
  };

  // -------------------- render

  return (
    <main className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="border-b border-[var(--line)] bg-[var(--surface)]/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-5 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[var(--brand)] flex items-center justify-center text-[var(--on-brand)]">
              <Icon.Sparkle size={16} />
            </div>
            <div>
              <div className="text-[15px] font-semibold tracking-tight">美团周末规划助手</div>
              <div className="text-[11px] text-[var(--muted)]">
                多方案竞标 · Saga · Replan · DeepSeek v4-flash
              </div>
            </div>
          </div>
          <ChaosControl value={chaos} onChange={setChaos} disabled={busy} />
        </div>
      </header>

      {/* Thread */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-5 py-6 space-y-4">
          {messages.map((m) => (
            <Bubble
              key={m.id}
              msg={m}
              onPickPlan={(persona, plan, label, scn) =>
                handleExecute(plan, label, scn, m.id, persona)
              }
              onShare={handleShare}
              busy={busy}
            />
          ))}
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-[var(--line)] bg-[var(--surface)] sticky bottom-0">
        <div className="max-w-3xl mx-auto px-5 py-3.5">
          <div className="flex gap-2 mb-2.5 flex-wrap">
            {(Object.keys(PRESETS) as Scenario[]).map((s) => (
              <button
                key={s}
                onClick={() => runPreset(s)}
                disabled={busy}
                className="group flex items-center gap-2 px-3 py-2 rounded-2xl border border-[var(--line)] bg-white hover:border-[var(--brand-deep)] hover:bg-[var(--brand-soft)] transition disabled:opacity-50 disabled:cursor-not-allowed focus-brand"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand-deep)]" />
                <span className="text-[13px] font-medium">{PRESETS[s].title}</span>
                <span className="text-[11px] text-[var(--muted)] group-hover:text-[var(--text)]">
                  {PRESETS[s].subtitle}
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <div className="flex-1 rounded-2xl border border-[var(--line)] bg-white px-3.5 py-2.5 focus-within:border-[var(--brand-deep)]">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendCustom();
                  }
                }}
                rows={1}
                placeholder={busy ? "助手正在工作中…" : "或直接描述你的安排（Enter 发送）"}
                disabled={busy}
                className="w-full resize-none bg-transparent outline-none text-[14px] placeholder:text-[var(--muted-2)]"
              />
            </div>
            <button
              onClick={sendCustom}
              disabled={busy || !draft.trim()}
              className="h-10 w-10 rounded-2xl bg-[var(--brand)] text-[var(--on-brand)] flex items-center justify-center hover:bg-[var(--brand-deep)] transition disabled:opacity-40 disabled:cursor-not-allowed focus-brand"
              aria-label="发送"
            >
              <Icon.Send size={16} />
            </button>
          </div>
          <div className="text-[11px] text-[var(--muted-2)] mt-1.5">
            当前场景：<span className="text-[var(--text)]">{PRESETS[scenario].title}</span>
          </div>
        </div>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ ChaosControl

function ChaosControl({
  value,
  onChange,
  disabled,
}: {
  value: ChaosLevel;
  onChange: (v: ChaosLevel) => void;
  disabled: boolean;
}) {
  const [hover, setHover] = useState(false);
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[11px] text-[var(--muted)] hidden sm:inline">Chaos 模式</span>
      <div className="relative" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <button
          aria-label="什么是 Chaos 模式"
          className="w-5 h-5 rounded-full text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--soft)] flex items-center justify-center focus-brand"
          tabIndex={0}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
        >
          <Icon.Help size={13} />
        </button>
        {hover && (
          <div className="absolute right-0 top-full mt-2 w-[280px] z-20 rounded-xl border border-[var(--line)] bg-white shadow-lg p-3 text-[11.5px] leading-relaxed text-[var(--text)] bubble-in">
            <div className="font-semibold text-[12px] mb-1.5 flex items-center gap-1">
              <Icon.Alert size={11} />Chaos 模式是什么
            </div>
            <div className="text-[var(--muted)] mb-2">
              在工具调用中故意注入随机故障，用来演示 Agent 的<b className="text-[var(--text)]">重试 / 候选切换 / Saga 回滚 / 重规划</b>能力。
            </div>
            <div className="space-y-1.5">
              {(["off", "medium", "high"] as ChaosLevel[]).map((lvl) => (
                <div key={lvl} className="flex gap-1.5">
                  <span className={`mt-0.5 inline-flex shrink-0 text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                    lvl === "off" ? "bg-[var(--soft)] text-[var(--muted)]"
                    : lvl === "medium" ? "bg-amber-50 text-[var(--warn)]"
                    : "bg-red-50 text-[var(--danger)]"
                  }`}>{CHAOS_LABEL[lvl]}</span>
                  <span className="text-[var(--muted)]">{CHAOS_DESC[lvl]}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center rounded-full border border-[var(--line)] bg-white p-0.5">
        {(["off", "medium", "high"] as ChaosLevel[]).map((c) => (
          <button
            key={c}
            onClick={() => onChange(c)}
            disabled={disabled}
            className={`text-[11px] px-2.5 py-0.5 rounded-full transition focus-brand ${
              value === c
                ? "bg-[var(--on-brand)] text-white"
                : "text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            {CHAOS_LABEL[c]}
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Bubble dispatcher

function Bubble({
  msg,
  onPickPlan,
  onShare,
  busy,
}: {
  msg: Msg;
  onPickPlan: (persona: string, plan: FinalPlan, personaLabel: string, scn: Scenario) => void;
  onShare: (plan: FinalPlan, personaLabel: string) => void;
  busy: boolean;
}) {
  if (msg.kind === "user") return <UserBubble text={msg.text} />;
  if (msg.kind === "thinking") return <ThinkingBubble text={msg.text} />;
  if (msg.kind === "system") return <SystemBubble tone={msg.tone} text={msg.text} />;
  if (msg.kind === "compete")
    return (
      <AssistantBubble>
        <CompeteCard
          ranked={msg.ranked}
          logCounts={msg.logCounts}
          toolLog={msg.toolLog}
          planningDone={msg.planningDone}
          scenario={msg.scenario}
          chosenPersona={msg.chosenPersona ?? null}
          onPick={onPickPlan}
          onShare={onShare}
          busy={busy}
        />
      </AssistantBubble>
    );
  if (msg.kind === "plan")
    return (
      <AssistantBubble accent={msg.tone === "replan"}>
        <PlanCard plan={msg.plan} title={msg.title} replan={msg.tone === "replan"} />
      </AssistantBubble>
    );
  if (msg.kind === "exec")
    return (
      <AssistantBubble>
        <ExecCard
          steps={msg.steps}
          finished={msg.finished}
          sagaActive={msg.sagaActive}
          sagaSteps={msg.sagaSteps}
          toolLog={msg.toolLog}
        />
      </AssistantBubble>
    );
  if (msg.kind === "summary")
    return (
      <AssistantBubble>
        <div className="flex items-start gap-2">
          <span className="mt-0.5 inline-flex w-5 h-5 rounded-full bg-[var(--brand)] items-center justify-center text-[var(--on-brand)]">
            <Icon.Check size={12} />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold mb-1">完工总结</div>
            <Markdown source={msg.text} />
          </div>
        </div>
      </AssistantBubble>
    );
  return null;
}

// ------------------------------------------------------------------ shells

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end bubble-in">
      <div className="flex gap-2 items-start max-w-[82%] flex-row-reverse">
        <div className="w-7 h-7 rounded-full bg-[var(--on-brand)] text-white flex items-center justify-center shrink-0">
          <Icon.User size={14} />
        </div>
        <div className="rounded-2xl rounded-tr-md bg-[var(--brand)] text-[var(--on-brand)] px-3.5 py-2.5 text-[14px] leading-relaxed">
          {text}
        </div>
      </div>
    </div>
  );
}

function AssistantBubble({ children, accent = false }: { children: React.ReactNode; accent?: boolean }) {
  return (
    <div className="flex justify-start bubble-in">
      <div className="flex gap-2 items-start max-w-[92%] w-full">
        <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${accent ? "bg-[var(--brand)] text-[var(--on-brand)]" : "bg-[var(--soft)] text-[var(--text)] border border-[var(--line)]"}`}>
          <Icon.Bot size={14} />
        </div>
        <div className={`rounded-2xl rounded-tl-md bg-[var(--surface)] border ${accent ? "border-[var(--brand-deep)]" : "border-[var(--line)]"} px-3.5 py-3 text-[13px] flex-1 min-w-0`}>
          {children}
        </div>
      </div>
    </div>
  );
}

function ThinkingBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-start bubble-in">
      <div className="flex gap-2 items-start">
        <div className="w-7 h-7 rounded-full bg-[var(--soft)] border border-[var(--line)] flex items-center justify-center shrink-0">
          <Icon.Bot size={14} />
        </div>
        <div className="rounded-2xl rounded-tl-md bg-[var(--surface)] border border-[var(--line)] px-3.5 py-2.5 text-[13px] flex items-center gap-2">
          <span className="text-[var(--muted)]">{text}</span>
          <span className="flex gap-0.5">
            <span className="dot w-1 h-1 rounded-full bg-[var(--muted)]" />
            <span className="dot w-1 h-1 rounded-full bg-[var(--muted)]" />
            <span className="dot w-1 h-1 rounded-full bg-[var(--muted)]" />
          </span>
        </div>
      </div>
    </div>
  );
}

function SystemBubble({ tone, text }: { tone?: "warn" | "danger" | "info"; text: string }) {
  const cls =
    tone === "danger"
      ? "border-[var(--danger)]/30 bg-red-50 text-[var(--danger)]"
      : tone === "warn"
      ? "border-[var(--warn)]/30 bg-amber-50 text-[var(--warn)]"
      : "border-[var(--line)] bg-[var(--soft)] text-[var(--muted)]";
  return (
    <div className="flex justify-center bubble-in">
      <div className={`text-[12px] px-3 py-1.5 rounded-full border ${cls} flex items-center gap-1.5`}>
        {tone === "warn" || tone === "danger" ? <Icon.Alert size={12} /> : null}
        <span>{text}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Compete card

function CompeteCard({
  ranked,
  logCounts,
  toolLog,
  planningDone,
  scenario,
  chosenPersona,
  onPick,
  onShare,
  busy,
}: {
  ranked: RankedPlan[];
  logCounts: Record<string, number>;
  toolLog: ToolLogEntry[];
  planningDone: boolean;
  scenario: Scenario;
  chosenPersona: string | null;
  onPick: (persona: string, plan: FinalPlan, personaLabel: string, scn: Scenario) => void;
  onShare: (plan: FinalPlan, personaLabel: string) => void;
  busy: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <div>
      <div className="flex items-center gap-2 mb-2.5">
        <span className="inline-flex w-5 h-5 rounded-full bg-[var(--brand-soft)] text-[var(--brand-deep)] items-center justify-center">
          <Icon.Trophy size={12} />
        </span>
        <div className="text-[13px] font-semibold">三位规划师并行竞标</div>
        <div className="text-[11px] text-[var(--muted)]">
          {planningDone ? "Critic 已打分 · 由你来选" : "规划中…"}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {(["budget", "speed", "experience"] as const).map((p) => {
          const r = ranked.find((x) => x.persona === p);
          const isExpanded = expanded === p;
          const isChosen = chosenPersona === p;
          const rejected = r?.scores.rejected;
          return (
            <button
              key={p}
              type="button"
              disabled={!r}
              onClick={() => setExpanded(isExpanded ? null : p)}
              className={`text-left rounded-xl border p-2.5 transition ${
                isChosen
                  ? "border-[var(--brand-deep)] bg-[var(--brand-soft)]"
                  : isExpanded
                  ? "border-[var(--on-brand)] bg-white shadow-sm"
                  : "border-[var(--line)] bg-white hover:border-[var(--brand-deep)]"
              } ${rejected ? "opacity-60" : ""} ${!r ? "cursor-default" : "cursor-pointer"}`}
            >
              <div className="flex items-center justify-between">
                <div className="text-[12px] font-semibold">{PERSONA_LABEL[p]}</div>
                {isChosen ? (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--brand)] text-[var(--on-brand)] inline-flex items-center gap-0.5">
                    <Icon.Check size={10} />执行中
                  </span>
                ) : r ? (
                  <span className="text-[10px] text-[var(--muted)] inline-flex items-center gap-0.5">
                    {isExpanded ? "收起" : "查看"}
                    <Icon.Chevron size={9} />
                  </span>
                ) : null}
              </div>
              {!r ? (
                <div className="mt-1.5 text-[11px] text-[var(--muted)] flex items-center gap-1">
                  <Icon.Clock size={11} />
                  {logCounts[p] ? `规划中 · ${logCounts[p]} 工具调用` : "排队中"}
                </div>
              ) : (
                <>
                  <div className="mt-1 text-[11px] text-[var(--muted)] line-clamp-2 leading-snug">
                    {r.plan.summary}
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1">
                    <ScoreBar label="预算" v={r.scores.budget_score} />
                    <ScoreBar label="体验" v={r.scores.experience_score} />
                    <ScoreBar label="可行" v={r.scores.feasibility_score} />
                  </div>
                  <div className="mt-2 flex items-baseline justify-between">
                    <span className="text-[10px] text-[var(--muted)]">
                      ¥{r.plan.estimated_cost} · {r.plan.timeline.length} 步
                    </span>
                    <span className={`text-[15px] font-bold ${rejected ? "text-[var(--danger)]" : "text-[var(--text)]"}`}>
                      {r.scores.total}
                    </span>
                  </div>
                  {rejected && (
                    <div className="mt-1 text-[10px] text-[var(--danger)] line-clamp-2">
                      {r.scores.rejected_reason}
                    </div>
                  )}
                </>
              )}
            </button>
          );
        })}
      </div>

      {/* Expanded plan detail with Share / Execute */}
      {expanded && (() => {
        const r = ranked.find((x) => x.persona === expanded);
        if (!r) return null;
        return (
          <div className="mt-3 rounded-xl border border-[var(--on-brand)]/20 bg-white p-3 bubble-in">
            <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold">{PERSONA_LABEL[expanded]} · 详细方案</span>
                <span className="text-[10px] text-[var(--muted)]">总分 {r.scores.total}/100</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onShare(r.plan, r.persona_label)}
                  className="inline-flex items-center gap-1 text-[12px] px-2.5 py-1 rounded-lg border border-[var(--line)] bg-white text-[var(--text)] hover:border-[var(--on-brand)] disabled:opacity-50 focus-brand"
                >
                  <Icon.Share size={11} />分享
                </button>
                <button
                  type="button"
                  disabled={busy || !!r.scores.rejected || !!chosenPersona}
                  onClick={() => onPick(expanded, r.plan, r.persona_label, scenario)}
                  className="inline-flex items-center gap-1 text-[12px] px-2.5 py-1 rounded-lg bg-[var(--brand)] text-[var(--on-brand)] hover:bg-[var(--brand-deep)] disabled:opacity-40 focus-brand"
                >
                  <Icon.Play size={10} />执行
                </button>
              </div>
            </div>
            <div className="text-[12.5px] text-[var(--text)] leading-relaxed mb-2">
              <Markdown source={r.plan.summary} />
            </div>
            <PlanTimeline plan={r.plan} />
            <div className="flex items-center gap-3 mt-2 text-[11px] text-[var(--muted)]">
              <span className="inline-flex items-center gap-1">
                <Icon.Wallet size={11} />¥{r.plan.estimated_cost}
              </span>
              <span>·</span>
              <span>待执行 {r.plan.pending_actions.length} 步</span>
              {r.scores.reasons?.length ? (
                <>
                  <span>·</span>
                  <span className="truncate">{r.scores.reasons.slice(0, 2).join(" / ")}</span>
                </>
              ) : null}
            </div>
          </div>
        );
      })()}

      {/* Tool log (fixed-height scrolling) */}
      <ToolLogList entries={toolLog} title="规划阶段工具调用" running={!planningDone} />
    </div>
  );
}

function ScoreBar({ label, v }: { label: string; v: number }) {
  return (
    <div>
      <div className="text-[var(--muted)] text-[9px]">{label}</div>
      <div className="h-1 bg-[var(--soft)] rounded-full overflow-hidden">
        <div
          className="h-full bg-[var(--brand-deep)] rounded-full"
          style={{ width: `${(v / 10) * 100}%` }}
        />
      </div>
      <div className="text-[9px] text-[var(--muted)]">{v}/10</div>
    </div>
  );
}

// ------------------------------------------------------------------ Plan card / timeline

function PlanCard({ plan, title, replan }: { plan: FinalPlan; title?: string; replan?: boolean }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        {replan ? (
          <span className="inline-flex w-5 h-5 rounded-full bg-amber-100 text-[var(--warn)] items-center justify-center">
            <Icon.Restart size={11} />
          </span>
        ) : (
          <span className="inline-flex w-5 h-5 rounded-full bg-[var(--brand-soft)] text-[var(--brand-deep)] items-center justify-center">
            <Icon.Sparkle size={11} />
          </span>
        )}
        <div className="text-[13px] font-semibold">{title ?? "方案概览"}</div>
      </div>
      <div className="text-[12.5px] text-[var(--text)] leading-relaxed mb-2.5">
        <Markdown source={plan.summary} />
      </div>
      <PlanTimeline plan={plan} />
      <div className="flex items-center gap-3 mt-2 text-[11px] text-[var(--muted)]">
        <span className="inline-flex items-center gap-1">
          <Icon.Wallet size={11} />¥{plan.estimated_cost}
        </span>
        <span>·</span>
        <span>待执行 {plan.pending_actions.length} 步</span>
      </div>
    </div>
  );
}

function PlanTimeline({ plan }: { plan: FinalPlan }) {
  return (
    <div className="rounded-xl border border-[var(--line)] overflow-hidden bg-white">
      {plan.timeline.map((t, i) => (
        <div
          key={i}
          className="flex gap-3 px-3 py-2.5 border-b border-[var(--line)] last:border-b-0"
        >
          <div className="w-[78px] shrink-0 text-[11px] font-mono text-[var(--brand-deep)] tabular-nums">
            {t.start_time}
            <span className="text-[var(--muted-2)]"> – </span>
            {t.end_time}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium">
              <TypeBadge type={t.type} />
              <span className="truncate">{t.title}</span>
            </div>
            <div className="text-[11px] text-[var(--muted)] mt-0.5 leading-snug">
              <Markdown source={t.detail} compact />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function TypeBadge({ type }: { type: string }) {
  const label: Record<string, string> = {
    attraction: "玩",
    restaurant: "吃",
    transit: "行",
    delivery: "送",
  };
  return (
    <span className="inline-flex items-center justify-center w-5 h-5 rounded-md text-[10px] bg-[var(--brand-soft)] text-[var(--brand-deep)] font-semibold border border-[var(--brand)]/30">
      {label[type] ?? type[0]}
    </span>
  );
}

// ------------------------------------------------------------------ Exec card

function ExecCard({
  steps,
  finished,
  sagaActive,
  sagaSteps,
  toolLog,
}: {
  steps: ExecStep[];
  finished: boolean;
  sagaActive: boolean;
  sagaSteps: SagaStep[];
  toolLog: ToolLogEntry[];
}) {
  const executeSteps = steps.filter((s) => s.phase === "execute");
  const rollbackSteps = steps.filter((s) => s.phase === "rollback");
  const doneCount = executeSteps.filter((s) => s.status === "done").length;
  const target = Math.max(executeSteps.length || 1, 1);
  const pct = Math.min(100, Math.round((doneCount / target) * 100));
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex w-5 h-5 rounded-full bg-[var(--brand-soft)] text-[var(--brand-deep)] items-center justify-center">
            <Icon.Bot size={11} />
          </span>
          <div className="text-[13px] font-semibold">自动执行进度</div>
        </div>
        <div className="text-[11px] text-[var(--muted)] tabular-nums">
          {doneCount}/{target} · {finished ? "完成" : "运行中"}
        </div>
      </div>
      <div className="h-1 rounded-full bg-[var(--soft)] overflow-hidden mb-2.5">
        <div
          className="h-full bg-[var(--brand-deep)] rounded-full transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="space-y-1.5">
        {executeSteps.length === 0 && (
          <div className="text-[11px] text-[var(--muted)]">
            正在让 LLM 决定下一个工具调用…
          </div>
        )}
        {executeSteps.map((s) => (
          <ExecStepRow key={s.key} step={s} />
        ))}
      </div>
      {(sagaActive || rollbackSteps.length > 0 || sagaSteps.length > 0) && (
        <div className="mt-3 rounded-xl border border-[var(--danger)]/25 bg-red-50/60 p-2.5">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--danger)] mb-1.5">
            <Icon.Undo size={12} />
            Saga 倒序补偿
          </div>
          <div className="space-y-1.5">
            {rollbackSteps.map((s) => (
              <ExecStepRow key={s.key} step={s} rollback />
            ))}
            {sagaSteps.length > 0 && (
              <div className="space-y-0.5 pt-1">
                {sagaSteps.map((s, i) => (
                  <div key={i} className="text-[11px] font-mono flex items-center gap-1.5 text-[var(--text)]">
                    <span className={s.ok ? "text-[var(--ok)]" : "text-[var(--danger)]"}>
                      {s.ok ? <Icon.Check size={11} /> : <Icon.X size={11} />}
                    </span>
                    <span>{s.tool}({s.ref_id})</span>
                    {s.message && <span className="text-[var(--muted)]">— {s.message}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      <ToolLogList entries={toolLog} title="执行阶段工具调用" running={!finished} />
    </div>
  );
}

function ExecStepRow({ step, rollback = false }: { step: ExecStep; rollback?: boolean }) {
  return (
    <div
      className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 ${
        rollback ? "border-[var(--danger)]/25 bg-white" : "border-[var(--line)] bg-white"
      }`}
    >
      <StatusDot status={step.status} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[12.5px] font-medium">{step.label}</span>
          {step.attempt > 1 && (
            <span className="text-[10px] px-1 rounded bg-amber-100 text-[var(--warn)] inline-flex items-center gap-0.5">
              <Icon.Restart size={9} />#{step.attempt}
            </span>
          )}
          {step.injected && (
            <span className="text-[10px] px-1 rounded bg-amber-100 text-[var(--warn)] inline-flex items-center gap-0.5">
              <Icon.Alert size={9} />chaos · {step.injected.split(":")[0]}
            </span>
          )}
          {step.ms !== undefined && (
            <span className="text-[10px] text-[var(--muted-2)] tabular-nums">{step.ms}ms</span>
          )}
        </div>
        <div className="text-[10.5px] text-[var(--muted)] truncate font-mono">
          {step.argSummary}
          {step.detail && <span className="text-[var(--ok)] ml-1">→ {step.detail}</span>}
          {step.failMsg && <span className="text-[var(--danger)] ml-1">— {step.failMsg}</span>}
        </div>
      </div>
      <StatusBadge status={step.status} />
    </div>
  );
}

function StatusDot({ status }: { status: ExecStepStatus }) {
  const map: Record<ExecStepStatus, string> = {
    running: "bg-[var(--info)]",
    retrying: "bg-[var(--warn)]",
    switching: "bg-[var(--info)]",
    done: "bg-[var(--ok)]",
    failed: "bg-[var(--danger)]",
    rolled_back: "bg-[var(--muted-2)]",
  };
  const pulse = status === "running" || status === "retrying" || status === "switching";
  return (
    <span className="relative inline-flex w-2 h-2 shrink-0">
      <span className={`absolute inset-0 rounded-full ${map[status]} ${pulse ? "animate-ping" : ""} opacity-60`} />
      <span className={`relative w-2 h-2 rounded-full ${map[status]}`} />
    </span>
  );
}

function StatusBadge({ status }: { status: ExecStepStatus }) {
  const meta: Record<ExecStepStatus, { label: string; cls: string; icon: React.ReactNode }> = {
    running: { label: "执行中", cls: "bg-blue-50 text-[var(--info)] border-blue-100", icon: <Icon.Clock size={10} /> },
    retrying: { label: "重试", cls: "bg-amber-50 text-[var(--warn)] border-amber-100", icon: <Icon.Restart size={10} /> },
    switching: { label: "切候选", cls: "bg-blue-50 text-[var(--info)] border-blue-100", icon: <Icon.Swap size={10} /> },
    done: { label: "完成", cls: "bg-emerald-50 text-[var(--ok)] border-emerald-100", icon: <Icon.Check size={10} /> },
    failed: { label: "失败", cls: "bg-red-50 text-[var(--danger)] border-red-100", icon: <Icon.X size={10} /> },
    rolled_back: { label: "已回滚", cls: "bg-gray-50 text-[var(--muted)] border-gray-200", icon: <Icon.Undo size={10} /> },
  };
  const m = meta[status];
  return (
    <span className={`shrink-0 inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md border ${m.cls}`}>
      {m.icon}
      {m.label}
    </span>
  );
}

// ------------------------------------------------------------------ ToolLogList (fixed-height autoscroll)

function ToolLogList({
  entries,
  title,
  running,
}: {
  entries: ToolLogEntry[];
  title: string;
  running: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [entries.length]);
  if (entries.length === 0 && !running) return null;
  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--soft)]/60 overflow-hidden">
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-[var(--line)] bg-white">
        <div className="text-[11px] font-semibold text-[var(--muted)] flex items-center gap-1">
          <Icon.Bot size={10} />
          {title}
        </div>
        <div className="text-[10px] text-[var(--muted-2)] tabular-nums">
          {entries.length} 次{running && entries.length > 0 ? " · 进行中" : ""}
        </div>
      </div>
      <div
        ref={ref}
        className="overflow-y-auto px-2.5 py-1.5 space-y-0.5"
        style={{ height: 140 }}
      >
        {entries.length === 0 && (
          <div className="text-[11px] text-[var(--muted-2)] py-2 text-center">
            <span className="inline-flex items-center gap-1">
              <span className="dot w-1 h-1 rounded-full bg-[var(--muted-2)]" />
              <span className="dot w-1 h-1 rounded-full bg-[var(--muted-2)]" />
              <span className="dot w-1 h-1 rounded-full bg-[var(--muted-2)]" />
            </span>
          </div>
        )}
        {entries.map((e) => (
          <div
            key={e.id}
            className="flex items-center gap-1.5 text-[11px] font-mono leading-tight"
          >
            <span className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded ${
              e.ok ? "text-[var(--ok)]" : "text-[var(--danger)]"
            }`}>
              {e.ok ? <Icon.Check size={9} /> : <Icon.X size={9} />}
            </span>
            {e.persona && (
              <span className="text-[9.5px] px-1 rounded bg-white border border-[var(--line)] text-[var(--muted)] shrink-0">
                {PERSONA_LABEL[e.persona] ?? e.persona}
              </span>
            )}
            <span className="text-[var(--text)] shrink-0">{e.name}</span>
            <span className="text-[var(--muted)] truncate">— {TOOL_LABEL[e.name] ?? e.name}</span>
            {e.attempt && e.attempt > 1 && (
              <span className="text-[9.5px] px-1 rounded bg-amber-50 text-[var(--warn)] shrink-0">#{e.attempt}</span>
            )}
            {e.injected && (
              <span className="text-[9.5px] px-1 rounded bg-amber-50 text-[var(--warn)] shrink-0">chaos</span>
            )}
            {e.ms !== undefined && (
              <span className="text-[9.5px] text-[var(--muted-2)] tabular-nums ml-auto shrink-0">{e.ms}ms</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Markdown wrapper

function Markdown({ source, compact = false }: { source: string; compact?: boolean }) {
  return (
    <div
      className={`prose-md ${compact ? "prose-md-compact" : ""}`}
    >
      <Streamdown
        parseIncompleteMarkdown
        controls={false}
        components={{
          p: ({ children }) => <p className="m-0 mb-1 last:mb-0">{children}</p>,
          ul: ({ children }) => <ul className="list-disc pl-4 my-1 space-y-0.5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-4 my-1 space-y-0.5">{children}</ol>,
          li: ({ children }) => <li className="leading-snug">{children}</li>,
          strong: ({ children }) => <strong className="text-[var(--text)] font-semibold">{children}</strong>,
          em: ({ children }) => <em className="text-[var(--brand-deep)] not-italic font-medium">{children}</em>,
          code: ({ children }) => (
            <code className="px-1 py-0.5 rounded bg-[var(--soft)] text-[var(--text)] font-mono text-[0.92em]">
              {children}
            </code>
          ),
          a: ({ children, href }) => (
            <a href={href} className="text-[var(--brand-deep)] underline" target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
          h1: ({ children }) => <div className="text-[13px] font-semibold mt-1 mb-1">{children}</div>,
          h2: ({ children }) => <div className="text-[12.5px] font-semibold mt-1 mb-1">{children}</div>,
          h3: ({ children }) => <div className="text-[12px] font-semibold mt-1 mb-1">{children}</div>,
          hr: () => <hr className="my-1.5 border-[var(--line)]" />,
        }}
      >
        {source}
      </Streamdown>
    </div>
  );
}

// ------------------------------------------------------------------ utils

let _id = 0;
function mid() {
  _id++;
  return `m${_id}-${_id * 7}`;
}

function argSummary(tool: string, args: any): string {
  if (!args) return "";
  switch (tool) {
    case "book_restaurant":
      return `${args.restaurant_id ?? ""} · ${args.party_size ?? "?"}人 · ${args.time ?? ""}`;
    case "book_attraction_ticket":
      return `${args.attraction_id ?? ""} ×${args.quantity ?? 1}${args.time ? " · " + args.time : ""}`;
    case "order_delivery_to_restaurant":
      return `${args.item ?? ""} → 送达 ${args.arrive_before ?? "?"}`;
    case "cancel_restaurant":
      return `booking_id=${args.booking_id ?? "?"}`;
    case "refund_attraction_ticket":
      return `ticket_id=${args.ticket_id ?? "?"}`;
    case "cancel_delivery_order":
      return `order_id=${args.order_id ?? "?"}`;
    default:
      return "";
  }
}

function extractDetail(log: ToolCallLog): string | undefined {
  const r: any = log.result ?? {};
  if (r.booking_id) return `booking_id=${r.booking_id}`;
  if (r.ticket_id) return `ticket_id=${r.ticket_id}`;
  if (r.order_id) return `order_id=${r.order_id}`;
  if (r.refunded || r.cancelled) return "已撤销";
  return undefined;
}

function renderPlanShareText(plan: FinalPlan, label: string): string {
  const lines: string[] = [];
  lines.push(`【美团周末规划助手 · ${label}】`);
  lines.push("");
  lines.push(plan.summary);
  lines.push("");
  lines.push("时间线：");
  for (const t of plan.timeline) {
    lines.push(`- ${t.start_time}–${t.end_time}　${t.title}　${t.detail}`);
  }
  lines.push("");
  lines.push(`预计花费：¥${plan.estimated_cost}`);
  return lines.join("\n");
}
