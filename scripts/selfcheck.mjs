// A transcript of the sign-in, against a fake DevEco Studio on this machine:
// the address the plugin opens, the address the browser ends on, what the
// account comes to, and the models it has. No HUAWEI ID is used.
import { createServer } from "node:http"
import { DevEcoCodePlugin, _internal } from "../index.mjs"

const { createPlugin } = _internal
const log = (...a) => console.log(...a)

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const JWT = `${b64url({ alg: "HS256" })}.${b64url({ userId: "1234567", userName: "alice", exp: 1999999999 })}.sig`

const routes = {
  "/authrouter/auth/api/temptoken/check": () => ({ type: "text/plain", body: JWT }),
  "/authrouter/auth/api/jwToken/check": () => ({ body: { status: true, userInfo: { accessToken: "access-token", nationalCode: "CN", realName: "true" } } }),
  "/codeGenie/modelConfig": () => ({
    body: {
      code: 200,
      body: {
        inner_models: [
          {
            group_name: "CodeGenie",
            task_default_model_map: { blacklist: "" },
            model_configs: [
              { model_id: "deveco-coder", thinking_mode: "on", tool_call_mode: "tool_calls", context_window: 200000, output: 32000, input_modalities: ["text"] },
              { model_id: "deveco-fast", thinking_mode: "off", context_window: 128000, output: 8192, input_modalities: ["text"] },
            ],
          },
        ],
      },
    },
  }),
}

const studio = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1")
  const out = (routes[url.pathname] ?? (() => ({ status: 404, body: { error: "no such endpoint" } })))()
  res.writeHead(out.status ?? 200, { "content-type": out.type ?? "application/json" })
  res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body))
})
const origin = await new Promise((resolve) => studio.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${studio.address().port}`)))

const plugin = createPlugin({
  fetchImpl: async (input, init) => {
    const u = new URL(String(input))
    return fetch(new URL(u.pathname + u.search, origin), init)
  },
  accepted: async () => true,
  timezone: () => "Asia/Shanghai",
})

log("1. the plugin starts a sign-in; this is the link it hands the browser:")
const a = await plugin.auth.methods[0].authorize({}, {})
log("   " + a.url)
log("   (" + a.instructions + ")")

const port = new URL(a.url).searchParams.get("port")
const state = new URL(a.url).searchParams.get("code")
log(`\n2. the browser is on the user's computer, so this address won't load there:`)
const ended = `http://127.0.0.1:${port}/callback?code=${state}&tempToken=temp-token&siteId=1`
log("   " + ended)

log("\n3. magpie replays that address at 127.0.0.1:" + port + " inside the container, where the plugin listens")
const res = await fetch(ended, { redirect: "manual" })
log(`   -> HTTP ${res.status} ${res.headers.get("location") ?? ""}`)

log("\n4. the account the plugin keeps:")
const saved = await a.callback()
log(JSON.stringify(saved, null, 2))

log("\n5. the models the account has:")
const rows = await plugin.provider.models({ id: "deveco", models: {} }, { auth: { type: "oauth", access: saved.access, refresh: saved.refresh, expires: saved.expires } })
for (const [id, m] of Object.entries(rows)) log(`   ${id}  ${m.family ?? ""}  ctx=${m.limit.context}  reasoning=${m.reasoning}`)

studio.close()
log("\nOK")
