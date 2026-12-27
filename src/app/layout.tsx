import "./globals.css";
import "./workflow.css";
import "./header.css";
import "./portfolio.css";
import "./studio.css";
import RootShell from "@/components/RootShell";
import ProductionNavigationGuard from "@/components/workbench/ProductionNavigationGuard";
import { Suspense } from "react";

export const metadata = {
  title: { default: "跨境视觉服务系统", template: "%s｜跨境视觉服务系统" },
  description: "跨境视觉服务系统。",
  icons: { icon: "/icon.png", apple: "/apple-touch-icon.png" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-CN"><body><ProductionNavigationGuard><Suspense fallback={<main>{children}</main>}><RootShell>{children}</RootShell></Suspense></ProductionNavigationGuard></body></html>;
}
