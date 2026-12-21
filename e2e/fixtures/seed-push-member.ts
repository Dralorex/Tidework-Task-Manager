/**
 * Creates a normal member session for the push-key gate test.
 * Requires a Postgres DATABASE_URL.
 */
import { PrismaNeon } from "@prisma/adapter-neon";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import { PrismaClient } from "../../src/generated/prisma/client";
import { getDatabaseUrl } from "../../src/lib/db-url";

const SESSION_COOKIE = "rowgon_session";

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaNeon({ connectionString: getDatabaseUrl() }),
  });

  const username = `e2e_push_${nanoid(6)}`;
  const user = await prisma.user.create({
    data: {
      username,
      passwordHash: await bcrypt.hash("password123", 10),
      platformRole: "member",
    },
  });

  const token = nanoid(48);
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 1);
  await prisma.session.create({
    data: { token, userId: user.id, expiresAt },
  });
  await prisma.$disconnect();

  process.stdout.write(
    JSON.stringify({
      cookieName: SESSION_COOKIE,
      cookieValue: token,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
