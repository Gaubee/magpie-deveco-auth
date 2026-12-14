import { describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import { join } from "node:path"
import { DevEcoCodePlugin, _internal } from "../index.mjs"

const { createPlugin, modelsOf, agreementsAccepted, agreementPaths, agreementsMessage, listenHost } = _internal

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const JWT = `${b64url({ alg: "HS256" })}.${b64url({ userId: "1234567", userName: "alice", exp: 1999999999 })}.sig`

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

// fakeStudio stands in for cn.devecostudio.huawei.com: the same four endpoints
// DevEco Code's sign-in and model list use, on this machine.
function fakeStudio(over = {}) {
  const calls = []
  const handler = async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    const chunks = []
    for await (const c of req) chunks.push(c)
    calls.push({ method: req.method, path: url.pathname, headers: req.headers })
    const route = `${req.method} ${url.pathname}`
    let out = over[route]
    if (!out) {
      switch (route) {
        case "GET /authrouter/auth/api/temptoken/check":
          out = { status: 200, body: JWT, type: "text/plain" }
          break
        case "GET /authrouter/auth/api/jwToken/check":
          out = { status: 200, body: { status: true, userInfo: { accessToken: "access-token", nationalCode: "CN", realName: "true" } } }
          break
        case "GET /codeGenie/modelConfig":
          out = {
            status: 200,
            body: {
              code: 200,
              body: {
                inner_models: [
                  {
                    group_name: "CodeGenie",
                    task_default_model_map: { blacklist: "retired-model" },
                    model_configs: [
                      { model_id: "deveco-coder", thinking_mode: "on", tool_call_mode: "tool_calls", context_window: 200000, output: 32000, input_modalities: ["text", "image"], reasoning_effort: "low,medium,high" },
                      { model_id: "deveco-fast", thinking_mode: "off", tool_call_mode: "tool_calls", context_window: 128000, output: 8192, input_modalities: ["text"] },
                      { model_id: "retired-model", thinking_mode: "off" },
                    ],
                  },
                ],
              },
            },
          }
          break
        case "POST /codeGenie/credit/query":
          out = { status: 200, body: { code: 200, body: { credits: 42 } } }
          break
        default:
          out = { status: 404, body: { error: "no such endpoint" } }
      }
    }
    res.writeHead(out.status, { "content-type": out.type ?? "application/json" })
    res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body))
  }
  const server = createServer(handler)
  const ready = new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
  return {
    calls,
    origin: ready.then((port) => `http://127.0.0.1:${port}`),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

// studioFetch sends the plugin's calls to the fake studio instead of Huawei.
const studioFetch = (origin) => async (input, init) => {
  const u = new URL(String(input))
  return fetch(new URL(u.pathname + u.search, await origin), init)
}

const happy = (studio) => createPlugin({ fetchImpl: studioFetch(studio.origin), accepted: async () => true, timezone: () => "Asia/Shanghai" })

// browserEnding replays what the browser on another computer ends on: the
// callback address Huawei sends it back to, at the plugin's own port.
const browserEnding = async (url, { state, tempToken = "temp-token", siteId = "1" } = {}) => {
  const port = new URL(url).searchParams.get("port")
  const code = state ?? new URL(url).searchParams.get("code")
  const q = new URLSearchParams({ code, tempToken, siteId })
  const res = await fetch(`http://127.0.0.1:${port}/callback?${q}`, { redirect: "manual" })
  return { status: res.status, location: res.headers.get("location") }
}

describe("sign-in", () => {
  test("the browser's address, pasted back, finishes the sign-in", async () => {
    const studio = fakeStudio()
    try {
      const p = happy(studio)
      const method = p.auth.methods[0]
      const a = await method.authorize({}, {})
      expect(a.method).toBe("auto")
      expect(a.url).toContain("cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=")
      // the address carries the port the plugin listens on: magpie's paste
      // field finds it, and replays the browser's ending there
      expect(new URL(a.url).searchParams.get("port")).toMatch(/^\d+$/)

      const ended = await browserEnding(a.url)
      expect(ended.status).toBe(302)

      const saved = await a.callback()
      expect(saved.type).toBe("success")
      expect(saved.refresh).toBe(JWT)
      expect(saved.access).toBe("access-token")
      expect(saved.username).toBe("alice")
      expect(saved.accountId).toBe("1234567")
      // the lasting credential is the JWT, and the access token is short
      expect(saved.expires).toBeGreaterThan(Date.now())
    } finally {
      await studio.close()
    }
  })

  test("another page's callback does not finish this sign-in", async () => {
    const studio = fakeStudio()
    try {
      const p = happy(studio)
      const a = await p.auth.methods[0].authorize({}, {})
      const ended = await browserEnding(a.url, { state: "someone-elses-state" })
      expect(ended.status).toBe(400)
      const failed = await Promise.race([a.callback(), new Promise((r) => setTimeout(() => r("timeout"), 200))])
      expect(failed).toBe("timeout") // still waiting: the wrong state changed nothing
    } finally {
      await studio.close()
    }
  })

  test("no sign-in starts before the agreements record is found", async () => {
    const p = createPlugin({ fetchImpl: async () => json(500, {}), accepted: async () => false })
    await expect(p.auth.methods[0].authorize({}, {})).rejects.toThrow("product agreements")
  })

  test("the error names the paths it read, Docker's among them", () => {
    const message = agreementsMessage({ env: { XDG_STATE_HOME: "/config/state" }, home: "/config/home" })
    expect(message).toContain("/config/state/deveco/product-agreement.json")
    expect(message).toContain("deveco auth consent")
    expect(message).toContain("DEVECO_AGREEMENT_FILE")
  })

  test("the record is read from DevEco Code's own paths", async () => {
    const statePath = join("/state", "deveco", "product-agreement.json")
    const homePath = join("/home", ".local", "state", "deveco", "product-agreement.json")
    const files = new Map([
      [statePath, '{"version":"1"}'],
      [homePath, '{"version":"0"}'],
    ])
    const read = async (path) => {
      if (!files.has(path)) throw new Error("ENOENT")
      return files.get(path)
    }
    expect(await agreementsAccepted({ env: { XDG_STATE_HOME: "/state" }, home: "/home", read })).toBe(true)
    expect(await agreementsAccepted({ env: { XDG_STATE_HOME: "/nowhere" }, home: "/home", read })).toBe(false)
    // an explicit file wins, for a magpie whose state is elsewhere
    expect(await agreementsAccepted({ env: { DEVECO_AGREEMENT_FILE: statePath, XDG_STATE_HOME: "/nowhere" }, home: "/home", read })).toBe(true)
    expect(agreementPaths({ env: { XDG_STATE_HOME: "/state" }, home: "/home" })[0]).toBe(statePath)
  })
})

describe("where the sign-in listens", () => {
  test("a desktop keeps it on the loopback, a container opens it to a tunnel", () => {
    expect(listenHost({ env: {}, docker: false })).toBe("127.0.0.1")
    expect(listenHost({ env: {}, docker: true })).toBe("0.0.0.0")
    // Huawei ends the browser on a form POST, which an address bar cannot
    // carry out: the request itself has to reach this machine
    expect(listenHost({ env: { DEVECO_LISTEN_HOST: "127.0.0.1" }, docker: true })).toBe("127.0.0.1")
  })
})

describe("the account's models", () => {
  test("the model list is DevEco Code's own, blacklist aside", async () => {
    const studio = fakeStudio()
    const p = happy(studio)
    try {
      const rows = await p.provider.models({ id: "deveco", models: {} }, { auth: { type: "oauth", access: "access-token", refresh: JWT, expires: Date.now() + 1e6 } })
      expect(Object.keys(rows).sort()).toEqual(["deveco-coder", "deveco-fast"])
      expect(rows["deveco-coder"].reasoning).toBe(true)
      expect(rows["deveco-coder"].limit.context).toBe(200000)
      expect(rows["deveco-coder"].modalities.input).toEqual(["text", "image"])
      expect(rows["deveco-fast"].reasoning).toBe(false)
      // the access token went out, as DevEco Code sends it
      const call = studio.calls.find((c) => c.path === "/codeGenie/modelConfig")
      expect(call.headers.authorization).toBe("Bearer access-token")
    } finally {
      await studio.close()
    }
  })

  test("no list before signing in", async () => {
    const p = createPlugin({ fetchImpl: async () => json(500, {}), accepted: async () => true })
    const rows = await p.provider.models({ id: "deveco", models: { seed: { id: "seed" } } }, { auth: undefined })
    expect(rows).toEqual({ seed: { id: "seed" } })
  })
})
