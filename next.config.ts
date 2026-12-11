import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres"],
  // 本機（Windows）建置時預設會開 CPU 數量的 worker，記憶體不夠會崩潰；Vercel 上不限制。
  experimental: process.env.VERCEL ? {} : { cpus: 4 },
};

export default nextConfig;
