# pi capture

Local viewer for the HTTP requests pi makes to model providers. pi records them at two hooks inside its own
process; this app reads the resulting JSONL files and shows them in the browser.

- **L1 (undici dispatcher)** records every request that goes through `fetch` and through undici's WebSocket,
  including the SDK clients of the OpenAI, Anthropic, Google and Mistral dialects.
- **L2 (node:http / node:https)** records requests that bypass undici, which is where the AWS SDK's Bedrock
  client lands.

Both layers store request line, headers, request body, response status, headers, every response chunk with its
timestamp, WebSocket frames, and errors. Bodies above the inline limit are written to `blobs/` and referenced by
SHA-256.

## Record

```bash
PI_CAPTURE_DIR=~/.pi/agent/capture pi
# or let pi pick the default location:
PI_CAPTURE_DIR=1 pi
```

Capture is off unless `PI_CAPTURE_DIR` is set; with it unset the hooks are not installed at all.

## View

```bash
cd apps/capture
npm run dev        # API on 5175, Vite UI on 5176 (open http://127.0.0.1:5176)
```

Production build:

```bash
npm run build      # writes apps/capture/dist
npm start          # serves the built UI and the API on 5175
```

Options: `--dir <path>` (capture directory), `--port <number>`, `--host <value>`, `--static <path>`.
The default directory is `$PI_CAPTURE_DIR` or `<agent dir>/capture`.

## What the viewer shows

- **Request list**: method, model (read from the request body), status, duration, upload/download size. Filter by
  URL, model, method or status. Live-updates while a capture file grows.
- **Overview**: protocol layer, model, status, duration, time to first byte, sizes, request and response headers,
  recorded errors and notes.
- **Request**: rendered by default: dialect and sampling chips, the system prompt, messages with role badges,
  content blocks (text, thinking, images, tool calls, tool results), tool declarations with their schemas, and any
  fields the renderer does not know. `raw` shows the captured JSON exactly as sent.
- **Response**: rendered by default: the aggregated output blocks (thinking, text, tool calls with merged
  arguments), stop reason, and token usage. `events` lists every provider event with its offset and delta size;
  `raw` shows the stream as received. WebSocket upgrades show their frames instead of a stream.
- **Timeline**: every chunk and frame with offset, delta to the previous one, size, and a preview. This is where
  slow first tokens and bursty tool-call streaming become visible.

## Coverage limits

Recorded: all HTTP(S) that pi itself performs through `fetch`, the undici WebSocket client, or `node:http(s)`.

Not recorded:

- Child processes (the bash tool's `git`/`curl`/`gh`, package manager installs) and MCP stdio servers. They run
  outside pi's process and never reach these hooks.
- Third-party extension code that opens its own sockets instead of using `fetch`, undici or `node:http(s)`.
- Inbound localhost servers (OAuth and MCP callbacks).

The capture format is documented in [docs/capture-format.md](docs/capture-format.md).
