import { existsSync } from "node:fs";

// Playwright does not read .env.local; tests that need the local stack's settings import this.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
