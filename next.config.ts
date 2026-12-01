import type { NextConfig } from "next";
import { staticSecurityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
	experimental: {
		agentUpgrade: "security",
	},
	turbopack: {
		root: process.cwd(),
	},
	poweredByHeader: false,
	async headers() {
		return [{ source: "/:path*", headers: staticSecurityHeaders(process.env.NODE_ENV === "production") }];
	},
};

export default nextConfig;
