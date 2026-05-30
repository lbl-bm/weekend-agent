// 共用类型定义
export type Scenario = "family" | "friends";

export interface UserProfile {
  user_id: string;
  scenario: Scenario;
  city: string;
  home_location: { lat: number; lng: number; name: string };
  party: { adults: number; kids: number; gender_mix?: string };
  preferences: {
    diet: string[];
    cuisine_like: string[];
    cuisine_dislike: string[];
    activity_tags: string[];
    budget_per_person: number;
  };
  notes: string[];
}

export interface Attraction {
  id: string;
  name: string;
  category: string;
  distance_km: number;
  duration_min: number;
  ticket_price: number;
  tags: string[];
  rating: number;
  open_hours: string;
}

export interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  avg_price: number;
  distance_km: number;
  rating: number;
  tags: string[];
  has_kid_seat: boolean;
}

export interface PlanItem {
  start_time: string;
  end_time: string;
  type: "attraction" | "restaurant" | "transit" | "delivery";
  ref_id?: string;
  title: string;
  detail: string;
}

export interface FinalPlan {
  summary: string;
  timeline: PlanItem[];
  candidates: {
    attractions: Attraction[];
    restaurants: Restaurant[];
  };
  estimated_cost: number;
  pending_actions: string[];
}

export interface ToolCallLog {
  name: string;
  args: any;
  result: any;
  ok: boolean;
  ms: number;
  attempt?: number; // 第几次重试
  injected_failure?: string; // 如果是 chaos 注入的失败，写明类型
}

// === 多方案竞标 ===
export type PlannerPersona = "budget" | "speed" | "experience";

export interface PlanScores {
  hard_constraints_pass: boolean; // 预算 / 距离 / 亲子可玩 等硬约束是否全过
  budget_score: number; // 0-10
  experience_score: number; // 0-10
  feasibility_score: number; // 0-10（餐厅可订/距离合理/时间衔接）
  total: number; // 加权总分
  reasons: string[]; // 评分理由
  rejected: boolean;
  rejected_reason?: string;
}

export interface RankedPlan {
  persona: PlannerPersona;
  persona_label: string;
  plan: FinalPlan;
  scores: PlanScores;
  logs: ToolCallLog[];
}

// === Chaos ===
export interface ChaosConfig {
  enabled: boolean;
  level: "low" | "medium" | "high"; // 概率档位
}

// === Saga ===
export interface CompletedAction {
  tool: string;
  args: any;
  result: any;
  // 用于补偿：如 booking_id / ticket_id / order_id
  ref_id?: string;
}

// === Replan ===
export interface ReplanContext {
  original_plan: FinalPlan;
  completed: CompletedAction[];
  blocked: { action: string; reason: string }[];
  current_time: string; // "17:35" 已经走到这里了
}
