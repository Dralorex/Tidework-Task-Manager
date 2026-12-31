import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaPg } from "@prisma/adapter-pg";

/** Neon hosts keep the serverless driver; local and CI Postgres use node-pg. */
export function databaseHostUsesNeon(connectionString: string) {
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host.endsWith(".neon.tech") || host.endsWith(".neon.build");
  } catch {
    return false;
  }
}

export function createPrismaAdapter(connectionString: string) {
  if (databaseHostUsesNeon(connectionString)) {
    return new PrismaNeon({ connectionString });
  }
  return new PrismaPg(connectionString);
}
