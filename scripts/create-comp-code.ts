/**
 * Mint a one-time plan code. Prints the code once.
 * Usage: npx tsx scripts/create-comp-code.ts
 */
import "dotenv/config";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { getDatabaseUrl } from "../src/lib/db-url";
import { generatePromoCode, PROMO_KIND_ALL_PLANS } from "../src/lib/promo-code";

async function main() {
  const adapter = new PrismaNeon({ connectionString: getDatabaseUrl() });
  const prisma = new PrismaClient({ adapter });
  const code = generatePromoCode();
  await prisma.promoCode.create({
    data: {
      code,
      kind: PROMO_KIND_ALL_PLANS,
      maxRedemptions: 1,
      note: "Created from scripts/create-comp-code.ts",
    },
  });
  console.log(code);
  console.log("Use it once on a workspace billing page. It unlocks every plan for free.");
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
