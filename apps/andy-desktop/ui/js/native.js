// The way to the Rust side. The browser harness has its own copy of this file.
import { Channel, invoke } from "@tauri-apps/api/core";

export const call = (name, args, options) => invoke(name, args, options);
export function listen(heard) {
  const news = new Channel();
  news.onmessage = heard;
  return invoke("listen", { news });
}
