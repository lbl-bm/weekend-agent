// Chaos Mode: 确定性故障注入 + 补偿工具支持
// 设计目标：
//   1. 失败按"调用次数 mod N"决定，可复现，演示时评委看几次结果都一致
//   2. 重试一次会成功（演示重试逻辑）；某些是"硬失败"（演示候选切换 / saga 回滚）
//   3. 维护一个内存"已下单台账"，补偿工具能查到订单并标记为 cancelled

import type {
  UserProfile,
  Attraction,
  Restaurant,
  ToolCallLog,
  ChaosConfig,
} from "../types";

// ========== Mock 数据 ==========

const USERS: Record<string, UserProfile> = {
  family: {
    user_id: "u_xiaoming",
    scenario: "family",
    city: "深圳",
    home_location: { lat: 22.54, lng: 114.05, name: "福田区景田" },
    party: { adults: 2, kids: 1 },
    preferences: {
      diet: ["低卡", "少油", "老婆减肥中"],
      cuisine_like: ["粤菜", "日料", "轻食沙拉"],
      cuisine_dislike: ["油炸", "重辣"],
      activity_tags: ["亲子", "室内", "5岁可玩"],
      budget_per_person: 200,
    },
    notes: ["孩子5岁需亲子友好", "下午4-6点档", "婆是核心需求方"],
  },
  friends: {
    user_id: "u_xiaoming",
    scenario: "friends",
    city: "深圳",
    home_location: { lat: 22.54, lng: 114.05, name: "福田区景田" },
    party: { adults: 4, kids: 0, gender_mix: "2男2女" },
    preferences: {
      diet: [],
      cuisine_like: ["火锅", "韩餐", "日料", "精酿"],
      cuisine_dislike: [],
      activity_tags: ["展览", "citywalk", "聚餐"],
      budget_per_person: 250,
    },
    notes: ["4人聚会", "下午4-6点档", "希望有展览或citywalk"],
  },
};

const ATTRACTIONS: Attraction[] = [
  { id: "a1", name: "孩子王亲子乐园·福田店", category: "亲子乐园", distance_km: 2.1, duration_min: 90, ticket_price: 88, tags: ["亲子", "室内", "3-8岁"], rating: 4.6, open_hours: "10:00-21:00" },
  { id: "a2", name: "Meland Club 室内乐园", category: "亲子乐园", distance_km: 3.4, duration_min: 120, ticket_price: 168, tags: ["亲子", "室内", "高端"], rating: 4.8, open_hours: "10:00-22:00" },
  { id: "a3", name: "深圳当代艺术馆·光影展", category: "展览", distance_km: 4.2, duration_min: 90, ticket_price: 78, tags: ["展览", "拍照", "情侣朋友"], rating: 4.7, open_hours: "10:00-20:00" },
  { id: "a4", name: "华侨城创意园citywalk", category: "citywalk", distance_km: 5.8, duration_min: 100, ticket_price: 0, tags: ["citywalk", "免费", "文艺"], rating: 4.5, open_hours: "全天" },
  { id: "a5", name: "深圳书城·绘本馆", category: "亲子", distance_km: 1.2, duration_min: 60, ticket_price: 0, tags: ["亲子", "免费", "安静"], rating: 4.4, open_hours: "10:00-22:00" },
  { id: "a6", name: "OCT-LOFT复古市集", category: "citywalk", distance_km: 5.5, duration_min: 90, ticket_price: 0, tags: ["citywalk", "市集", "周末限定"], rating: 4.6, open_hours: "12:00-21:00" },
];

