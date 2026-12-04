import { check, clean, now, run } from "./common.js";

export async function saveFeedback(db, client, body) {
  const content = clean(body.content, 4000);
  const email = clean(body.email, 254);
  const [local, domain, extra] = email.split("@");
  const atom = /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+$/i;
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  check(extra === undefined && local.length <= 64 && local.split(".").every(part => atom.test(part))
    && domain?.includes(".") && domain.split(".").every(part => label.test(part)), 422, "请填写有效的联系邮箱。");
  const meta = body.meta === undefined ? {} : body.meta;
  check(meta && typeof meta === "object" && !Array.isArray(meta), 422, "反馈信息格式无效。");
  const id = crypto.randomUUID(), created_at = now();
  await run(db, "INSERT INTO feedback(id,created_at,client_id,content,email,meta) VALUES(?,?,?,?,?,?)",
    id, created_at, client, content, email, JSON.stringify(meta));
  return { id, created_at, saved: true };
}
