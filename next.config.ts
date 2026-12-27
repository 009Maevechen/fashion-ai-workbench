import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  // `next build` 与 `next dev` 共用 .next 会互相污染。验证构建时可通过
  // NEXT_DIST_DIR 指定独立目录，避免覆盖正在运行的开发服务产物。
  distDir: process.env.NEXT_DIST_DIR || ".next",
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  // 运行时通过绝对路径读图会让 Next.js 过度追踪工作区。
  // 历史构建、备份和业务图片都不是服务器源码，不应被递归拷贝进 standalone。
  outputFileTracingExcludes: {
    "*": [
      ".backups/**",
      ".next/**",
      ".next-build/**",
      ".next-dev/**",
      ".next-old-*/**",
      ".next-stability/**",
      "data/**",
      "desktop-runtime/**",
      "logs/**",
      "out/**",
      "outputs/**",
      "release/**",
      "temp/**",
      "uploads/**",
    ],
  },
  eslint: { ignoreDuringBuilds: process.env.NEXT_SKIP_BUILD_CHECKS === "1" },
  typescript: { ignoreBuildErrors: process.env.NEXT_SKIP_BUILD_CHECKS === "1" },
  // Keep image codecs as complete runtime dependencies. Bundling their native
  // binaries/WASM into split server chunks can leave Windows desktop builds
  // unable to decode uploads even though the same files work in development.
  serverExternalPackages: ["sharp", "heic-convert", "heic-decode", "libheif-js", "onnxruntime-node"],
  experimental: { serverActions: { bodySizeLimit: "32mb" } },
};
export default nextConfig;