const RESTAURANTS: Restaurant[] = [
  { id: "r1", name: "绿茵阁·轻食沙拉", cuisine: "轻食", avg_price: 95, distance_km: 1.8, rating: 4.5, tags: ["低卡", "亲子友好", "包间"], has_kid_seat: true },
  { id: "r2", name: "鲜芋仙·健康粤菜", cuisine: "粤菜", avg_price: 145, distance_km: 2.4, rating: 4.7, tags: ["粤菜", "亲子友好", "少油"], has_kid_seat: true },
  { id: "r3", name: "炉端烧·日料居酒屋", cuisine: "日料", avg_price: 230, distance_km: 3.1, rating: 4.8, tags: ["日料", "聚餐", "包间", "适合朋友"], has_kid_seat: false },
  { id: "r4", name: "海底捞·岁宝店", cuisine: "火锅", avg_price: 180, distance_km: 2.8, rating: 4.6, tags: ["火锅", "聚餐", "热闹"], has_kid_seat: true },
  { id: "r5", name: "首尔故事·韩餐", cuisine: "韩餐", avg_price: 160, distance_km: 3.6, rating: 4.5, tags: ["韩餐", "聚餐", "适合朋友"], has_kid_seat: false },
  { id: "r6", name: "牧场の家·亲子餐厅", cuisine: "西餐", avg_price: 188, distance_km: 2.0, rating: 4.7, tags: ["亲子友好", "儿童区", "包间"], has_kid_seat: true },
];

const seatStatus = (id: string) => {
  const map: Record<string, { available: boolean; queue: number }> = {
    r1: { available: true, queue: 0 },
    r2: { available: true, queue: 2 },
    r3: { available: true, queue: 5 },
    r4: { available: false, queue: 18 },
    r5: { available: true, queue: 3 },
    r6: { available: true, queue: 1 },
  };
  return map[id] ?? { available: true, queue: 0 };
};

// ========== Chaos 引擎 ==========
// 为了演示**可复现**，按"工具名 + 调用计数"做确定性失败：
//   - low: 每个副作用工具的第 1 次调用 100% 一过；不注入
//   - medium: book_restaurant 第 1 次调用注入 timeout（重试一次成功）
//             book_attraction_ticket 第 1 次调用 sold_out（必须切换 candidate）
//   - high: 在 medium 基础上，order_delivery_to_restaurant 总是失败（演示 saga 回滚）
//             send_plan_to_contact 第 1 次 offline，重试成功

let CHAOS: ChaosConfig = { enabled: false, level: "medium" };
const callCounts: Record<string, number> = {};

export function setChaos(cfg: ChaosConfig) {
  CHAOS = cfg;
  for (const k of Object.keys(callCounts)) delete callCounts[k];
}
export function getChaos(): ChaosConfig {
  return CHAOS;
}

// 返回一个 fault 描述；null 表示放过
function maybeInjectFault(toolName: string): {
  type: "timeout" | "sold_out" | "offline" | "service_5xx" | "no_seat";
  message: string;
} | null {
  if (!CHAOS.enabled) return null;
  callCounts[toolName] = (callCounts[toolName] ?? 0) + 1;
  const n = callCounts[toolName];
  const lv = CHAOS.level;

  if (toolName === "book_restaurant") {
    if (lv === "medium" && n === 1)
      return { type: "timeout", message: "餐厅系统超时（500ms 未响应）" };
    if (lv === "high" && n === 1)
      return { type: "service_5xx", message: "餐厅服务 503 不可用" };
  }
  if (toolName === "book_attraction_ticket") {
    if ((lv === "medium" || lv === "high") && n === 1)
      return { type: "sold_out", message: "门票已售罄，需切换其他景点" };
  }
  if (toolName === "order_delivery_to_restaurant") {
    if (lv === "high")
      // high 模式下蛋糕送餐总是失败，触发 saga 回滚
      return { type: "service_5xx", message: "配送系统暂不可用（演示 saga 回滚）" };
  }
  if (toolName === "send_plan_to_contact") {
    if (lv === "high" && n === 1)
      return { type: "offline", message: "联系人离线，重试中" };
  }
  return null;
}

// ========== 订单台账（用于补偿） ==========
interface BookingRecord {
  id: string;
  tool: string;
  args: any;
  status: "active" | "cancelled";
  created_at: number;
}
const ledger: Record<string, BookingRecord> = {};

export function getLedger() {
  return Object.values(ledger);
}
export function resetLedger() {
  for (const k of Object.keys(ledger)) delete ledger[k];
}

// ========== 工具实现 ==========

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 一个稳定的递增计数器，用来生成可预测的 id（不用 Date.now，便于 demo 复现）
let idSeq = 1000;
const nextId = (prefix: string) => `${prefix}${(idSeq++).toString()}`;

