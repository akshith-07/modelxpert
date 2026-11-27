import type { NextConfig } from "next";

const API = process.env.MODELXPERT_API_URL ?? "http://localhost:8100";

const nextConfig: NextConfig = {
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API}/api/:path*` }];
  },
};

export default nextConfig;
