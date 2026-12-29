// Preloaded into a fixture script to record that it closes its connection pool.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

const { Pool, Client } = createRequire(import.meta.url)("pg");
const end = Pool.prototype.end;
Pool.prototype.end = function (...args) {
  appendFileSync(process.env.DB_CLOSE_RECORD, "closed\n");
  return end.apply(this, args);
};
if (process.env.DB_FAIL_QUERIES) {
  Pool.prototype.query = () => Promise.reject(new Error("injected query failure"));
}
// Makes the script's own cleanup throw.
if (process.env.DB_FAIL_DELETES) {
  for (const prototype of [Pool.prototype, Client.prototype]) {
    const query = prototype.query;
    prototype.query = function (first, ...rest) {
      const text = typeof first === "string" ? first : first?.text;
      if (/^\s*DELETE/i.test(text ?? "")) {
        return Promise.reject(new Error("injected delete failure"));
      }
      return query.call(this, first, ...rest);
    };
  }
}
