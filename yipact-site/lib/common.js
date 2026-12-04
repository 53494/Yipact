export class ClientError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
export function check(value,status,message,code) { if (!value) throw new ClientError(status,message,code); }
export function clean(value,max=16000) {
  check(typeof value === "string" && value.trim() && value.length <= max,422,"输入为空或过长。");
  return value.trim();
}
export const uuid = v => typeof v === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);
export function stmt(db,sql,...args){return db.prepare(sql).bind(...args);}
export async function rows(db,sql,...args){return (await stmt(db,sql,...args).all()).results;}
export function first(db,sql,...args){return stmt(db,sql,...args).first();}
export function run(db,sql,...args){return stmt(db,sql,...args).run();}
export const now = () => new Date().toISOString();
export const data = obj => ({role:"user",content:JSON.stringify(obj)});

