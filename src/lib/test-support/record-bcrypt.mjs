// Preloaded into a seed script to record which passwords it hashes.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

// The seed scripts load as CommonJS, so patch that copy of bcryptjs.
const bcrypt = createRequire(import.meta.url)("bcryptjs");
const hash = bcrypt.hash;
bcrypt.hash = (password, ...rest) => {
  appendFileSync(process.env.BCRYPT_RECORD, `${password}\n`);
  return hash.call(bcrypt, password, ...rest);
};
