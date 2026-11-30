import { beforeEach } from "vitest";
import { MemoryRateLimiter, setRateLimiter } from "@/lib/rate-limit";

// Unit tests never reach Postgres: every test starts with an empty in-memory limiter.
beforeEach(() => setRateLimiter(new MemoryRateLimiter()));
