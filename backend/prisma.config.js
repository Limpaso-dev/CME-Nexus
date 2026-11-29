import "dotenv/config";
import { defineConfig } from "prisma/config";

// Prisma CLI configuration (migrate, generate, studio).
// DATABASE_URL comes from the environment or backend/.env.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations"
  },
  datasource: {
    url: process.env.DATABASE_URL
  }
});
