import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

/**
 * Shared Prisma client for PostgreSQL.
 * DATABASE_URL must be set before this module loads: server.js and the
 * scripts import "dotenv/config" first.
 */
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL })
});

const connectDB = async () => {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
  console.log("PostgreSQL connected");
};

export const disconnectDB = () => prisma.$disconnect();

export default connectDB;
