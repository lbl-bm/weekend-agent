# 美团周末规划助手 · 设计文档

> 一句话：把"今天下午想出去玩"这种自然语言目标，变成一份**可落地、已下单**的方案，通过 IM 直接发给老婆/朋友群。

## 1. Planning 策略：Plan → Confirm → Execute

把 Agent 切成三段式，**而不是**让 LLM 一路 ReAct 到底：

```
                ┌──── Plan 阶段 ────┐  ┌── Confirm ──┐  ┌── Execute 阶段 ──┐
用户一句话目标 →  LLM + 只读工具循环  →   人审/确认    →   LLM + 副作用工具    → 完工总结
                 输出结构化 JSON 方案     UI 卡片渲染      串行下单/预订/发送
```

| 阶段 | 模型角色 | 允许工具 | 退出条件 |
|---|---|---|---|
| **Plan** | 规划师 | `READ_ONLY_TOOLS`：画像 / POI / 餐厅 / 活动 / 余位 / 排队 / 打车预估 | LLM 不再 `tool_calls`，输出 JSON 方案 |
| **Confirm** | — | — | 用户在 UI 点"确认"（或追加意见 → 回到 Plan） |
| **Execute** | 执行助手 | `SIDE_EFFECT_TOOLS`：`book_*` / `order_delivery_to_restaurant` / `send_plan_to_contact` | 全部 pending_actions 完成或重试失败后给总结 |

**为什么分段？**
1. **副作用隔离**：Plan 阶段绝对不会下单，避免方案没看就先把钱花了。代码层面通过 `READ_ONLY_TOOLS` 集合做白名单拦截，模型即便错误调用也会被 `route` 直接拒绝并把错误回灌给它。
2. **结构化交接**：Plan 输出 JSON Schema 化的 `FinalPlan`，前端拿去渲染时间线、候选、预算。
3. **人在回路**：把"赛题里把手机递给老婆"这一步显式建模为 UI 上的 confirm 按钮，符合"先看再做"的真实交互。
4. **执行收敛**：Execute 阶段拿着已确认 `FinalPlan` + `candidates`，按 `pending_actions` 串行调用，单次失败可回退到候选列表的下一项重试。

## 2. 工具调用链路

11 个工具按职责分两类：

```
┌────────────────────── READ_ONLY (Plan) ──────────────────────┐
│ get_user_profile                ← 第 1 步必调，了解人数/饮食/预算 │
│ search_attractions              ← 玩乐 POI                     │
│ search_restaurants              ← 餐厅候选                     │
│ search_events                   ← 周末展览/市集                 │
│ check_restaurant_availability   ← 验证候选餐厅余位              │
│ get_queue_status                ← 排队状况                     │
│ estimate_taxi                   ← 时间线衔接                   │
└──────────────────────────────────────────────────────────────┘
┌─────────────────── SIDE_EFFECT (Execute) ────────────────────┐
│ book_restaurant                 ← 拿 booking_id                │
│ book_attraction_ticket          ← 拿 ticket_id                 │
│ order_delivery_to_restaurant    ← 蛋糕/鲜花送到餐厅 (依赖 booking_id) │
│ send_plan_to_contact            ← 发给老婆 / 朋友群             │
└──────────────────────────────────────────────────────────────┘
```

典型一次家庭场景的调用链（实际由 LLM 自主决定）：

```
get_user_profile(family)
  ├─ search_attractions(category=亲子乐园, max_distance_km=6)
  ├─ search_restaurants(tags=[亲子友好,低卡], need_kid_seat=true)
  └─ search_events(tags=[亲子])
check_restaurant_availability(r2, party=3, time=17:15)
estimate_taxi(家, 餐厅)
→ 输出 FinalPlan JSON
─── 用户确认 ───
book_attraction_ticket(a1, qty=3, time=16:00)
book_restaurant(r2, party=3, time=17:15, phone=…)
order_delivery_to_restaurant(蛋糕, sku=…, booking_id=BK…, arrive_before=18:00)
send_plan_to_contact(老婆, plan_text=…)
→ 完工总结
```

## 3. 异常处理

| 异常类型 | 处理策略 |
|---|---|
| **LLM 输出不是合法 JSON** | Planner 捕获 `JSON.parse` 错误，把错误信息以 `user` 消息回灌让模型修复，最多 8 轮 |
| **Plan 阶段试图调用副作用工具** | route 层硬拦截，返回 `Plan 阶段禁止调用 X`，模型在下一轮看到错误自我修正 |
| **餐厅满员（`book_restaurant` ok=false）** | Executor 系统提示要求：从 `candidates.restaurants` 里取下一个 id 重试一次；仍失败则在总结里说明并跳过 |
| **工具异常 / 超时** | `callTool` 统一 try/catch，封装为 `{ok:false, error}` 喂回给模型；模型可决定换工具 |
| **循环不收敛** | Plan 上限 8 轮、Execute 上限 12 轮；超出则前端展示已完成日志 + 提示用户介入 |
| **API key 缺失** | OpenAI SDK 抛错，SSE `error` 事件推到前端红字提示 |

## 4. 关键工程取舍

- **SSE 而不是 WebSocket**：单向推工具日志足够，Next.js 15 的 `ReadableStream` 原生支持，部署简单。
- **Mock 数据确定性**：所有"是否有位/排队人数"按 id 查表，相同输入相同输出，方便 demo 复盘。`r4`（海底捞）刻意设为满员，用来演示**回退候选**逻辑。
- **不上 LangChain**：直接用 OpenAI SDK 的 `tool_calls` 回路，代码 < 200 行就跑通，便于赛评阅读。
- **场景适配靠 system prompt + user profile**：而不是写两套代码。家庭/朋友的差异（亲子座椅、饮食偏好、人数）都打包在 `get_user_profile` 返回里，让模型自己消化。

## 5. 跑起来

```bash
pnpm install
echo "DEEPSEEK_API_KEY=sk-..." > .env.local
pnpm dev   # 打开 http://localhost:3000
```

页面上点"家庭场景"或"朋友场景" → 点"开始规划方案" → 看右侧工具流水 → 看左侧方案卡片 → 点"确认方案" → 等执行完毕看完工总结。
