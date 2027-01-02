// The Workboard: every decision in one place, where each one was shown, who
// decided it, and the threads shared with other people.
import { approvalCard, isQuestion, presented } from "./approval.js";
import { arrange, h, say } from "./dom.js";
import { icon } from "./icons.js";
import { fadeIn } from "./motion.js";
import { ask, openLink, pill, plainIcon, sheet, shimmer, ticker } from "./parts.js";
import { rich } from "./names.js";
import { addNote, api, boardThread, fail, loadBoard, on, startShared, store, takeBoard } from "./store.js";
import { stamp } from "./text.js";

const person = (id) => store.board?.people.find((p) => p.id === id) ?? null;
const nameOf = (id) => (id === store.board?.me ? "You" : id === "andy" ? "Andy" : person(id)?.name ?? "Someone who left");

/** Someone's picture, or their first letter while there is none. */
export function face(who, size = 22, title = who?.name) {
  const letter = h("span", { "aria-hidden": "true" }, [...(who?.name ?? "?")][0].toUpperCase());
  const node = h("span.face", { title, role: "img", "aria-label": title, style: { width: size / 16 + "rem", height: size / 16 + "rem", fontSize: size * 0.0275 + "rem" } }, letter);
  if (who?.avatarUrl) node.append(h("img", { src: who.avatarUrl, alt: "", loading: "lazy", onerror: (event) => event.target.remove() }));
  return node;
}

/** Whose apps show it, and the Discord post if there is one. Faces are faint until that person has opened it. */
function places(item) {
  const apps = item.places.filter((p) => p.kind === "app"), posts = item.places.filter((p) => p.kind === "discord");
  return h("div.places.foot.muted", null, h("span", null, "Shown in"),
    h("span.faces", null, apps.map((p) => { const node = face(person(p.person), 22, `${nameOf(p.person)}: ${p.seen ? "seen in the app" : "in the app, not opened yet"}`); if (!p.seen) node.classList.add("unseen"); return node; })),
    posts.map((p) => h("button.discord-place", { onclick: () => openLink(p.url), title: "Open the Discord post" }, h("img", { src: "logos/discord.svg", alt: "Discord", width: 14, height: 14 }), h("span", null, p.label))));
}

/** Picks people. `chosen` starts ticked, and the owner never needs picking. */
function peopleSheet(title, chosen, yes, act, extra = null) {
  const others = store.board.people.filter((p) => p.id !== store.board.me), picked = new Set(chosen.filter((id) => others.some((p) => p.id === id)));
  sheet(title, (body, close) => {
    const wrong = h("p.foot.danger");
    if (extra) body.append(...extra);
    if (!others.length) body.append(h("p.muted", null, "Nobody else is connected yet. Add people under People in the iPhone app's settings."));
    for (const one of others) body.append(h("label.person", null, h("input", { type: "checkbox", ...(picked.has(one.id) ? { checked: true } : {}), onchange: (event) => { if (event.target.checked) picked.add(one.id); else picked.delete(one.id); } }), face(one, 28), h("span", null, one.name)));
    const done = pill(yes, async () => {
      done.disabled = true;
      wrong.textContent = "";
      try { await act([...picked]); close(); } catch (error) { wrong.textContent = error?.message || "That did not work. Try again."; }
      done.disabled = false;
    });
    body.append(wrong, others.length ? h("div.row.end", null, done) : null);
  }, { className: "small" });
}

function shareDecision(item) {
  peopleSheet("Who can see this", item.sharedWith, "Save", async (people) => takeBoard(await api("PUT", `/board/decisions/${item.id}/people`, { body: { people } })));
}

export function newShared(item = null) {
  const title = h("input.entry-field", { placeholder: "What is it about?", maxlength: 120, value: item ? presented(item).headline.slice(0, 120) : "", "aria-label": "Title" });
  const words = h("textarea.entry-field", { placeholder: "First message", rows: 3, "aria-label": "First message" }), key = crypto.randomUUID();
  peopleSheet("New shared thread", item?.sharedWith ?? [], "Start", async (people) => {
    if (!title.value.trim()) throw { message: "Give it a title." };
    if (!people.length) throw { message: "Pick at least one person." };
    openShared((await startShared({ title: title.value, text: words.value, people, key, ...(item ? { decisionId: item.id } : {}) })).thread.id);
  }, [title, words]);
}