export const tools = {
  async get_user_profile(args: { scenario: "family" | "friends" }) {
    await sleep(50);
    const u = USERS[args.scenario];
    if (!u) throw new Error(`unknown scenario: ${args.scenario}`);
    return u;
  },

  async search_attractions(args: {
    category?: string;
    tags?: string[];
    max_distance_km?: number;
    limit?: number;
  }) {
    await sleep(80);
    let list = ATTRACTIONS.slice();
    if (args.category) list = list.filter((a) => a.category === args.category);
    if (args.tags?.length)
      list = list.filter((a) => args.tags!.some((t) => a.tags.includes(t)));
    if (args.max_distance_km != null)
      list = list.filter((a) => a.distance_km <= args.max_distance_km!);
    list.sort((a, b) => b.rating - a.rating);
    return list.slice(0, args.limit ?? 5);
  },

  async search_restaurants(args: {
    cuisine?: string;
    tags?: string[];
    max_avg_price?: number;
    need_kid_seat?: boolean;
    limit?: number;
  }) {
    await sleep(80);
    let list = RESTAURANTS.slice();
    if (args.cuisine) list = list.filter((r) => r.cuisine === args.cuisine);
    if (args.tags?.length)
      list = list.filter((r) => args.tags!.some((t) => r.tags.includes(t)));
    if (args.max_avg_price != null)
      list = list.filter((r) => r.avg_price <= args.max_avg_price!);
    if (args.need_kid_seat) list = list.filter((r) => r.has_kid_seat);
    list.sort((a, b) => b.rating - a.rating);
    return list.slice(0, args.limit ?? 5);
  },

  async search_events(args: { tags?: string[]; limit?: number }) {
    await sleep(60);
    const events = [
      { id: "e1", name: "周末光影艺术节", venue_id: "a3", time: "14:00-21:00", price: 78 },
      { id: "e2", name: "OCT-LOFT复古市集（周末限定）", venue_id: "a6", time: "12:00-21:00", price: 0 },
      { id: "e3", name: "亲子绘本故事会", venue_id: "a5", time: "15:00-16:30", price: 0 },
    ];
    return events.slice(0, args.limit ?? 3);
  },

  async check_restaurant_availability(args: {
    restaurant_id: string;
    party_size: number;
    time: string;
  }) {
    await sleep(70);
    const s = seatStatus(args.restaurant_id);
    return {
      restaurant_id: args.restaurant_id,
      time: args.time,
      party_size: args.party_size,
      has_seat: s.available && s.queue < 10,
      hint: s.available
        ? s.queue === 0
          ? "可直接入座"
          : `当前排队 ${s.queue} 桌，建议提前预订`
        : "已满，建议换餐厅或换时段",
    };
  },

  async get_queue_status(args: { restaurant_id: string }) {
    await sleep(40);
    const s = seatStatus(args.restaurant_id);
    return {
      restaurant_id: args.restaurant_id,
      queue: s.queue,
      wait_min_estimate: s.queue * 8,
    };
  },

  async book_restaurant(args: {
    restaurant_id: string;
    party_size: number;
    time: string;
    contact_phone: string;
    note?: string;
  }) {
    const fault = maybeInjectFault("book_restaurant");
    if (fault) {
      await sleep(fault.type === "timeout" ? 500 : 100);
      return {
        ok: false,
        reason: fault.type,
        message: fault.message,
        retryable: fault.type === "timeout" || fault.type === "service_5xx",
      };
    }
    await sleep(150);
    const s = seatStatus(args.restaurant_id);
    if (!s.available) {
      return {
        ok: false,
        reason: "no_seat",
        message: `餐厅 ${args.restaurant_id} 当前已满，预订失败`,
        retryable: false,
      };
    }
    const id = nextId("BK");
    const ref_id = `${id}-${args.restaurant_id}`;
    ledger[ref_id] = {
      id: ref_id,
      tool: "book_restaurant",
      args,
      status: "active",
      created_at: idSeq,
    };
    return {
      ok: true,
      booking_id: ref_id,
      restaurant_id: args.restaurant_id,
      time: args.time,
      party_size: args.party_size,
      hold_minutes: 15,
    };
  },

  async book_attraction_ticket(args: {
    attraction_id: string;
    quantity: number;
    time?: string;
  }) {
    const fault = maybeInjectFault("book_attraction_ticket");
    if (fault) {
      await sleep(120);
      return {
        ok: false,
        reason: fault.type,
        message: fault.message,
        retryable: false, // sold_out 必须换景点
      };
    }
    await sleep(150);
    const id = nextId("TK");
    const ref_id = `${id}-${args.attraction_id}`;
    ledger[ref_id] = {
      id: ref_id,
      tool: "book_attraction_ticket",
      args,
      status: "active",
      created_at: idSeq,
    };
    return {
      ok: true,
      ticket_id: ref_id,
      attraction_id: args.attraction_id,
      quantity: args.quantity,
      time: args.time ?? "any",
    };
  },

  async order_delivery_to_restaurant(args: {
    item: string;
    sku: string;
    restaurant_booking_id: string;
    arrive_before: string;
    note?: string;
  }) {
    const fault = maybeInjectFault("order_delivery_to_restaurant");
    if (fault) {
      await sleep(120);
      return {
        ok: false,
        reason: fault.type,
        message: fault.message,
        retryable: false,
      };
    }
    await sleep(120);
    const ref_id = nextId("OD");
    ledger[ref_id] = {
      id: ref_id,
      tool: "order_delivery_to_restaurant",
      args,
      status: "active",
      created_at: idSeq,
    };
    return {
      ok: true,
      order_id: ref_id,
      item: args.item,
      sku: args.sku,
      arrive_before: args.arrive_before,
      destination: `restaurant booking ${args.restaurant_booking_id}`,
    };
  },

  async estimate_taxi(args: { from: string; to: string }) {
    await sleep(50);
    return {
      from: args.from,
      to: args.to,
      duration_min: 15,
      fare: 28,
      distance_km: 5.2,
    };
  },

  async send_plan_to_contact(args: {
    contact: string;
    plan_text: string;
  }) {
    const fault = maybeInjectFault("send_plan_to_contact");
    if (fault) {
      await sleep(80);
      return {
        ok: false,
        reason: fault.type,
        message: fault.message,
        retryable: true,
      };
    }
    await sleep(80);
    const ref_id = nextId("MSG");
    return {
      ok: true,
      msg_id: ref_id,
      contact: args.contact,
      preview: args.plan_text.slice(0, 60),
    };
  },

  // ========== Saga 补偿工具 ==========
  async cancel_restaurant(args: { booking_id: string }) {
    await sleep(80);
    const rec = ledger[args.booking_id];
    if (!rec) return { ok: false, message: `订单 ${args.booking_id} 不存在` };
    if (rec.status === "cancelled")
      return { ok: true, idempotent: true, booking_id: args.booking_id };
    rec.status = "cancelled";
    return { ok: true, booking_id: args.booking_id, refunded: true };
  },

  async refund_attraction_ticket(args: { ticket_id: string }) {
    await sleep(80);
    const rec = ledger[args.ticket_id];
    if (!rec) return { ok: false, message: `票号 ${args.ticket_id} 不存在` };
    if (rec.status === "cancelled")
      return { ok: true, idempotent: true, ticket_id: args.ticket_id };
    rec.status = "cancelled";
    return { ok: true, ticket_id: args.ticket_id, refunded: true };
  },

  async cancel_delivery_order(args: { order_id: string }) {
    await sleep(80);
    const rec = ledger[args.order_id];
    if (!rec) return { ok: false, message: `订单 ${args.order_id} 不存在` };
    if (rec.status === "cancelled")
      return { ok: true, idempotent: true, order_id: args.order_id };
    rec.status = "cancelled";
    return { ok: true, order_id: args.order_id, refunded: true };
  },
} as const;

export type ToolName = keyof typeof tools;

// 带 log 的统一调度入口
export async function callTool(
  name: string,
  args: any,
): Promise<ToolCallLog> {
  const t0 = Date.now();
  try {
    const fn = (tools as any)[name];
    if (!fn) throw new Error(`unknown tool: ${name}`);
    const result = await fn(args);
    const log: ToolCallLog = {
      name,
      args,
      result,
      ok: result?.ok !== false,
      ms: Date.now() - t0,
    };
    if (result && result.ok === false && result.reason) {
      log.injected_failure = `${result.reason}: ${result.message}`;
    }
    return log;
  } catch (e: any) {
    return {
      name,
      args,
      result: { error: e?.message ?? String(e) },
      ok: false,
      ms: Date.now() - t0,
    };
  }
}
