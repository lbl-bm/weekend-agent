import "./globals.css";
import "streamdown/styles.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "美团周末规划助手 · Weekend Agent",
  description: "Plan → Confirm → Execute, powered by DeepSeek v4-flash",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
