import { existsSync } from "node:fs";

// Load local Supabase connection details (written from `supabase status`).
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