/** One shared thread. It looks for news while it is open. */
export function openShared(id) {
  sheet("", (body, close) => {
    const mine = store.board?.me === "owner", heading = h("h3.clip"), who = h("span.faces"), posts = h("div.posts"), wrong = h("p.foot.danger"), rows = new Map();
    const words = h("textarea.entry-field", { rows: 2, placeholder: "Write to everyone here", "aria-label": "Message", autofocus: true });
    const working = shimmer("Andy is answering…"); working.hidden = true;
    let now = null, key = crypto.randomUUID(), busy = false;
    const draw = (value) => {
      now = value.thread;
      say(heading, now.title);
      who.replaceChildren(...now.members.map((m) => face(person(m), 24, nameOf(m))));
      const low = posts.scrollHeight - posts.clientHeight - posts.scrollTop < 60, fresh = [];
      for (const post of value.posts) {
        if (rows.has(post.id)) continue;
        const text = h("div.words"); if (post.author === "andy") text.append(rich(post.text)); else text.textContent = post.text;
        const node = h("div.post", { "data-mine": String(post.author === store.board?.me) }, post.author === "andy" ? h("span.face.andy-face", null, icon("sparkle", 14)) : face(person(post.author), 28), h("div.grow", null, h("div.foot.muted", null, h("b", null, nameOf(post.author)), " ", ticker(() => stamp(post.at))), text));
        rows.set(post.id, node); fresh.push(node);
      }
      posts.append(...fresh);
      working.hidden = !now.working;
      if (low && fresh.length) requestAnimationFrame(() => { posts.scrollTop = posts.scrollHeight; });
      const known = store.board?.threads.find((t) => t.id === id);
      if (known?.unread) { known.unread = false; takeBoard(store.board); }
    };
    const look = () => boardThread(id).then(draw).catch((error) => { if (error?.status === 404) wrong.textContent = "This thread is gone."; });
    async function send(askAndy) {
      const text = words.value.trim();
      if (!text || busy) return;
      busy = true; wrong.textContent = "";
      try { draw(await api("POST", `/board/threads/${id}/posts`, { body: { text, key, ...(askAndy ? { askAndy: true } : {}) } })); words.value = ""; key = crypto.randomUUID(); loadBoard(); }
      catch (error) { wrong.textContent = error?.message || "That did not send. Try again."; }
      busy = false;
    }
    words.onkeydown = (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(false); } };
    const more = pill("Add people", () => peopleSheet("Add people", now?.members ?? [], "Add", async (people) => { draw(await api("PUT", `/board/threads/${id}/people`, { body: { people } })); loadBoard(); }), { quiet: true });
    const gone = plainIcon("trash", "Leave or delete", async () => {
      const all = mine || now?.createdBy === store.board?.me;
      if (!(await ask(all ? "Delete this thread?" : "Leave this thread?", all ? "It goes away for everyone in it." : "You stop seeing it. The others keep it.", all ? "Delete" : "Leave", { danger: true }))) return;
      try { await api("DELETE", `/board/threads/${id}`); clearInterval(timer); await loadBoard(); close(); } catch (error) { fail(error); }
    });
    body.append(h("div.row", null, h("div.grow", null, heading), who, more, gone), posts, working, wrong, words,
      h("div.row.end", null, pill("Close", () => close(), { quiet: true }), h("span.grow"), mine && pill("Send and ask Andy", () => send(true), { quiet: true }), pill("Send", () => send(false))));
    const timer = setInterval(() => { if (!document.hidden) look(); }, 4000);
    look();
    return () => clearInterval(timer);
  }, { wide: true, className: "shared" });
}
export function board() {
  const node = h("div.board"), kept = new Map();
  const owner = () => store.board?.me === "owner";
  const keepRow = (id, is, build) => { let known = kept.get(id); if (!known || known.is !== is) { const made = build(); if (known) known.node.replaceWith(made); else fadeIn(made, 10); kept.set(id, (known = { is, node: made })); } return known.node; };
  const head = (title, extra) => keepRow("h" + title, "", () => h("div.board-head", null, h("h2", null, title), extra));
  const talk = (item) => h("div.row.board-acts", null, owner() && pill("Who can see it", () => shareDecision(item), { quiet: true }), pill("Talk about it", () => newShared(item), { quiet: true }));

  function waiting(item) {
    return keepRow(item.id, JSON.stringify(item), () => {
      const look = presented(item);
      const card = item.canDecide ? approvalCard(item) : h("div.card.approval", null, h("div.foot.warn.medium", null, look.kind), h("h3", null, look.headline), item.summary && h("p.sub.muted", null, item.summary), h("p.foot.muted", null, "Waiting for the owner."));
      if (!item.id.startsWith("ask_")) card.append(places(item), talk(item));
      return card;
    });
  }
  function settled(item) {
    return keepRow(item.id, JSON.stringify(item), () => {
      const by = item.decidedBy, word = item.answer ? `\u201c${item.answer}\u201d` : isQuestion(item) ? "Answered" : item.status === "approved" ? "Approved" : "Rejected";
      return h("div.card.decided", null, h("span", { "data-status": item.status }, icon(item.status === "approved" ? "check" : "x", 15, 2.4)),
        h("div.grow", null, h("b.clip", null, presented(item).headline), h("div.foot.muted.row", null, by ? face(by, 18) : null, h("span", null, `${word}${by ? " by " + (by.person === store.board.me ? "you" : by.name) + (by.where === "discord" ? " on Discord" : " in the app") : ""}, `, ticker(() => stamp(item.decidedAt)))), item.why && h("p.foot.muted", null, item.why, item.undo ? ` To take it back, ${item.undo[0].toLowerCase()}${item.undo.slice(1)}` : ""), places(item), owner() && h("button.link.foot.muted", { onclick: () => addNote(item) }, "Add a note")));
    });
  }
  function shared(item) {
    return keepRow(item.id, JSON.stringify(item), () => h("button.card.shared-row", { onclick: () => openShared(item.id) }, h("span.faces", null, item.members.slice(0, 5).map((m) => face(person(m), 26, nameOf(m)))),
      h("span.grow", null, h("b.clip", null, item.title), h("small.muted.clip", null, item.working ? "Andy is answering…" : item.last ? `${nameOf(item.last.author)}: ${item.last.text}` : "No messages yet")), item.unread && h("span.new-dot", { "aria-label": "New" }), h("span.tiny.muted", null, ticker(() => stamp(item.updatedAt)))));
  }
  function draw() {
    const now = store.board;
    if (!now) { arrange(node, [keepRow("wait", String(store.boardMissing), () => h("p.muted", null, store.boardMissing ? "The Workboard is not ready on the server yet. It shows up here by itself." : "Loading…"))]); return; }
    const open = now.decisions.filter((d) => d.status === "pending" || d.status === "deciding"), done = now.decisions.filter((d) => !open.includes(d));
    arrange(node, [
      head("Waiting for a decision"), ...(open.length ? open.map(waiting) : [keepRow("none", "", () => h("p.muted", null, "Nothing is waiting."))]),
      head("Shared threads", pill("New", () => newShared(), { quiet: true })), ...(now.threads.length ? now.threads.map(shared) : [keepRow("alone", "", () => h("p.muted", null, "Start one to talk with other people, and with Andy."))]),
      ...(done.length ? [head("Decided this week"), ...done.map(settled)] : [])
    ]);
    for (const [id, known] of kept) if (!known.node.isConnected) kept.delete(id);
  }
  const off = on("board", draw), timer = setInterval(() => { if (!document.hidden) loadBoard(); }, 10_000);
  draw();
  loadBoard();
  return { node, end() { off(); clearInterval(timer); } };
}
