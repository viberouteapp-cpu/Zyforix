// Daily puzzles: one chess "mate in 2" and one 10×10 draughts "shot" a day, the same for everyone.
// The sets are generated offline (tools/gen_puzzles.js) and checked there by brute force. Here the server only
// checks answers: chess needs the one winning first move, a legal reply and mate; draughts needs your moves, with
// every reply forced, to end at least the stated number of pieces up. 3 tries a day per puzzle.
import { Chess } from "npm:chess.js@1.4.0";
import "./zy-draughts.js";
import SETS from "./puzzles.json" with { type: "json" };
import { config } from "./config.ts";
import { GameError, type Tx } from "./db.ts";
import { creditCoins } from "./economy.ts";

const Dr = (globalThis as any).ZyDraughts;
export const PUZZLE_TRIES = 3;
export const PUZZLE_COINS = [300, 200, 100];        // solved on the 1st, 2nd or 3rd try
type ChessP = { fen: string; key: string; side: string };
type DraughtsP = { fen: string; line: number[][]; gain: number; side: string };
const sets = SETS as unknown as { chess: ChessP[]; draughts: DraughtsP[] };

/** Which puzzle a day gets: a keyed hash of the day, so the order can't be read off the public list. */
async function pick(game: "chess" | "draughts", day: string) {
  const list = sets[game]; if (!list.length) throw new GameError("No puzzles yet", 404);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.DAILY_SECRET || "zyforix"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`puzzle:${game}:${day}`)));
  const n = ((mac[0] << 24) | (mac[1] << 16) | (mac[2] << 8) | mac[3]) >>> 0;
  return list[n % list.length];
}
const today = async (t: Tx): Promise<string> => (await t`SELECT CURRENT_DATE::text AS d`)[0].d;
const draughtsCount = (st: any, s: number) => { let n = 0; for (let i = 1; i <= 50; i++) if (Math.sign(st.b[i]) === s) n += Math.abs(st.b[i]) === 2 ? 3 : 1; return n; };
const gainOf = (st: any, s: number, base: number) => draughtsCount(st, s) - draughtsCount(st, -s) - base;

function publicView(game: string, p: ChessP | DraughtsP, row: any) {
  const solved = !!row?.solved, tries = row?.tries ?? 0, finished = solved || tries >= PUZZLE_TRIES;
  const base: any = { game, fen: p.fen, side: p.side, tries_left: Math.max(0, PUZZLE_TRIES - tries), solved, coins: solved ? row.coins : null,
                      reward: PUZZLE_COINS[Math.min(tries, PUZZLE_COINS.length - 1)] };
  if (game === "chess") base.goal = "Mate in 2";
  else { const d = p as DraughtsP; base.goal = `Win ${d.gain} piece${d.gain === 1 ? "" : "s"}`; base.gain = d.gain; base.moves = Math.ceil(d.line.length / 2); }
  if (finished) base.solution = game === "chess" ? (p as ChessP).key : (p as DraughtsP).line;   // shown once it's over
  return base;
}

export async function puzzlesView(t: Tx, uid: string | null) {
  const day = await today(t);
  const rows = uid ? await t`SELECT game, tries, solved, coins FROM puzzle_attempts WHERE user_id = ${uid} AND day = ${day}` : [];
  const by = Object.fromEntries(rows.map((r: any) => [r.game, r]));
  return { day, chess: publicView("chess", await pick("chess", day), by.chess), draughts: publicView("draughts", await pick("draughts", day), by.draughts) };
}

function checkChess(p: ChessP, moves: unknown[]) {
  if (moves.length !== 3) return false;
  const c = new Chess(p.fen);
  try {
    const m1 = c.move(moves[0] as any); if (!m1 || m1.san !== p.key) return false;
    if (!c.move(moves[1] as any)) return false;
    c.move(moves[2] as any); return c.isCheckmate();
  } catch { return false; }
}
function checkDraughts(p: DraughtsP, moves: unknown[]) {
  let st = Dr.fromFen(p.fen); const side = st.turn, base = draughtsCount(st, side) - draughtsCount(st, -side);
  if (!moves.length || moves.length > 6) return false;
  for (let i = 0; i < moves.length; i++) {
    const path = moves[i]; if (!Array.isArray(path) || path.length < 2) return false;
    const m = Dr.find(st, { from: Number(path[0]), to: Number(path[path.length - 1]), path: path.map(Number) });
    if (!m) return false;
    st = Dr.play(st, m);
    if (i < moves.length - 1) {                   // the opponent's reply must be forced
      const rep = Dr.moves(st); if (rep.length !== 1) return false;
      st = Dr.play(st, rep[0]);
    }
  }
  // the win must survive the opponent's immediate recapture, as in the generator
  let g = gainOf(st, side, base);
  const reps = Dr.moves(st);
  if (reps.length && reps[0].caps.length) g = Math.min(...reps.map((x: any) => gainOf(Dr.play(st, x), side, base)));
  return g >= p.gain;
}

export async function solvePuzzle(t: Tx, uid: string, game: string, moves: unknown) {
  if (game !== "chess" && game !== "draughts") throw new GameError("Unknown puzzle", 422);
  if (!Array.isArray(moves) || moves.length > 12) throw new GameError("Send your moves", 422);
  const day = await today(t), p = await pick(game, day);
  await t`INSERT INTO puzzle_attempts (user_id, day, game) VALUES (${uid}, ${day}, ${game}) ON CONFLICT DO NOTHING`;
  const [row] = await t`SELECT * FROM puzzle_attempts WHERE user_id = ${uid} AND day = ${day} AND game = ${game} FOR UPDATE`;
  if (row.solved) throw new GameError("Already solved today — come back tomorrow", 409);
  if (row.tries >= PUZZLE_TRIES) throw new GameError("No tries left today — the answer is shown", 409);
  const correct = game === "chess" ? checkChess(p as ChessP, moves) : checkDraughts(p as DraughtsP, moves);
  const coins = correct ? PUZZLE_COINS[Math.min(row.tries, PUZZLE_COINS.length - 1)] : 0;
  const [upd] = await t`UPDATE puzzle_attempts SET tries = tries + 1, solved = ${correct}, coins = ${coins}, solved_at = ${correct ? new Date() : null}
                        WHERE user_id = ${uid} AND day = ${day} AND game = ${game} RETURNING *`;
  if (correct) await creditCoins(t, uid, coins, `puzzle:${game}`);
  return { correct, coins, ...publicView(game, p, upd) };
}
