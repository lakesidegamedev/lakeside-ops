# Andy for desktop

Andy in his own window on Windows and Mac. It is the iPhone app's sibling: the same light, glass, springs and layout, with a code editor, a view of sites running on this computer, studio tools and local models beside the chat.

Supported platforms: Andy ships on iOS and Desktop (Windows and macOS). Android is not supported.

- `core` is plain Rust: the connection to Andy, streaming, the key store, files, studio tools, local models. It builds and tests anywhere.
- `src-tauri` is the shell: windows, tray, menus, the shortcut, and the list of what the page may ask for.
- `ui` is the page. It never sees a token or a key, and holds no network code.

## Working on it

```
npm ci
npm test                    # text, models and steps
npm run check               # drives the window in a browser against an invented Andy
npm run shots               # pictures of every screen, in dev/shots
cargo test -p andy-core     # the Rust half against an invented server
npm run app                 # the real app
```

To run the real app against invented data, start `npm run sample` and set `ANDY_SAMPLE=http://127.0.0.1:4177`. Release builds ignore that setting unless built with the `sample` feature. The pairing code is `ABCD-EFGH`.

## What the window may do

- The page can only call the commands in `src-tauri/capabilities/main.json`. The quick question window gets four of them. The localhost view and Andy's screen get none.
- The localhost view only opens addresses on this computer, and everything it loads goes through a small proxy that refuses the rest.
- Files are only reachable inside folders the owner opened. A file that changed on disk is never overwritten without asking.
- Tokens and keys live in the system key store. Requests to Andy must be on the list in `core/src/routes.rs`.

## Lending the computer

On the owner's Windows computer the app can run the studio's builds and checks while nobody is using it. `core/src/worker.rs` does it, and Settings has the switch.

- The app asks its paired server for work. Nothing listens here, and only the owner's own devices are offered any.
- A job is one package script or cargo command, in a folder of its own under the app's data, at the lowest priority, without the owner's environment. The app checks that again itself.
- It starts after five minutes without a key or the mouse, with a calm processor and graphics card and 8 GB of memory free. When the owner has been back for three minutes, or turns it off, the job is stopped and handed back.
- A pass counts. A failure is checked again on the studio's own machine before anybody is told.

## Studio tools

There are two ways to reach the studio's MCP tools, and neither opens a port to the network. Every call goes out over HTTPS and the far end decides what is allowed.

1. **A personal key**, issued on the Agents page of the studio console with the scopes its owner picked.
2. **Through Andy**, with the token the computer got when it was paired. The app already asks for this and uses it when it is there. The server still has to offer it:

| Request | Answer |
| --- | --- |
| `GET /app/v1/tools` | `{"servers":[{"key","name","about"}]}`, only what this device's owner may use |
| `POST`, `GET`, `DELETE /app/v1/tools/{key}/mcp` | The MCP streamable HTTP transport of that server, passed through |

The server must check the device token on every call, look up its owner's own permissions each time, forward with a credential of its own that never reaches the device, refuse a revoked device at once, record who called what, and answer 404 for a server the owner may not use.

"Use from other programs" lets a coding agent on the same computer use these tools. It listens on this computer only, needs its own key, refuses anything a web page sends, and is off until it is turned on.
