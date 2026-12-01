import { useEffect, useRef, useState } from "react";
import { joinRoom, wsUrl } from "./api";

export const MAX_TRIES = 10;
const delayFor = (n) => Math.min(1000 * 2 ** n, 5000); 

const init = { phase: "home", me: null, role: null, room: null, players: [], game: null, reveal: null, log: [], error: null, connecting: false, reconnecting: false, attempt: 0, notices: [], endMessage: null };

const addPlayer = (list, p) => (list.some((x) => x.id === p.id) ? list : [...list, p]);

let nid = 0; 
const note = (p, n) => (p.notices.some((x) => x.kind === n.kind) ? p : { ...p, notices: [...p.notices, { id: ++nid, ...n }] });
const say = (p, m) => ({ ...p, log: [m, ...p.log].slice(0, 40) });

function reduce(p, e) {
  switch (e.type) {
    case "WELCOME":
      return { ...p, connecting: false, reconnecting: false, attempt: 0, me: { id: e.player_id, name: e.player_name }, role: e.role, room: e.room_id,
        phase: e.status === "playing" ? "table" : "lobby",
        players: addPlayer(p.players.filter((x) => x.name !== e.player_name), { id: e.player_id, name: e.player_name, role: e.role }) };
    case "PLAYER_JOINED":
      return { ...p, players: addPlayer(p.players, { id: e.player_id, name: e.player_name, role: e.role }) };
    case "PLAYER_LEFT":
      return p.phase === "lobby" ? { ...p, players: p.players.filter((x) => x.id !== e.player_id) } : say(p, `${e.player_name} disconnected`);

    case "GAME_STARTED":
      return { ...p, phase: "table", game: e.state, reveal: null, notices: [], endMessage: null, log: ["New game started"] };
    case "GAME_STATE": {
      let next = { ...p, game: e.state };
      for (const np of e.state.players) {
        const op = p.game?.players.find((x) => x.name === np.name);
        if (op && op.money > 0 && np.money <= 0)
          next = note(next, { kind: "out", title: "Out of money", text: `${np.name} has lost all their money and is out of the rotation.` });
      }
      return next;
    }

    case "CARD_DRAWN": {
      const hand = p.game?.players.find((x) => x.name === e.player)?.hand;
      return { ...p, reveal: { player: e.player, card: e.drawn_card, hand, result: null } };
    }
    case "PLAYER_WON":
    case "PLAYER_LOST": {
      const won = e.type === "PLAYER_WON";
      let next = say({ ...p, reveal: p.reveal && { ...p.reveal, result: won ? "win" : "lose", amount: e.amount } },
        `${e.player} ${won ? "won" : "lost"} $${e.amount}`);
      if (won && p.game && e.amount >= p.game.pot)
        next = note(next, { kind: "round", title: "Pot cleared", text: `${e.player} took the whole pot. New round: fresh cards, a $20 ante, and the turn order starts over.` });
      return next;
    }
    case "PLAYER_PASSED":
      return say(p, `${e.previous_player} passed`);
    case "ROUND_STARTED":
      return say(note(p, { kind: "round", title: "New round", text: `Everyone has played. Fresh cards, a $20 ante from each player, and ${e.current_player} goes first.` }), "New round: fresh cards, $20 ante");

    case "PLAYER_GAVE_UP":
      return say(p, `${e.player} gave up`);
    case "GAME_OVER":
      return say({ ...p, endMessage: e.message }, e.message);

    case "ERROR":
      return { ...p, error: e.message };
    default:
      return p;
  }
}

export function useGame() {
  const [s, setS] = useState(init);
  const ws = useRef(null);
  const session = useRef(null); 
  const retry = useRef({ n: 0, timer: null });

  function stopRetry() { clearTimeout(retry.current.timer); retry.current = { n: 0, timer: null }; }

  function giveUp(message) {
    stopRetry(); session.current = null; ws.current = null;
    setS(() => ({ ...init, error: message }));
  }

  function open(room, name) {
    const sock = new WebSocket(wsUrl(room, name));
    ws.current = sock;
    sock.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === "WELCOME") { session.current = { room, name, joined: true }; retry.current.n = 0; }
      setS((p) => reduce(p, e));
    };
    sock.onclose = (ev) => {
      console.warn("WebSocket closed", ev.code, ev.reason);
      if (ws.current !== sock) return; 
      if (session.current?.joined) return scheduleRetry(); // we were in a room: try to get back in
      session.current = null;
      setS((p) => ({ ...p, phase: "home", connecting: false, error: ev.reason || `Connection closed (code ${ev.code}).` }));
    };
  }

  function scheduleRetry() {
    const n = retry.current.n;
    if (n >= MAX_TRIES) return giveUp("Could not reconnect. Please rejoin the room.");
    retry.current.n = n + 1;
    setS((p) => ({ ...p, reconnecting: true, attempt: n + 1 }));
    retry.current.timer = setTimeout(attempt, delayFor(n));
  }

  async function attempt() {
    retry.current.timer = null;
    const { room, name } = session.current || {};
    if (!room) return;
    try { await joinRoom(room); } 
    catch (e) {
      if (e.status === 404) return giveUp("This room no longer exists. The server may have restarted.");
      if (!e.status) return scheduleRetry(); 
    }
    if (!session.current) return; 
    open(room, name);
  }

  useEffect(() => {
    const kick = () => { if (retry.current.timer) { clearTimeout(retry.current.timer); attempt(); } };
    const onVisible = () => document.visibilityState === "visible" && kick();
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", kick);
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(retry.current.timer);
    };
  }, []);

  function connect(room, name) {
    stopRetry();
    const code = room.toLowerCase();
    session.current = { room: code, name, joined: false };
    setS(() => ({ ...init, connecting: true }));
    open(code, name);
  }

  function send(action, data) {
    if (ws.current?.readyState !== WebSocket.OPEN) {
      return setS((p) => ({ ...p, error: "Reconnecting… try again in a moment." }));
    }
    setS((p) => ({ ...p, error: null }));
    ws.current.send(JSON.stringify({ action, data }));
  }

  function leave() {
    stopRetry(); session.current = null;
    const w = ws.current; ws.current = null; w?.close();
    setS(init);
  }

  const setError = (error) => setS((p) => ({ ...p, error }));
  const dismiss = (id) => setS((p) => ({ ...p, notices: p.notices.filter((n) => n.id !== id) }));

  return { s, connect, send, leave, setError, dismiss };
}