"use strict";

function createClient({ url, token, fetchImpl = fetch }) {
  const base = new URL(url);
  if (!(base.protocol === "https:" || (base.protocol === "http:" && base.hostname === "127.0.0.1")) ||
      base.username || base.password || base.search || base.hash) throw new Error("Use an HTTPS or loopback coordination URL");
  if (!token) throw new Error("Set a coordination credential");
  const endpoint = new URL(base.toString().replace(/\/$/, "") + "/v1");
  return async function call(op, input = {}, key) {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(key && { "idempotency-key": key }) },
      body: JSON.stringify({ op, input }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || "Coordination request failed"), { status: response.status });
    return data.result;
  };
}

module.exports = { createClient };
