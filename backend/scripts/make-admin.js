// Promote an existing account to admin (the app has no UI for this).
// Usage: npm run db:make-admin -- someone@example.com
import "dotenv/config";
import { prisma } from "../src/config/db.js";

const email = process.argv[2]?.trim().toLowerCase();

if (!email) {
  console.error("Usage: npm run db:make-admin -- <email>");
  process.exit(1);
}

try {
  const user = await prisma.user.update({
    where: { email },
    data: { role: "admin" },
    select: { email: true, role: true }
  });
  console.log(`${user.email} is now ${user.role}. They must log in again to get admin access.`);
} catch (error) {
  if (error?.code === "P2025") {
    console.error(`No account found for ${email}. Register it first.`);
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
