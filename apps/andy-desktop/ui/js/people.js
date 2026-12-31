// Who is in a chat. A chat is private until its owner adds someone here.
import { h } from "./dom.js";
import { face } from "./board.js";
import { pill, plainIcon, sheet, spinner } from "./parts.js";
import { chatPeople, goHome, isOwner, leaveChat, store, thread } from "./store.js";

const ROLES = [["read", "Read only"], ["creator", "Creator"], ["editor", "Editor"]];
const MEANS = { read: "Can read the chat.", creator: "Can ask Andy too. He looks things up for them and changes nothing.", editor: "Can ask Andy with the access they already have, and never more." };
export const roleName = (role) => ROLES.find(([id]) => id === role)?.[1] ?? "";

export const canShare = (item) => Boolean(item) && !item.local && !item.main && !item.id.startsWith("thr_pending_") && (item.yourRole === "owner" || Boolean(item.shared));

export function peopleSheet(id) {
  sheet("People in this chat", (body, close) => {
    const list = h("div.card.facts", null, h("div.fact.waiting.foot.muted", null, spinner(13), "Looking")), wrong = h("p.foot.danger", { role: "alert" }), under = h("div.stack");
    let busy = false;
    const act = async (method, who, role) => {
      if (busy) return;
      busy = true;
      wrong.textContent = "";
      try { draw(await chatPeople(id, method, who, role)); } catch (error) { wrong.textContent = error?.message ?? "That did not work. Try again."; draw(now); }
      busy = false;
    };
    let now = null;
    function draw(value) {
      now = value;
      if (!value) return list.replaceChildren();
      const pick = (one) => h("select.pick.role", { "aria-label": `What ${one.name} can do`, onchange: (e) => act("PUT", one.id, e.target.value) }, ROLES.map(([role, name]) => h("option", { value: role, selected: role === one.role }, name)));
      const row = (one, ...trail) => h("div.fact.member", { "data-person": one.id }, face(one, 28), h("span.grow", null, h("b.clip", null, one.name), one.role && h("small.muted", null, MEANS[one.role])), ...trail);
      list.replaceChildren(...(value.items.length ? value.items.map((one) => value.yours ? row(one, pick(one), plainIcon("x", `Remove ${one.name}`, () => act("DELETE", one.id))) : row(one, h("span.foot.muted", null, roleName(one.role)))) : [h("div.fact.foot.muted", null, "Only you can see this chat.")]));
      under.replaceChildren(...(!value.yours ? [pill("Leave this chat", async () => { try { await leaveChat(id, value.you ?? (isOwner() ? "owner" : value.items.find((one) => one.name === store.me?.owner?.displayName)?.id)); close(); goHome(); } catch (error) { wrong.textContent = error?.message ?? "That did not work. Try again."; } }, { quiet: true, wide: true, danger: true })]
        : value.available.length ? [h("h4.group", null, "Add someone"), h("div.card.facts", null, value.available.map((one) => row(one, pill("Add", () => act("PUT", one.id, "read"), { quiet: true }))))]
          : value.items.length ? [] : [h("p.foot.muted.hint", null, "Nobody else is connected to Andy yet.")]));
    }
    body.append(list, wrong, under);
    chatPeople(id).then(draw, (error) => { list.replaceChildren(); wrong.textContent = error?.message ?? "This did not load. Close it and try again."; });
  }, { className: "small" });
}

/** The people in a chat, as a short row of faces for the top of it. */
export function faces(id) {
  const people = thread(id)?.people ?? [];
  return people.length ? h("span.faces", null, people.slice(0, 3).map((one) => face(one, 20))) : null;
}
