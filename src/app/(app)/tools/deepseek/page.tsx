import type { Metadata } from "next";
import DeepseekPage from "./page-client";

export const metadata: Metadata = { title: "DeepSeek 对话" };

export default function Page() {
  return <DeepseekPage />;
}
