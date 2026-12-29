import { FlatCompat } from "@eslint/eslintrc";
import path from "node:path";
import { fileURLToPath } from "node:url";
const baseDirectory = path.dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory });
const config = [
  { ignores: [".backups/**", ".next/**", ".next-build/**", ".next-dev/**", ".next-old-*/**", ".next-stability/**", ".next-stalled-*/**", ".next-*-stalled-*/**", "desktop-runtime/**", "out/**", "release/**", "data/**", "logs/**", "outputs/**", "temp/**", "uploads/**", ".venv/**", "node_modules/**", "next-env.d.ts"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  { rules: { "@next/next/no-html-link-for-pages": "off", "@next/next/no-img-element": "off" } },
];
export default config;
