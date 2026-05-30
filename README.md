# 美团周末规划助手 · Weekend Agent

把一句"今天下午想和家人/朋友出去玩"，变成一份**已经下完单**的下午方案 —— 餐厅订好、门票买好、蛋糕送到餐厅、消息发给老婆。

技术栈：**Next.js 15 + TypeScript + DeepSeek v4-flash**（OpenAI SDK 兼容）。

## 快速开始

```bash
pnpm install
# .env.local 已写入 DEEPSEEK_API_KEY
pnpm dev
# → http://localhost:3000
```

## 操作

1. 选择「家庭场景」或「朋友场景」（已预置示例 prompt）
2. 点 **▶ 开始规划方案** —— 右侧实时滚动工具调用流水
3. 左侧出现方案卡片（时间线 + 候选 + 预算）
4. 点 **✅ 确认方案** —— Executor 自动跑预订/下单/发送
5. 看 🎉 完工总结里的 booking_id / order_id / msg_id

## 文件导航

```
app/page.tsx              主 UI
app/api/agent/plan        Plan SSE
app/api/agent/execute     Execute SSE
lib/agent/planner.ts      ReAct 循环（只读工具）→ JSON 方案
lib/agent/executor.ts     ReAct 循环（副作用工具）→ 完工总结
lib/tools/mock-apis.ts    11 个 Mock 工具
lib/tools/schemas.ts      OpenAI tools schema + 白名单
design.md                 设计文档（≤2 页）
```

详见 [design.md](./design.md)。
