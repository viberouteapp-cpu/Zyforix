// Who is calling? Telegram Mini App initData, wallet sign-in, session tokens.
import * as jose from "npm:jose@5";
import { recoverMessageAddress } from "npm:viem@2";
import { config } from "./config.ts";
import { GameError, tx } from "./db.ts";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmac(key: Uint8Array | ArrayBuffer, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export { safeEqual };

/** Validate Telegram WebApp initData; returns the Telegram user. */
export async function verifyTelegramInitData(initData: string, botToken = config.BOT_TOKEN): Promise<any> {
  if (!botToken) throw new GameError("Telegram login not configured", 401);
  const params = new URLSearchParams(initData);
  const received = params.get("hash");
  if (!received) throw new GameError("Missing hash", 401);
  params.delete("hash");   // every other field, `signature` included, is covered by the HMAC (Telegram Mini Apps docs)
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const expected = hex(await hmac(secret, check));
  if (!safeEqual(expected, received)) throw new GameError("Bad Telegram signature", 401);
  const authDate = Number(params.get("auth_date") || 0);
  if (Date.now() / 1000 - authDate > config.TELEGRAM_INITDATA_MAX_AGE) throw new GameError("Telegram login expired, reopen the app", 401);
  try {
    const user = JSON.parse(params.get("user") || "");
    if (!Number.isInteger(Number(user.id))) throw new Error();
    return user;
  } catch {
    throw new GameError("No user in initData", 401);
  }
}

export function normalizeAddress(addr: string): string {
  addr = (addr || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new GameError("Invalid wallet address");
  return addr.toLowerCase();
}

export async function issueNonce(address: string, purpose = "login"): Promise<string> {
  address = normalizeAddress(address);
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
  const issued = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const action = purpose === "link" ? "link this wallet to your Telegram account" : purpose === "admin" ? "sign in to the admin console" : "sign in";
  const message = `Zyforix wants you to ${action}.\n\nAddress: ${address}\nChain ID: ${config.CHAIN_ID}\nNonce: ${nonce}\n` +
    `Issued At: ${issued}\n\nSigning only proves you own this wallet. It is free and does not move any funds.`;
  await tx((t) => t`
    INSERT INTO auth_nonces (address, nonce, message, expires_at)
    VALUES (${address}, ${nonce}, ${message}, NOW() + INTERVAL '10 minutes')
    ON CONFLICT (address) DO UPDATE SET nonce = EXCLUDED.nonce, message = EXCLUDED.message, expires_at = EXCLUDED.expires_at`);
  return message;
}

/** Consumes the nonce; returns the lower-case address if the signature matches. */
export async function verifyWalletSignature(address: string, signature: string): Promise<string> {
  address = normalizeAddress(address);
  const [row] = await tx((t) => t`DELETE FROM auth_nonces WHERE address = ${address} RETURNING message, expires_at`);
  if (!row) throw new GameError("No pending sign-in for this wallet; request a new message", 401);
  if (new Date(row.expires_at) < new Date()) throw new GameError("Sign-in message expired; try again", 401);
  let recovered: string;
  try {
    const sig = (signature.startsWith("0x") ? signature : "0x" + signature) as `0x${string}`;
    recovered = await recoverMessageAddress({ message: row.message, signature: sig });
  } catch {
    throw new GameError("Unreadable signature", 401);
  }
  if (recovered.toLowerCase() !== address) throw new GameError("Signature does not match wallet", 401);
  return address;
}

const key = () => {
  if (!config.SESSION_SECRET) throw new GameError("Server misconfigured: SESSION_SECRET is not set", 500);
  return enc.encode(config.SESSION_SECRET);
};

export async function makeToken(userId: string, kind: string, ttl = config.SESSION_TTL_SECONDS): Promise<string> {
  return await new jose.SignJWT({ kind }).setProtectedHeader({ alg: "HS256" }).setSubject(String(userId))
    .setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + ttl).sign(key());
}

export type User = { user_id: string; kind: string };

export async function readToken(token: string): Promise<User> {
  try {
    const { payload } = await jose.jwtVerify(token, key(), { algorithms: ["HS256"] });
    return { user_id: String(payload.sub), kind: String(payload.kind) };
  } catch {
    throw new GameError("Session expired, please reconnect", 401);
  }
}

export async function currentUser(authorization: string | undefined): Promise<User> {
  if (!authorization || !authorization.toLowerCase().startsWith("bearer ")) throw new GameError("Sign in first", 401);
  const u = await readToken(authorization.slice(7).trim());
  if (u.kind === "admin") throw new GameError("Admin sessions can't play — sign in as a player", 401);
  return u;
}

/** Admin session (wallet-signed, 8 hours). Returns the lower-case wallet. */
export async function adminWallet(authorization: string | undefined): Promise<string> {
  if (!authorization || !authorization.toLowerCase().startsWith("bearer ")) throw new GameError("forbidden", 403);
  const u = await readToken(authorization.slice(7).trim()).catch(() => { throw new GameError("Admin session expired, sign in again", 401); });
  if (u.kind !== "admin") throw new GameError("forbidden", 403);
  return u.user_id;
}

export async function optionalUser(authorization: string | undefined): Promise<User | null> {
  try { return await currentUser(authorization); } catch { return null; }
}
