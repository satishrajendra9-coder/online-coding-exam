import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { pool } from "./db.js";
dotenv.config();
const email = process.env.ADMIN_EMAIL?.trim();
const password = process.env.ADMIN_PASSWORD;
const displayName = process.env.ADMIN_NAME?.trim() || "Administrator";
if (!email || !password || password.length < 12) {
  console.error("Set ADMIN_EMAIL, ADMIN_PASSWORD (at least 12 characters), and optionally ADMIN_NAME in backend/.env before running this script.");
  process.exit(1);
}
const passwordHash = await bcrypt.hash(password, 12);
await pool.query(
  `INSERT INTO admins(email,password_hash,display_name) VALUES($1,$2,$3)
   ON CONFLICT(email) DO UPDATE SET password_hash=EXCLUDED.password_hash,display_name=EXCLUDED.display_name`,
  [email.toLowerCase(), passwordHash, displayName]
);
console.log(`Administrator account created/updated for ${email}.`);
await pool.end();
