// Turn-based chess and 10×10 draughts between players: a friend (by link) or a random opponent.
// Every move is checked here with the same rules the browser uses (chess.js, zy-draughts.js). 24 hours per move:
// running out of time loses. Optional Coins stake: both put in the same amount, the winner takes the pot, a draw
// or a challenge nobody accepts refunds it. A few finished matches a day also earn base Coins.
import { Chess } from "npm:chess.js@1.4.0";
import "./zy-draughts.js";
import { config } from "./config.ts";
import { GameError, type Tx } from "./db.ts";
import { creditCoins, debitCoins } from "./economy.ts";
import { STAKE_MAX, STAKE_MIN } from "./arena.ts";
import { tg } from "./payments.ts";

const Dr = (globalThis as any).ZyDraughts;
export const MOVE_HOURS = 24, OPEN_HOURS = 48, RANDOM_OPEN_HOURS = 24;
export const MATCH_COINS = { win: 150, draw: 75, lose: 25 }, MATCH_DAILY_REWARDS = 5, MIN_PLIES_FOR_REWARD = 10;
const GAMES = new Set(["chess", "draughts"]);
const token = (n: number) => { const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; const b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => a[x % a.length]).join(""); };

function checkStake(v: unknown) {
  const s = Number(v ?? 0);
  if (!Number.isInteger(s) || (s !== 0 && (s < STAKE_MIN || s > STAKE_MAX))) throw new GameError(`Bets are ${STAKE_MIN}–${STAKE_MAX.toLocaleString("en-US")} Coins (or none)`, 422);
  return s;
}

/** Replay a game from its move list. Returns the live position plus helpers. */
function replayGame(game: string, moves: any[]) {
  if (game === "chess") {
    const c = new Chess();
    for (const m of moves) c.move(m);
    return {
      fen: c.fen(), turn: c.turn(), plies: moves.length,
      play(m: unknown) { const r = c.move(m as any); return r.san; },         // throws on an illegal move
      result(): { result: string; reason: string } | null {
        if (c.isCheckmate()) return { result: c.turn() === "w" ? "black" : "white", reason: "checkmate" };
        if (c.isStalemate()) return { result: "draw", reason: "stalemate" };
        if (c.isInsufficientMaterial()) return { result: "draw", reason: "insufficient material" };
        if (c.isThreefoldRepetition()) return { result: "draw", reason: "repetition" };
        if (c.isDraw()) return { result: "draw", reason: "50-move rule" };
        return null;
      },
      get fenNow() { return c.fen(); }, get turnNow() { return c.turn(); },
    };
  }
  let st = Dr.init();
  for (const p of moves) { const m = Dr.find(st, { from: p[0], to: p[p.length - 1], path: p }); if (!m) throw new GameError("Corrupt match", 500); st = Dr.play(st, m); }
  return {
    fen: Dr.toFen(st), turn: st.turn === 1 ? "w" : "b", plies: moves.length,
    play(m: unknown) {
      const path = Array.isArray(m) ? m.map(Number) : null;
      const mv = path ? Dr.find(st, { from: path[0], to: path[path.length - 1], path }) : Dr.find(st, String(m));
      if (!mv) throw new GameError("Illegal move", 422);
      st = Dr.play(st, mv); return mv.path;
    },
    result(): { result: string; reason: string } | null {
      const r = Dr.result(st); if (!r) return null;
      return r === "draw" ? { result: "draw", reason: st.quiet >= 50 ? "25-move rule" : "repetition" } : { result: r, reason: "no moves left" };
    },
    get fenNow() { return Dr.toFen(st); }, get turnNow() { return st.turn === 1 ? "w" : "b"; },
  };
}

async function notify(t: Tx, uid: string | null, text: string, matchId: string) {
  // Telegram accounts have positive ids (wallet accounts are negative): ping them, but never let it fail a move.
  if (!uid || !(Number(uid) > 0) || !config.BOT_TOKEN) return;
  try {
    await tg("sendMessage", { chat_id: Number(uid), text, reply_markup: { inline_keyboard: [[{ text: "▶ Open the board", web_app: { url: `${config.WEBAPP_URL}/?match=${matchId}` } }]] } });
  } catch { /* ignore */ }
  void t;
}

