import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/*': ['./public/certificate-backgrounds/whiteleaf-print.png'],
  },
};

export default nextConfig;
