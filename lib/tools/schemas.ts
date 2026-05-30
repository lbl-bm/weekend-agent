// OpenAI tools schema 定义 —— 直接喂给 DeepSeek
import type OpenAI from "openai";

export const TOOL_SCHEMAS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_user_profile",
      description: "获取用户画像（含家庭/朋友场景成员构成、饮食偏好、预算）。在规划开始前必须先调用一次，了解约束。",
      parameters: {
        type: "object",
        properties: {
          scenario: { type: "string", enum: ["family", "friends"] },
        },
        required: ["scenario"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_attractions",
      description: "按类别/标签/距离搜索玩乐 POI（亲子乐园、展览、citywalk、室内娱乐等）",
      parameters: {
        type: "object",
        properties: {
          category: { type: "string", description: "亲子乐园 / 展览 / citywalk / 亲子" },
          tags: { type: "array", items: { type: "string" } },
          max_distance_km: { type: "number" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_restaurants",
      description: "按菜系/标签/客单价/是否需要儿童座椅搜索餐厅",
      parameters: {
        type: "object",
        properties: {
          cuisine: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          max_avg_price: { type: "number" },
          need_kid_seat: { type: "boolean" },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_events",
      description: "搜索周末展览/市集/亲子活动等限时活动",
      parameters: {
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string" } },
          limit: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_restaurant_availability",
      description: "查询餐厅指定时段是否还有位置",
      parameters: {
        type: "object",
        properties: {
          restaurant_id: { type: "string" },
          party_size: { type: "integer" },
          time: { type: "string" },
        },
        required: ["restaurant_id", "party_size", "time"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_queue_status",
      description: "查询餐厅当前排队状况",
      parameters: {
        type: "object",
        properties: { restaurant_id: { type: "string" } },
        required: ["restaurant_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_restaurant",
      description: "预订餐厅。仅当用户已确认方案后才能调用",
      parameters: {
        type: "object",
        properties: {
          restaurant_id: { type: "string" },
          party_size: { type: "integer" },
          time: { type: "string" },
          contact_phone: { type: "string" },
          note: { type: "string" },
        },
        required: ["restaurant_id", "party_size", "time", "contact_phone"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_attraction_ticket",
      description: "预订景点/活动/展览门票。仅当用户已确认方案后才能调用",
      parameters: {
        type: "object",
        properties: {
          attraction_id: { type: "string" },
          quantity: { type: "integer" },
          time: { type: "string" },
        },
        required: ["attraction_id", "quantity"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "order_delivery_to_restaurant",
      description: "下单蛋糕/鲜花等并配送到餐厅。需先有 book_restaurant 返回的 booking_id",
      parameters: {
        type: "object",
        properties: {
          item: { type: "string" },
          sku: { type: "string" },
          restaurant_booking_id: { type: "string" },
          arrive_before: { type: "string" },
          note: { type: "string" },
        },
        required: ["item", "sku", "restaurant_booking_id", "arrive_before"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "estimate_taxi",
      description: "估算两点间打车时长与费用",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string" },
          to: { type: "string" },
        },
        required: ["from", "to"],
      },
    },
  },
  // ========== Saga 补偿工具（Executor 兜底回滚时调用） ==========
  {
    type: "function",
    function: {
      name: "cancel_restaurant",
      description: "撤销已成功的餐厅预订（saga 回滚），需要 booking_id",
      parameters: {
        type: "object",
        properties: { booking_id: { type: "string" } },
        required: ["booking_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "refund_attraction_ticket",
      description: "退掉已购的景点门票（saga 回滚），需要 ticket_id",
      parameters: {
        type: "object",
        properties: { ticket_id: { type: "string" } },
        required: ["ticket_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancel_delivery_order",
      description: "取消已下的配送订单（saga 回滚），需要 order_id",
      parameters: {
        type: "object",
        properties: { order_id: { type: "string" } },
        required: ["order_id"],
      },
    },
  },
];

// Plan 阶段允许的检索类工具（不包含真实下单）
export const READ_ONLY_TOOLS = new Set([
  "get_user_profile",
  "search_attractions",
  "search_restaurants",
  "search_events",
  "check_restaurant_availability",
  "get_queue_status",
  "estimate_taxi",
]);

// Execute 阶段才允许的"副作用"工具
export const SIDE_EFFECT_TOOLS = new Set([
  "book_restaurant",
  "book_attraction_ticket",
  "order_delivery_to_restaurant",
]);

// Saga 补偿工具：仅在不可恢复失败回滚时由 Executor 主动调用
export const COMPENSATION_TOOLS = new Set([
  "cancel_restaurant",
  "refund_attraction_ticket",
  "cancel_delivery_order",
]);

// 主动作 → 对应补偿工具的映射（用于程序化回滚）
export const COMPENSATION_MAP: Record<string, { tool: string; argKey: string; resultKey: string }> = {
  book_restaurant: { tool: "cancel_restaurant", argKey: "booking_id", resultKey: "booking_id" },
  book_attraction_ticket: { tool: "refund_attraction_ticket", argKey: "ticket_id", resultKey: "ticket_id" },
  order_delivery_to_restaurant: { tool: "cancel_delivery_order", argKey: "order_id", resultKey: "order_id" },
};
