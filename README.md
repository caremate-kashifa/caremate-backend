# CareMate backend

Gemini chat backend compatible with the updated MIT App Inventor project.
Requires Node.js 20 or newer. Runtime and tests use Node's built-in modules;
there are no packages to install for `npm start` or `npm test`.

## Run and test

```bash
npm test
cp .env.example .env
# Edit .env and put your own Gemini API key there.
node --env-file=.env server.js
```

Keep the API key on the server. The mobile app only needs the backend URL.
Create/view your own key at https://aistudio.google.com/apikey.

The default model is `gemini-3.5-flash-lite`, which Google's pricing page lists
with free-tier input and output tokens as checked on November 29, 2026.
Eligibility and quotas depend on your Google project; view your actual limits
in AI Studio. Free tier is not unlimited. Its data-use terms differ from paid
usage; Google lists free-tier content as usable to improve its products.

The original `gemini-2.5-flash` model is deprecated and scheduled to route to
`gemini-3.5-flash-lite` on December 1, 2026. `GEMINI_MODEL` is configurable so
you can select a model available to your project without changing code.

Sources:
- https://ai.google.dev/gemini-api/docs/pricing
- https://ai.google.dev/gemini-api/docs/rate-limits
- https://ai.google.dev/gemini-api/docs/deprecations
- https://ai.google.dev/api/generate-content

An API key is a credential; tokens are the units of model input/output usage.
Open-weight models can instead run on your own hardware using tools such as
Ollama (https://docs.ollama.com/api/introduction). They still need compute and
hosting. This backend is configured for Gemini; it does not silently substitute
a different provider or pretend a free API key is unlimited.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | none | Your API credential; required for real AI replies. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model available to your Google project. |
| `GEMINI_TIMEOUT_MS` | `30000` | Upstream timeout; allowed range 1000–40000 ms. |
| `GEMINI_MAX_OUTPUT_TOKENS` | `2048` | Output token limit; allowed range 128–8192. |
| `PORT` | `3000` | Render supplies this automatically. |

## Apply to your existing checkout

The ZIP contains files at its root. From your Mac:

```bash
unzip -o "$HOME/Downloads/caremate-backend_fixed.zip" -d "$HOME/caremate-backend"
cd "$HOME/caremate-backend"
npm test
git diff --stat
git diff -- server.js package.json
git status --short
```

When you are ready to deploy these reviewed changes, commit and push the files
to the branch connected to your Render service. This can trigger Render's
automatic deployment if you have it enabled. No push or live deploy was made
while producing this update.

```bash
git add server.js package.json package-lock.json README.md .env.example .gitignore test/server.test.js
git commit -m "Fix Gemini requests and add conversation history"
git push
```

In your existing Render service, set `GEMINI_API_KEY` under Environment and
optionally set `GEMINI_MODEL`. The start command is `npm start`. An existing
`npm install` build command will also work; the package now has no dependencies.
Use `/health` as a configuration health check after setting the key. It does
not make a paid/model request and cannot prove the key, quota or model works.

## API

`GET /` preserves the original "Backend is running" response and adds
configuration information. `GET /health` returns 503 when no API key is set.

`POST /chat`, `Content-Type: application/json`:

```json
{
  "message": "What is my project called?",
  "history": [
    {"role": "user", "content": "My project is Cedar."},
    {"role": "assistant", "content": "Your project is Cedar."}
  ]
}
```

```json
{
  "reply": "Your project is Cedar.",
  "truncated": false,
  "history_used": 2,
  "history_source": "history"
}
```

Old `{ "message": "Hello" }` clients work. The updated App Inventor project
sends its recent transcript inside the same `message` string. This server
recognizes that envelope and converts it into real Gemini `user` and `model`
content turns. It does not forward the whole transcript as one new user turn.
The server's system instruction stays separate from client-supplied history.

Only the last 20 history messages fitting a 24,000-character budget are used.
Questions have a 4,000-character limit. The full local transcript is unchanged.
The backend is stateless between requests: each phone supplies its own history.
There is no global conversation array shared between users or process-memory
history that disappears on each new request or server restart.

Errors are JSON with `error` and `code`; they are not fake assistant replies.
Quota exhaustion returns 429, model/network failures 502, missing configuration
503, and upstream timeout 504. Request body size is limited to 128 KiB.

## Verify the deployment

```bash
curl -i https://caremate-backend-aus8.onrender.com/health
python3 "$HOME/Downloads/patch_caremate.py" \
  --test-backend https://caremate-backend-aus8.onrender.com/chat
```

The Python command sends two synthetic questions and checks that the second
reply recalls a random code from the first question. It is included in the
mobile patcher delivered with this update. For local testing use
`--test-backend http://127.0.0.1:3000/chat`.

The automated backend tests use mocked Gemini responses behind real local HTTP
requests. No actual Gemini credential, quota, deployment or Android device was
available for a live test here. The uploaded original server had an invalid
headers object and failed `node --check`, so it cannot be the exact source
currently serving the screenshot's running root route.

## Still outside this update

The backend does not add login, per-user authorization, cloud transcript sync,
server-side database/session storage, long-term memory summaries or rate-limit
enforcement for end users. Calls/video and SOS delivery are separate features
in the mobile app. Configure/test the live service and Android APK before
relying on those integrations.
