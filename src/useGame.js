import { useRef, useState, useCallback } from "react";
import { wsUrl } from "./api";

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
      const hand = p.game?.players.find((x) => x.name === e.player)?.hand; // hand as it was before the bet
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

  const connect = useCallback((room, name) => {
    setS(() => ({ ...init, connecting: true }));
    const sock = new WebSocket(wsUrl(room.toLowerCase(), name));
    ws.current = sock;
    sock.onmessage = (m) => setS((p) => reduce(p, JSON.parse(m.data)));
    sock.onclose = (ev) => {
      if (ws.current !== sock) return;
      setS((p) => ({ ...p, phase: "home", connecting: false, error: ev.reason || "Connection closed." }));
    };
  }, []);

  const send = useCallback((action, data) => {
    setS((p) => ({ ...p, error: null }));
    ws.current?.send(JSON.stringify({ action, data }));
  }, []);

  const leave = useCallback(() => { const w = ws.current; ws.current = null; w?.close(); setS(init); }, []);
  
  const dismiss = (id) => setS((p) => ({ ...p, notices: p.notices.filter((n) => n.id !== id) }));
  return { s, connect, send, leave, setError, dismiss };
  const setError = useCallback((error) => setS((p) => ({ ...p, error })), []);

  return { s, connect, send, leave, setError };
}