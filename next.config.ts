import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // Pin the project root. Without this, Turbopack can resolve CSS imports from
  // the parent folder ("Can't resolve 'tailwindcss'") and the dev server dies.
  turbopack: {
    root: process.cwd(),
  },
  // Performance optimizations
  compress: true,
  poweredByHeader: false,
  generateEtags: true,
  // Optimize images
  images: {
    formats: ['image/webp', 'image/avif'],
    minimumCacheTTL: 60,
  },
  // Experimental features for better performance
  experimental: {
    // Tree-shake heavy barrel packages so each lazy-loaded module only pulls the
    // icons/components/helpers it actually uses (smaller per-route JS chunks).
    optimizePackageImports: [
      'lucide-react',
      '@prisma/client',
      'recharts',
      'date-fns',
    ],
  },
};

export default nextConfig;
