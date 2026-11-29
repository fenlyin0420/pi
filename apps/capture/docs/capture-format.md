# Capture format

One file per pi process, `v: 1`. Layout under the capture directory:

```
<session>.jsonl     one JSON object per line, append-only
blobs/<sha256>      bodies that are binary or larger than the inline limit
```

`<session>` is `<YYYYMMDD>-<HHMMSS>-<pid>`, for example `20260101-120000-4242`.

Every event has `kind` and `t`, the milliseconds since the writer started, with microsecond resolution.
Lines are written synchronously, so a reader can tail the file while pi runs. A reader must tolerate a
trailing partial line.

## Events

| `kind` | Fields | Meaning |
| --- | --- | --- |
| `session` | `v`, `session`, `pid`, `startedAt`, `cwd`, `argv`, `version`, `layers` | First line of every file. `layers` lists the hooks that were active. |
| `request` | `id`, `layer` (`undici` \| `node-http`), `method`, `url`, `headers`, `body?`, `bodyStreamed?` | Request line. `body` is present when the body was available before dispatch. |
| `requestBody` | `id`, `body` | Body chunk for streamed request bodies only (`bodyStreamed: true`). |
| `upgrade` | `id`, `status`, `headers` | Protocol upgrade response (WebSocket). |
| `response` | `id`, `status`, `headers`, `statusMessage?` | Response headers. |
| `chunk` | `id`, `data` | Response body chunk, in arrival order. |
| `frame` | `id`, `direction` (`in` \| `out`), `data` | WebSocket bytes after an upgrade, framing included. |
| `end` | `id`, `error?`, `aborted?` | Response finished or failed. `aborted: true` means the client tore the response down, which SDKs also do after reading a stream to completion (they abort the fetch signal); it is not an error. `error` has `name?` and `message`. |
| `note` | `id`, `message` | Free-form annotation, for example when a body could not be recorded. |

### Bodies

```jsonc
{ "kind": "text", "text": "..." }                             // UTF-8, at most 16 KiB
{ "kind": "blob", "sha256": "<64 hex>", "bytes": 28743 }      // stored in blobs/<sha256>
```

Undici hands fetch bodies to the dispatcher as a stream, so `fetch` requests normally produce a `request`
event with `bodyStreamed: true` followed by `requestBody` events. `node:http` requests produce `request`
followed by one `requestBody` per `write()`/`end()` call.

### Headers

Header pairs, in order, duplicates preserved: `[["content-type", "application/json"], ...]`.
Node lowercases header names before the hooks see them.

## Reconstruction

1. Group events by `id`; `request` opens the group.
2. Concatenate `requestBody` bodies in order for the request payload, and `chunk` bodies in order for the
   response payload.
3. Take `response` (or `upgrade`) status and headers, and `end` for completion time and errors.
4. A group without `end` is still open: pi is streaming or waiting.

## Versioning

`v` is the session schema version. Any incompatible change to the event shapes bumps it. Adding a new `kind` or a
new optional field does not.
