// Preloaded into a fixture script to record that it closes its connection pool.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

const { Pool } = createRequire(import.meta.url)("pg");
const end = Pool.prototype.end;
Pool.prototype.end = function (...args) {
  appendFileSync(process.env.DB_CLOSE_RECORD, "closed\n");
  return end.apply(this, args);
};
if (process.env.DB_FAIL_QUERIES) {
  Pool.prototype.query = () => Promise.reject(new Error("injected query failure"));
}
