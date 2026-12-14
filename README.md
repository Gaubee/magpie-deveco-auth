# @gaubee/opencode-deveco-auth

DevEco Code's built-in models (Huawei's OpenCode fork for HarmonyOS), signed in with your
**HUAWEI ID** the way DevEco Code signs in, in OpenCode and magpie. Provider id `deveco`.

A fork of [magpie-community/plugins/packages/deveco](https://github.com/magpie-community/plugins/tree/main/packages/deveco)
(MIT), made so the sign-in also finishes when **magpie runs on a server or in Docker** and the
browser is on another computer.

> **Unofficial.** Not affiliated with, authorized or endorsed by Huawei or DevEco Code. It talks to
> the endpoints DevEco Code uses and identifies itself the way DevEco Code does, which may not be
> allowed by Huawei's terms, and those endpoints may change at any time. Use it at your own risk,
> including the risk of restrictions on your account. The upstream package has not been tried with
> a real HUAWEI ID either.

## What this fork changes

| | upstream 0.1.0 | this fork 0.1.1 |
|---|---|---|
| agreements record | one path, `$XDG_STATE_HOME/deveco/product-agreement.json` | the same, plus `DEVECO_AGREEMENT_FILE`, plus DevEco Code's own fallback path |
| no record found | *"Open DevEco Code on this computer…"* | names **every** path it read, and says how to get the file (Docker's `/config/state/…` included) |
| sign-in from a server / Docker | works only if magpie's paste field appears | documented end to end, with the exact address to paste |

The sign-in itself is unchanged: a loopback server on `127.0.0.1` (10101, then 34567–34570), the
browser at `{studio}/console/DevEcoIDE/apply`, the callback's `tempToken` traded for a JWT at
`authrouter/auth/api/temptoken/check`, the JWT checked at `authrouter/api/jwToken/check` for a
30-minute access token. The JWT is the lasting credential; magpie renews it 5 minutes before it is
due.

## Who can use it

- a **mainland China** HUAWEI ID (DevEco Code serves no other region);
- **real-name verification** done for that HUAWEI ID;
- DevEco Code's **product agreements accepted**: the record
  `$XDG_STATE_HOME/deveco/product-agreement.json` (else `~/.local/state/deveco/…`) must exist with
  `"version": "1"`. On a computer with DevEco Code, run `deveco auth consent`;
- no use from a European time zone, which DevEco Code refuses (`451`).

## Install

```sh
# magpie, from this repository
magpie plugin add github:Gaubee/magpie-deveco-auth

# magpie, from a folder (works where the image has no git)
magpie plugin add /config/magpie-deveco-auth

# OpenCode
opencode plugin add @gaubee/opencode-deveco-auth
```

Then:

```sh
magpie plugin login deveco
```

## Sign in from a server or Docker

The plugin's sign-in server runs where magpie runs — on the server, inside the container — and
Huawei ends the browser on **a form POST to `http://localhost:<port>/callback`**. A POST body never
shows in an address bar, so the "paste the address back" trick magpie uses for other providers
cannot work here: the **request itself** has to arrive at the plugin's port.

In a container the plugin therefore binds `0.0.0.0` instead of `127.0.0.1`
(`listenHost`, `DEVECO_LISTEN_HOST` overrides it), and a tunnel from your computer finishes the
sign-in by itself:

```sh
# the container's address, on the host's Docker network (172.17.0.2 is the default bridge)
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' magpie

# on the computer whose browser signs in: forward the ports the sign-in may use
ssh -N -L 10101:172.17.0.2:10101 \
       -L 34567:172.17.0.2:34567 -L 34568:172.17.0.2:34568 \
       -L 34569:172.17.0.2:34569 -L 34570:172.17.0.2:34570 you@server
```

Then click sign-in. The login link says which port it took (`…apply?port=10101&…`); the browser
ends on `http://localhost:10101/callback` and the account appears by itself — no copying.

If the container cannot be reached that way, run the sign-in on the computer with the browser
instead: `node scripts/selfcheck.mjs` shows the flow, and `magpie plugin login deveco` on a local
magpie writes the same account record. The agreements record still has to exist where magpie runs
(see below); in Docker it is `/config/state/deveco/product-agreement.json` (the image sets
`XDG_STATE_HOME=/config/state` and `HOME=/config/home`):

```sh
docker exec -u 65532 magpie sh -c \
  'mkdir -p /config/state/deveco && printf %s "{\"version\":\"1\"}" > /config/state/deveco/product-agreement.json'
```

That file is a **declaration that you accepted DevEco Code's product agreements**. The honest way to
get it is to accept them in DevEco Code (or `deveco auth consent`) on a computer that has it, then
copy the file to the server. `DEVECO_AGREEMENT_FILE` points the plugin at a copy elsewhere.

## Models, requests, usage

The account's own list from `codeGenie/modelConfig`, with the ids its exclusion list names left
out, as DevEco Code maps them: `thinking_mode: on` is a reasoning model, `tool_call_mode:
tool_calls` calls tools, `reasoning_effort`'s levels are the model's variants. Requests go to the
OpenAI chat completions endpoint at `/sse/codeGenie/maas/v2` with DevEco Code's headers; usage
shows the account's credits, or the hourly, weekly and monthly windows where credits aren't on.

## Troubleshooting

| symptom | cause |
|---|---|
| *"product agreements must be accepted"* | the record above is missing; the message lists the paths it read |
| *"Ports 10101, 34567… are all in use"* | DevEco Code is signing in at the same moment; close it and try again |
| `451` | the machine's time zone is one DevEco Code refuses (Europe/…) |
| the pasted address is rejected | paste the **whole** address the browser ended on, starting with `http://127.0.0.1:` |

## Test

```sh
bun test          # the sign-in, the paste path, the agreement record, the model list
node scripts/selfcheck.mjs   # the same as a transcript, against a fake DevEco Studio
```

## Credits

Upstream: [magpie-community/plugins](https://github.com/magpie-community/plugins), MIT.
This fork keeps the same licence; see [LICENSE](LICENSE).
