const windowsDev = process.platform === "win32" && process.env.NODE_ENV === "development";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.PAPERFORGE_E2E ? ".next-e2e" : ".next",
  typescript: { tsconfigPath: process.env.PAPERFORGE_E2E ? "tsconfig.e2e.json" : "tsconfig.json" },
  poweredByHeader: false,
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    proxyClientMaxBodySize: "26mb",
    // Use the installed TypeScript compiler API in the Windows development server.
    useTypeScriptCli: !windowsDev,
    workerThreads: windowsDev,
  },
  // Keep SSE streams uncompressed so the proxy doesn't buffer them.
  compress: false,
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${process.env.NEXT_API_PROXY_TARGET || 'http://127.0.0.1:8000'}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