export async function createMatch(t: Tx, uid: string, b: any) {
  const game = String(b.game ?? ""), kind = b.kind === "random" ? "random" : "friend";
  if (!GAMES.has(game)) throw new GameError("Unknown board game", 422);
  const stake = checkStake(b.stake);
  if (kind === "random") {
    const [m] = await t`SELECT m.id FROM board_matches m WHERE m.kind = 'random' AND m.status = 'open' AND m.game = ${game} AND m.stake = ${stake}
      AND m.creator_id <> ${uid} AND m.expires_at > NOW()
      AND NOT EXISTS (SELECT 1 FROM board_matches p WHERE p.kind = 'random' AND p.created_at > NOW() - INTERVAL '24 hours'
                      AND ((p.white_id = m.creator_id AND p.black_id = ${uid}) OR (p.black_id = m.creator_id AND p.white_id = ${uid})))
      ORDER BY m.created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (m) return { matched: true, match: await joinMatch(t, uid, m.id, true) };
  }
  const [n] = await t`SELECT COUNT(*)::int AS n FROM board_matches WHERE creator_id = ${uid} AND status = 'open'`;
  if (n.n >= 5) throw new GameError("You have 5 open challenges — wait for some to start", 429);
  const color = b.color === "white" || b.color === "black" ? b.color : (crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? "white" : "black");
  const id = token(8);
  const msg = typeof b.message === "string" ? b.message.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80) || null : null;
  const r = replayGame(game, []);
  await t`INSERT INTO board_matches (id, game, kind, creator_id, white_id, black_id, stake, fen, message, expires_at)
          VALUES (${id}, ${game}, ${kind}, ${uid}, ${color === "white" ? uid : null}, ${color === "black" ? uid : null}, ${stake}, ${r.fen}, ${msg},
                  NOW() + make_interval(hours => ${kind === "random" ? RANDOM_OPEN_HOURS : OPEN_HOURS}))`;
  if (stake > 0) await debitCoins(t, uid, stake, `match_stake:${id}`);
  return { matched: false, match: await matchView(t, id, uid) };
}

export async function joinMatch(t: Tx, uid: string, id: string, acceptStake: boolean) {
  const [m] = await t`SELECT * FROM board_matches WHERE id = ${id} FOR UPDATE`;
  if (!m) throw new GameError("Match not found", 404);
  if (m.status !== "open" || new Date(m.expires_at) < new Date()) throw new GameError("This challenge is no longer open", 410);
  if (String(m.creator_id) === uid) throw new GameError("That's your own challenge — send the link to a friend", 409);
  if (m.stake > 0) {
    if (!acceptStake) throw new GameError(`This match has ${Number(m.stake).toLocaleString("en-US")} Coins on it — match the stake to play`, 402);
    await debitCoins(t, uid, m.stake, `match_stake:${id}`);
  }
  const col = m.white_id === null ? "white_id" : "black_id";
  await t`UPDATE board_matches SET ${t(col)} = ${uid}, status = 'active', started_at = NOW(), updated_at = NOW(),
          turn_deadline = NOW() + make_interval(hours => ${MOVE_HOURS}) WHERE id = ${id}`;
  // white moves first in both games: let them know if it's not the joiner
  if (col === "black_id") await notify(t, String(m.white_id), `♟ Your ${m.game} match has started — it's your move!`, id);
  return matchView(t, id, uid);
}

export async function moveMatch(t: Tx, uid: string, id: string, move: unknown, ply: unknown) {
  await settleTimeouts(t, id);
  const [m] = await t`SELECT * FROM board_matches WHERE id = ${id} FOR UPDATE`;
  if (!m) throw new GameError("Match not found", 404);
  if (m.status !== "active") throw new GameError("This match is over", 410);
  const moves: any[] = m.moves || [];
  if (Number(ply) !== moves.length) throw new GameError("The board changed — reloading", 409);
  const g = replayGame(m.game, moves);
  const me = String(m.white_id) === uid ? "w" : String(m.black_id) === uid ? "b" : null;
  if (!me) throw new GameError("You're not playing in this match", 403);
  if (g.turn !== me) throw new GameError("Not your turn", 409);
  let rec: unknown;
  try { rec = g.play(move); } catch (e) { if (e instanceof GameError) throw e; throw new GameError("Illegal move", 422); }
  moves.push(rec);
  const end = g.result();
  await t`UPDATE board_matches SET moves = ${t.json(moves as any)}, fen = ${g.fenNow}, draw_offer = NULL, updated_at = NOW(),
          turn_deadline = NOW() + make_interval(hours => ${MOVE_HOURS}) WHERE id = ${id}`;
  const other = me === "w" ? String(m.black_id) : String(m.white_id);
  if (end) await finish(t, id, end.result, end.reason);
  else await notify(t, other, `♟ Your move in ${m.game === "chess" ? "chess" : "draughts"}${m.stake ? ` (🪙 ${Number(m.stake) * 2} pot)` : ""}.`, id);
  return matchView(t, id, uid);
}

export async function actMatch(t: Tx, uid: string, id: string, action: string) {
  await settleTimeouts(t, id);
  const [m] = await t`SELECT * FROM board_matches WHERE id = ${id} FOR UPDATE`;
  if (!m) throw new GameError("Match not found", 404);
  const me = String(m.white_id) === uid ? "white" : String(m.black_id) === uid ? "black" : null;
  if (action === "cancel") {
    if (m.status !== "open" || String(m.creator_id) !== uid) throw new GameError("Only an open challenge you made can be cancelled", 409);
    if (m.stake > 0 && !m.stake_settled) await creditCoins(t, uid, m.stake, `match_refund:${id}`, false);
    await t`UPDATE board_matches SET status = 'cancelled', stake_settled = TRUE, updated_at = NOW() WHERE id = ${id}`;
    return matchView(t, id, uid);
  }
  if (!me || m.status !== "active") throw new GameError("This match isn't in play", 409);
  if (action === "resign") await finish(t, id, me === "white" ? "black" : "white", "resignation");
  else if (action === "draw") {
    if (m.draw_offer && String(m.draw_offer) !== uid) await finish(t, id, "draw", "agreement");
    else { await t`UPDATE board_matches SET draw_offer = ${uid}, updated_at = NOW() WHERE id = ${id}`;
           await notify(t, me === "white" ? String(m.black_id) : String(m.white_id), `🤝 Your opponent offers a draw in ${m.game}.`, id); }
  } else if (action === "decline") {
    if (m.draw_offer && String(m.draw_offer) !== uid) await t`UPDATE board_matches SET draw_offer = NULL WHERE id = ${id}`;
  } else throw new GameError("Unknown action", 422);
  return matchView(t, id, uid);
}

async function finish(t: Tx, id: string, result: string, reason: string) {
  const [m] = await t`SELECT * FROM board_matches WHERE id = ${id} FOR UPDATE`;
  if (!m || m.status === "done") return;
  const w = String(m.white_id), b = String(m.black_id);
  const winner = result === "white" ? w : result === "black" ? b : null;
  await t`UPDATE board_matches SET status = 'done', result = ${result}, reason = ${reason}, winner_id = ${winner}, draw_offer = NULL, updated_at = NOW() WHERE id = ${id}`;
  if (m.stake > 0 && !m.stake_settled) {
    if (winner) await creditCoins(t, winner, m.stake * 2, `match_pot:${id}`, false);
    else for (const p of [w, b]) await creditCoins(t, p, m.stake, `match_refund:${id}`, false);
    await t`UPDATE board_matches SET stake_settled = TRUE WHERE id = ${id}`;
  }
  // base Coins: only for real games (at least 10 moves played) and a few a day
  if ((m.moves || []).length >= MIN_PLIES_FOR_REWARD) {
    for (const p of [w, b]) {
      const [n] = await t`SELECT COUNT(*)::int AS n FROM ledger WHERE user_id = ${p} AND reason LIKE 'match:%' AND created_at >= date_trunc('day', NOW())`;
      if (n.n >= MATCH_DAILY_REWARDS) continue;
      await creditCoins(t, p, winner === null ? MATCH_COINS.draw : p === winner ? MATCH_COINS.win : MATCH_COINS.lose, `match:${id}`);
    }
  }
  const text = (p: string) => winner === null ? `🤝 Your ${m.game} match ended in a draw (${reason}).` : p === winner ? `🏆 You won your ${m.game} match (${reason})!` : `💀 You lost your ${m.game} match (${reason}).`;
  for (const p of [w, b]) await notify(t, p, text(p), id);
}

/** Out of time loses; an open challenge nobody took is refunded. Runs per match on access and for all from the job. */
export async function settleTimeouts(t: Tx, id?: string) {
  const late = id ? await t`SELECT id, moves, game FROM board_matches WHERE id = ${id} AND status = 'active' AND turn_deadline < NOW()`
                  : await t`SELECT id, moves, game FROM board_matches WHERE status = 'active' AND turn_deadline < NOW() LIMIT 200`;
  for (const m of late) { const g = replayGame(m.game, m.moves || []); await finish(t, m.id, g.turn === "w" ? "black" : "white", "time"); }
  const stale = id ? await t`SELECT * FROM board_matches WHERE id = ${id} AND status = 'open' AND expires_at < NOW() FOR UPDATE`
                   : await t`SELECT * FROM board_matches WHERE status = 'open' AND expires_at < NOW() LIMIT 200 FOR UPDATE`;
  for (const m of stale) {
    if (m.stake > 0 && !m.stake_settled) await creditCoins(t, String(m.creator_id), m.stake, `match_refund:${m.id}`, false);
    await t`UPDATE board_matches SET status = 'expired', stake_settled = TRUE, updated_at = NOW() WHERE id = ${m.id}`;
  }
  return late.length + stale.length;
}

export async function matchView(t: Tx, id: string, uid: string | null) {
  await settleTimeouts(t, id);
  const [m] = await t`SELECT m.*, w.username AS white_name, bl.username AS black_name, w.avatar AS white_avatar, bl.avatar AS black_avatar
                      FROM board_matches m LEFT JOIN users w ON w.user_id = m.white_id LEFT JOIN users bl ON bl.user_id = m.black_id WHERE m.id = ${id}`;
  if (!m) throw new GameError("Match not found", 404);
  const you = uid && String(m.white_id) === uid ? "white" : uid && String(m.black_id) === uid ? "black" : null;
  const moves = m.moves || [];
  const turn = moves.length % 2 === 0 ? "white" : "black";
  return {
    id: m.id, game: m.game, kind: m.kind, status: m.status, you, creator: String(m.creator_id) === uid,
    white: m.white_name ?? null, black: m.black_name ?? null, white_avatar: m.white_avatar || null, black_avatar: m.black_avatar || null,
    moves, fen: m.fen, turn, your_turn: m.status === "active" && you === turn, stake: Number(m.stake || 0),
    pot: Number(m.stake || 0) * (m.white_id && m.black_id ? 2 : 1), message: m.message || null,
    result: m.result || null, reason: m.reason || null, you_won: m.status === "done" && you ? (m.result === you) : null,
    draw_offer: m.draw_offer ? (String(m.draw_offer) === uid ? "you" : "them") : null,
    turn_deadline: m.turn_deadline ? new Date(m.turn_deadline).toISOString() : null, expires_at: new Date(m.expires_at).toISOString(),
    link_web: `${config.WEBAPP_URL}/?match=${m.id}`,
    link_telegram: config.BOT_USERNAME ? `https://t.me/${config.BOT_USERNAME}?start=match_${m.id}` : null,
  };
}

export async function myMatches(t: Tx, uid: string) {
  const rows = await t`SELECT id FROM board_matches WHERE (white_id = ${uid} OR black_id = ${uid} OR creator_id = ${uid})
                       AND (status IN ('open','active') OR updated_at > NOW() - INTERVAL '3 days')
                       ORDER BY (status = 'active') DESC, updated_at DESC LIMIT 30`;
  const out = []; for (const r of rows) out.push(await matchView(t, r.id, uid));
  return out;
}
