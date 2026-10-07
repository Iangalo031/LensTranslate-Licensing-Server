import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Next 16.3's CLI config reader can fail to parse TypeScript 5.9 output in
  // some Netlify/Linux environments even though `tsc` itself succeeds. The
  // stable compiler API avoids that build-only failure.
  experimental: {
    useTypeScriptCli: false,
  },
};

export default nextConfig;
