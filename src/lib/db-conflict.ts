export const BUSY_MESSAGE =
  "Someone else was changing this at the same moment. Nothing was saved — try again.";

/** Thrown to start a transaction over, as for a database conflict. */
export class RetryTransaction extends Error {}

/** A deadlock or serialization failure: the database rolled one side back. */
export function isDbConflict(error: unknown) {
  if (error instanceof RetryTransaction) return true;
  const e = error as { code?: string; message?: string; meta?: unknown; cause?: unknown };
  if (!e) return false;
  if (e.code === "P2034" || e.code === "40P01" || e.code === "40001") return true;
  const text = `${e.message ?? ""} ${JSON.stringify(e.meta ?? null)} ${JSON.stringify(e.cause ?? null)}`;
  return /40P01|40001|deadlock detected|could not serialize|TransactionWriteConflict/i.test(text);
}

/** Runs a whole transaction again, a few times, when it lost a conflict. */
export async function withConflictRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!isDbConflict(error)) throw error;
      console.warn("[db] conflict, attempt", attempt);
      if (attempt >= attempts) throw new Error(BUSY_MESSAGE);
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}
